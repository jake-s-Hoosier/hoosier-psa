import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";
import { renderTemplate, unknownMergeFields } from "./campaigns/engine.js";

describe("campaign merge fields", () => {
  it("fills known fields and leaves unknown ones alone", () => {
    const v = { first_name: "Anna", last_name: "Lee", company: "Acme" };
    expect(renderTemplate("Hi {{first_name}} {{ last_name }} at {{company}}", v)).toBe(
      "Hi Anna Lee at Acme",
    );
    expect(renderTemplate("Hi {{nickname}}", v)).toBe("Hi {{nickname}}");
  });

  it("lists fields that are not supported", () => {
    expect(unknownMergeFields("{{first_name}} {{nickname}} {{phone}} {{nickname}}")).toEqual([
      "nickname",
      "phone",
    ]);
  });
});

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("campaigns (integration)", () => {
  const dbName = `hoosier_camp_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;
  let companyId: number;
  let anna: number;
  let optedOut: number;
  let noEmail: number;
  let inactive: number;
  let contactSegment: number;
  let companySegment: number;
  let templateId: number;

  const as = (who: number) => ({ "x-dev-member-id": String(who) });
  const call = (method: "GET" | "POST", url: string, payload?: unknown, who = boss) =>
    app.inject({ method, url, headers: as(who), payload: payload as object | undefined });
  async function id(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  async function contact(
    first: string,
    email: string | null,
    flags: { optOut?: boolean; inactive?: boolean } = {},
  ): Promise<number> {
    const cid = await id(
      `INSERT INTO crm.contact (company_id, first_name, last_name, is_marketing_opt_out, is_inactive)
       VALUES ($1, $2, 'Tester', $3, $4) RETURNING id`,
      [companyId, first, flags.optOut ?? false, flags.inactive ?? false],
    );
    if (email)
      await pool.query(
        "INSERT INTO crm.contact_channel (contact_id, kind, value, value_normalized, is_default) VALUES ($1, 'email', $2, lower($2), true)",
        [cid, email],
      );
    return cid;
  }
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
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $2::text, $3) RETURNING id",
      ["CAMPCO", "Campaign Co", statusId],
    );
    anna = await contact("Anna", "Anna@Example.com");
    optedOut = await contact("Olive", "olive@example.com", { optOut: true });
    noEmail = await contact("Nora", null);
    inactive = await contact("Ivan", "ivan@example.com", { inactive: true });
    contactSegment = await id(
      "INSERT INTO crm.segment (name, entity, kind, filter) VALUES ('All contacts', 'contact', 'dynamic', '[]') RETURNING id",
    );
    companySegment = await id(
      "INSERT INTO crm.segment (name, entity, kind, filter) VALUES ('All companies', 'company', 'dynamic', '[]') RETURNING id",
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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("rejects unknown merge fields in a template", async () => {
    const r = await call("POST", "/api/v1/crm/email-templates", {
      name: "Bad",
      subject: "Hi {{nickname}}",
      body: "Hello",
    });
    expect(r.statusCode).toBe(400);
  });

  it("creates a template and rejects a duplicate name", async () => {
    const body = {
      name: "Winter check-in",
      subject: "Hello {{first_name}} from Hoosier",
      body: "Hi {{first_name}}, how is everything at {{company}}?",
    };
    const r = await call("POST", "/api/v1/crm/email-templates", body);
    expect(r.statusCode).toBe(201);
    templateId = r.json().id;
    const dup = await call("POST", "/api/v1/crm/email-templates", body);
    expect(dup.statusCode).toBe(409);
  });

  it("needs the manage permission to create or run anything", async () => {
    const r = await call(
      "POST",
      "/api/v1/crm/campaigns",
      { name: "No", templateId, segmentId: contactSegment },
      tech,
    );
    expect(r.statusCode).toBe(403);
  });

  it("requires a contact segment", async () => {
    const r = await call("POST", "/api/v1/crm/campaigns", {
      name: "Wrong audience",
      templateId,
      segmentId: companySegment,
    });
    expect(r.statusCode).toBe(422);
  });

  it("prepares, then records, a campaign without sending anything", async () => {
    const created = await call("POST", "/api/v1/crm/campaigns", {
      name: "Winter",
      templateId,
      segmentId: contactSegment,
    });
    expect(created.statusCode).toBe(201);
    const cid = created.json().id as number;

    const early = await call("POST", `/api/v1/crm/campaigns/${cid}/record`);
    expect(early.statusCode).toBe(409);

    const prep = await call("POST", `/api/v1/crm/campaigns/${cid}/prepare`);
    expect(prep.statusCode).toBe(200);
    expect(prep.json()).toEqual({ queued: 1, skippedOptOut: 1, skippedNoEmail: 1 });

    const detail = await call("GET", `/api/v1/crm/campaigns/${cid}`);
    const d = detail.json();
    expect(d.status).toBe("prepared");
    expect(d.recipients).toHaveLength(3);
    const a = d.recipients.find((r: { contactId: number }) => r.contactId === anna);
    expect(a.subject).toBe("Hello Anna from Hoosier");
    expect(a.email).toBe("Anna@Example.com");
    expect(d.recipients.some((r: { contactId: number }) => r.contactId === inactive)).toBe(false);
    const skipped = d.recipients.filter((r: { status: string }) => r.status.startsWith("skipped"));
    expect(skipped.map((r: { contactId: number }) => r.contactId).sort()).toEqual(
      [optedOut, noEmail].sort(),
    );

    const rec = await call("POST", `/api/v1/crm/campaigns/${cid}/record`);
    expect(rec.statusCode).toBe(200);
    expect(rec.json()).toEqual({ recorded: 1 });

    const after = (await call("GET", `/api/v1/crm/campaigns/${cid}`)).json();
    expect(after.status).toBe("recorded");
    expect(after.sender).toBe("record-only");
    expect(after.counts.recorded).toBe(1);

    const act = await pool.query<{ subject: string; body: string }>(
      "SELECT subject, body FROM crm.activity WHERE contact_id = $1 AND kind = 'email'",
      [anna],
    );
    expect(act.rows).toHaveLength(1);
    expect(act.rows[0]?.subject).toBe("RECORDED (not sent): Hello Anna from Hoosier");
    expect(act.rows[0]?.body).toContain("Campaign Co");
    const none = await pool.query("SELECT 1 FROM crm.activity WHERE contact_id = $1", [optedOut]);
    expect(none.rowCount).toBe(0);

    const again = await call("POST", `/api/v1/crm/campaigns/${cid}/prepare`);
    expect(again.statusCode).toBe(409);
    const list = (await call("GET", "/api/v1/crm/campaigns")).json();
    expect(list.items[0]).toMatchObject({ name: "Winter", recorded: 1, skipped: 2, queued: 0 });
  });
});
