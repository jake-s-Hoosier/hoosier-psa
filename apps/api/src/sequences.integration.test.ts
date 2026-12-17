import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";
import { runDueEnrollments } from "./automation/sequences.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("contact sequences (integration)", () => {
  const dbName = `hoosier_seq_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;
  let companyId: number;
  let anna: number;
  let optedOut: number;
  let sequenceId: number;

  const as = (who: number) => ({ "x-dev-member-id": String(who) });
  const call = (method: "GET" | "POST", url: string, payload?: unknown, who = boss) =>
    app.inject({ method, url, headers: as(who), payload: payload as object | undefined });
  async function id(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  const day = 24 * 60 * 60_000;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 6 });
    await migrateUp(pool);
    await ensureMarker(pool, "test");
    await syncPermissions(pool);
    boss = await id(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('boss','Boss','Person','b@example.com') RETURNING id",
    );
    tech = await id(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('tech','Tech','Person','t@example.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Technician'",
      [tech],
    );
    const statusId = await id("SELECT id FROM crm.company_status WHERE name = 'Active'");
    companyId = await id(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $1::text, $2) RETURNING id",
      ["SEQCO", statusId],
    );
    anna = await id(
      "INSERT INTO crm.contact (company_id, first_name, last_name) VALUES ($1, 'Anna', 'Lee') RETURNING id",
      [companyId],
    );
    optedOut = await id(
      "INSERT INTO crm.contact (company_id, first_name, last_name, is_marketing_opt_out) VALUES ($1, 'Omar', 'Out', true) RETURNING id",
      [companyId],
    );
    app = buildApp({
      pool,
      config: {
        AUTH_MODE: "dev",
        LOG_LEVEL: "silent",
        APP_ENV: "test",
        DB_WRITE_MODE: "read_write",
      },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("only managers define sequences, and names are unique", async () => {
    const body = {
      name: "New lead nurture",
      steps: [
        { kind: "task", delayDays: 0, subject: "Research the company" },
        { kind: "email_draft", delayDays: 2, subject: "Intro", body: "Hello" },
        { kind: "call", delayDays: 3, subject: "Check in" },
      ],
    };
    expect((await call("POST", "/api/v1/crm/sequences", body, tech)).statusCode).toBe(403);
    const created = await call("POST", "/api/v1/crm/sequences", body);
    expect(created.statusCode).toBe(201);
    sequenceId = created.json().id;
    expect((await call("POST", "/api/v1/crm/sequences", body)).statusCode).toBe(409);
    expect(
      (await call("POST", "/api/v1/crm/sequences", { name: "Empty", steps: [] })).statusCode,
    ).toBe(400);
    const detail = (await call("GET", `/api/v1/crm/sequences/${sequenceId}`)).json();
    expect(detail.steps.map((s: { kind: string }) => s.kind)).toEqual([
      "task",
      "email_draft",
      "call",
    ]);
  });

  it("enrols a contact once and hands out each step when it is due, drafting but never sending email", async () => {
    const enrol = await call("POST", `/api/v1/crm/sequences/${sequenceId}/enroll`, {
      contactId: anna,
    });
    expect(enrol.statusCode).toBe(201);
    expect(
      (await call("POST", `/api/v1/crm/sequences/${sequenceId}/enroll`, { contactId: anna }))
        .statusCode,
    ).toBe(409);

    const t0 = new Date(Date.now() + 60_000);
    expect(await runDueEnrollments(pool, { now: t0 })).toMatchObject({ handed: 1, drafts: 0 });
    // Nothing more is due until the next wait passes.
    expect(await runDueEnrollments(pool, { now: new Date(t0.getTime() + day) })).toMatchObject({
      handed: 0,
    });
    const t1 = new Date(t0.getTime() + 2 * day + 60_000);
    expect(await runDueEnrollments(pool, { now: t1 })).toMatchObject({ handed: 1, drafts: 1 });
    const t2 = new Date(t1.getTime() + 3 * day + 60_000);
    expect(await runDueEnrollments(pool, { now: t2 })).toMatchObject({ handed: 1, completed: 1 });

    const acts = await pool.query<{
      kind: string;
      subject: string;
      origin: string;
      completed_at: Date | null;
    }>(
      "SELECT kind, subject, origin, completed_at FROM crm.activity WHERE contact_id = $1 ORDER BY id",
      [anna],
    );
    expect(acts.rows.map((a) => a.subject)).toEqual([
      "Research the company",
      "DRAFT (not sent): Intro",
      "Call: Check in",
    ]);
    expect(acts.rows.every((a) => a.origin === "automation" && a.completed_at === null)).toBe(true);
    expect(acts.rows[1]?.kind).toBe("email");

    const detail = (await call("GET", `/api/v1/crm/sequences/${sequenceId}`)).json();
    expect(detail.enrollments[0]).toMatchObject({ status: "completed", nextDueAt: null });
    const timeline = (await call("GET", `/api/v1/crm/companies/${companyId}/timeline`)).json();
    expect(timeline.items.length).toBe(3);
  });

  it("skips email drafts for contacts who opted out, and stops on request", async () => {
    const enrol = (
      await call("POST", `/api/v1/crm/sequences/${sequenceId}/enroll`, { contactId: optedOut })
    ).json();
    const t0 = new Date(Date.now() + 60_000);
    await runDueEnrollments(pool, { now: t0 });
    const t1 = new Date(t0.getTime() + 2 * day + 60_000);
    expect(await runDueEnrollments(pool, { now: t1 })).toMatchObject({
      skippedOptOut: 1,
      drafts: 0,
    });
    const drafts = await pool.query(
      "SELECT 1 FROM crm.activity WHERE contact_id = $1 AND kind = 'email'",
      [optedOut],
    );
    expect(drafts.rowCount).toBe(0);

    expect(
      (await call("POST", `/api/v1/crm/enrollments/${enrol.id}/stop`, { reason: "Replied" }))
        .statusCode,
    ).toBe(200);
    expect((await call("POST", `/api/v1/crm/enrollments/${enrol.id}/stop`, {})).statusCode).toBe(
      404,
    );
    const after = await runDueEnrollments(pool, { now: new Date(t1.getTime() + 30 * day) });
    expect(after).toMatchObject({ handed: 0, completed: 0 });
    const row = await pool.query<{ status: string; stop_reason: string }>(
      "SELECT status, stop_reason FROM crm.sequence_enrollment WHERE id = $1",
      [enrol.id],
    );
    expect(row.rows[0]).toEqual({ status: "stopped", stop_reason: "Replied" });
  });
});
