import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("automation pause and run limits (integration)", () => {
  const dbName = `hoosier_autolim_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;
  let companyId: number;

  const as = (who: number) => ({ "x-dev-member-id": String(who) });
  const call = (method: "GET" | "POST" | "PUT", url: string, payload?: unknown, who = boss) =>
    app.inject({ method, url, headers: as(who), payload: payload as object | undefined });
  async function id(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  const event = (eventType: string, n: number) =>
    call("POST", "/api/v1/automation/events", {
      eventType,
      entityType: "company",
      entityId: n,
      companyId,
      payload: { companyId, name: `Co ${n}` },
    });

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
      ["LIMCO", statusId],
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

  const workflow = (name: string, triggerEvent: string, extra: object = {}) =>
    call("POST", "/api/v1/automation/workflows", {
      name,
      triggerEvent,
      actions: [{ type: "add_note", subject: "Noted {{ name }}" }],
      isEnabled: true,
      ...extra,
    });

  it("refuses a run limit of zero", async () => {
    const r = await workflow("Zero", "crm.company.created", { maxRunsPerDay: 0 });
    expect(r.statusCode).toBe(400);
  });

  it("stops a workflow at its daily limit and counts what it held back", async () => {
    const created = await workflow("Limited", "crm.company.created", { maxRunsPerDay: 2 });
    expect(created.statusCode).toBe(201);
    expect(created.json().maxRunsPerDay).toBe(2);
    for (const n of [1, 2, 3]) expect((await event("crm.company.created", n)).statusCode).toBe(201);
    const tick = (await call("POST", "/api/v1/automation/tick", {})).json();
    expect(tick.planned).toMatchObject({ events: 3, runsCreated: 2, limited: 1 });
    const runs = await pool.query("SELECT 1 FROM automation.run");
    expect(runs.rowCount).toBe(2);
  });

  it("pauses everything and picks up where it left off", async () => {
    expect((await workflow("Unlimited", "crm.company.lifecycle_changed")).statusCode).toBe(201);
    expect((await event("crm.company.lifecycle_changed", 10)).statusCode).toBe(201);

    const noPerm = await call("PUT", "/api/v1/automation/settings", { paused: true }, tech);
    expect(noPerm.statusCode).toBe(403);
    const empty = await call("PUT", "/api/v1/automation/settings", {});
    expect(empty.statusCode).toBe(400);

    const on = await call("PUT", "/api/v1/automation/settings", { paused: true });
    expect(on.json().paused).toBe(true);
    expect((await call("GET", "/api/v1/automation/status")).json().paused).toBe(true);

    const held = (await call("POST", "/api/v1/automation/tick", {})).json();
    expect(held.planned).toMatchObject({ events: 0, runsCreated: 0, paused: true });
    const waiting = await pool.query(
      "SELECT 1 FROM automation.event WHERE processed_at IS NULL AND event_type = 'crm.company.lifecycle_changed'",
    );
    expect(waiting.rowCount).toBe(1);

    const off = await call("PUT", "/api/v1/automation/settings", { paused: false });
    expect(off.json().paused).toBe(false);
    const resumed = (await call("POST", "/api/v1/automation/tick", {})).json();
    expect(resumed.planned.runsCreated).toBe(1);
  });
});
