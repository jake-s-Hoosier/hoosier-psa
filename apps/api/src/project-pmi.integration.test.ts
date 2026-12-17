import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("project risk register and change control (integration)", () => {
  const dbName = `hoosier_pmi_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let projectId: number;
  let plainProjectId: number;

  const call = (
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    url: string,
    payload?: unknown,
  ) =>
    app.inject({
      method,
      url,
      headers: { "x-dev-member-id": String(boss) },
      payload: payload as object | undefined,
    });
  async function one(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  const base = () => `/api/v1/projects/${projectId}`;

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await migrateUp(pool);
    await ensureMarker(pool, "test");
    await syncPermissions(pool);
    boss = await one(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('boss','Boss','Person','b@example.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    const statusId = await one("SELECT id FROM crm.company_status WHERE name = 'Active'");
    const companyId = await one(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ('PMICO','PMI Co',$1) RETURNING id",
      [statusId],
    );
    projectId = await one(
      "INSERT INTO project.project (company_id, name, billing_method, billing_amount) VALUES ($1, 'Campus build', 'fixed_fee', 50000) RETURNING id",
      [companyId],
    );
    plainProjectId = await one(
      "INSERT INTO project.project (company_id, name, billing_method, billing_amount) VALUES ($1, 'Small job', 'fixed_fee', 1000) RETURNING id",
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
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("refuses new records until PMI extras are on", async () => {
    const r = await call("POST", `/api/v1/projects/${plainProjectId}/risks`, {
      title: "Supply delay",
    });
    expect(r.statusCode).toBe(409);
    expect((await call("GET", `/api/v1/projects/${plainProjectId}/pmi`)).json().enabled).toBe(
      false,
    );
    const on = await call("PUT", `${base()}/plan/settings`, {
      planEnabled: true,
      methodology: "pmi",
      pmiTools: true,
    });
    expect(on.statusCode).toBe(200);
    expect((await call("GET", `${base()}/pmi`)).json().enabled).toBe(true);
  });

  it("keeps a risk register with a score and a summary", async () => {
    const a = await call("POST", `${base()}/risks`, {
      title: "Lift delivery slips",
      probability: 4,
      impact: 5,
    });
    expect(a.statusCode).toBe(201);
    await call("POST", `${base()}/risks`, { title: "Permit questions", probability: 2, impact: 2 });
    const bad = await call("POST", `${base()}/risks`, { title: "Out of range", probability: 9 });
    expect(bad.statusCode).toBe(400);
    const pmi = (await call("GET", `${base()}/pmi`)).json();
    expect(pmi.risks[0].title).toBe("Lift delivery slips");
    expect(pmi.risks[0].score).toBe(20);
    expect(pmi.summary).toMatchObject({ openRisks: 2, highRisks: 1 });
    const upd = await call("PATCH", `${base()}/risks/${a.json().id}`, {
      status: "closed",
      mitigation: "Ordered early",
    });
    expect(upd.statusCode).toBe(200);
    const after = (await call("GET", `${base()}/pmi`)).json();
    expect(after.summary).toMatchObject({ openRisks: 1, highRisks: 0 });
    expect((await call("DELETE", `${base()}/risks/${a.json().id}`)).statusCode).toBe(204);
    expect((await call("PATCH", `${base()}/risks/999999`, { status: "closed" })).statusCode).toBe(
      404,
    );
  });

  it("walks a change request from draft to approved to implemented, numbering within the project", async () => {
    const c1 = await call("POST", `${base()}/changes`, {
      title: "Add two cameras",
      reason: "Customer request",
      costImpact: 3200,
      scheduleImpactDays: 3,
    });
    expect(c1.statusCode).toBe(201);
    const c2 = await call("POST", `${base()}/changes`, {
      title: "Drop the lobby reader",
      costImpact: -900,
      submit: true,
    });
    const list1 = (await call("GET", `${base()}/pmi`)).json().changes;
    expect(list1.map((c: { number: number; status: string }) => [c.number, c.status])).toEqual([
      [2, "submitted"],
      [1, "draft"],
    ]);
    // A draft cannot be decided before it is submitted.
    expect(
      (await call("POST", `${base()}/changes/${c1.json().id}/decide`, { decision: "approved" }))
        .statusCode,
    ).toBe(409);
    expect((await call("POST", `${base()}/changes/${c1.json().id}/submit`)).statusCode).toBe(200);
    expect(
      (await call("PATCH", `${base()}/changes/${c1.json().id}`, { costImpact: 3500 })).statusCode,
    ).toBe(200);
    expect(
      (
        await call("POST", `${base()}/changes/${c1.json().id}/decide`, {
          decision: "approved",
          note: "OK by customer",
        })
      ).statusCode,
    ).toBe(200);
    expect(
      (await call("POST", `${base()}/changes/${c2.json().id}/decide`, { decision: "rejected" }))
        .statusCode,
    ).toBe(200);
    // Decided requests are locked.
    expect(
      (await call("PATCH", `${base()}/changes/${c1.json().id}`, { costImpact: 1 })).statusCode,
    ).toBe(409);
    expect((await call("POST", `${base()}/changes/${c2.json().id}/implement`)).statusCode).toBe(
      409,
    );
    expect((await call("POST", `${base()}/changes/${c1.json().id}/implement`)).statusCode).toBe(
      200,
    );
    const pmi = (await call("GET", `${base()}/pmi`)).json();
    expect(pmi.summary).toMatchObject({
      pendingChanges: 0,
      approvedCostImpact: "3500.00",
      approvedScheduleDays: 3,
    });
    const done = pmi.changes.find((c: { id: number }) => c.id === c1.json().id);
    expect(done).toMatchObject({
      status: "implemented",
      decidedBy: "Boss Person",
      decisionNote: "OK by customer",
    });
  });

  it("changes nothing about the project's billing", async () => {
    const r = await pool.query(
      "SELECT billing_amount::text AS amt FROM project.project WHERE id = $1",
      [projectId],
    );
    expect(r.rows[0]?.amt).toBe("50000.00");
  });
});
