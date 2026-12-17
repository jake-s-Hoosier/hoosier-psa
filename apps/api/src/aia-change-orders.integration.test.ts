import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("AIA change orders (integration)", () => {
  const dbName = `hoosier_aiaco_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let projectId: number;
  let equipmentLine: number;

  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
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
  const base = () => `/api/v1/projects/${projectId}/aia`;
  const fee = async () =>
    (
      await pool.query<{ a: string }>(
        "SELECT billing_amount::text AS a FROM project.project WHERE id = $1",
        [projectId],
      )
    ).rows[0]?.a;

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
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ('COCO','CO Co',$1) RETURNING id",
      [statusId],
    );
    projectId = await one(
      "INSERT INTO project.project (company_id, name, billing_method, billing_amount) VALUES ($1, 'School access control', 'fixed_fee', 100000) RETURNING id",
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
    await call("PUT", `${base()}/settings`, { aiaBilling: true, retainagePct: 10 });
    equipmentLine = (
      await call("POST", `${base()}/sov`, { description: "Equipment", scheduledValue: 60000 })
    ).json().current.lines[0].sovLineId;
    await call("POST", `${base()}/sov`, { description: "Labor", scheduledValue: 40000 });
  }, 60_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("adds work as a new schedule line and raises the contract with it", async () => {
    const r = await call("POST", `${base()}/change-orders`, {
      title: "Two parking cameras",
      amount: 4200,
    });
    expect(r.statusCode).toBe(201);
    const o = r.json();
    expect(o).toMatchObject({
      contractSum: "104200.00",
      originalContract: "100000.00",
      netChangeOrders: "4200.00",
    });
    expect(o.sovMatchesContract).toBe(true);
    expect(o.changeOrders[0]).toMatchObject({ number: 1, addedLine: true, sovLineNo: 3 });
    expect(o.current.lines[2].description).toBe("Change order 1: Two parking cameras");
    expect(await fee()).toBe("104200.00");
  });

  it("refuses odd requests", async () => {
    expect(
      (await call("POST", `${base()}/change-orders`, { title: "Zero", amount: 0 })).statusCode,
    ).toBe(400);
    expect(
      (await call("POST", `${base()}/change-orders`, { title: "Cut", amount: -500 })).statusCode,
    ).toBe(422);
    expect(
      (
        await call("POST", `${base()}/change-orders`, {
          title: "Cut",
          amount: -999999,
          sovLineId: equipmentLine,
        })
      ).statusCode,
    ).toBe(422);
    expect(await fee()).toBe("104200.00");
  });

  it("reduces a line, but never below what was billed, and not while an application is open", async () => {
    await call("PUT", `${base()}/draft`, {
      periodTo: "2027-01-31",
      lines: [{ sovLineId: equipmentLine, workThisPeriod: 50000 }],
    });
    const open = await call("POST", `${base()}/change-orders`, {
      title: "Deduct reader",
      amount: -1000,
      sovLineId: equipmentLine,
    });
    expect(open.statusCode).toBe(409);
    expect((await call("POST", `${base()}/draft/bill`, {})).statusCode).toBe(201);
    const tooFar = await call("POST", `${base()}/change-orders`, {
      title: "Deduct too much",
      amount: -20000,
      sovLineId: equipmentLine,
    });
    expect(tooFar.statusCode).toBe(422);
    const ok = await call("POST", `${base()}/change-orders`, {
      title: "Drop the lobby reader",
      amount: -5000,
      sovLineId: equipmentLine,
    });
    expect(ok.statusCode).toBe(201);
    expect(ok.json()).toMatchObject({ contractSum: "99200.00", netChangeOrders: "-800.00" });
    expect(ok.json().sovMatchesContract).toBe(true);
    expect(ok.json().changeOrders.map((c: { number: number }) => c.number)).toEqual([1, 2]);
  });

  it("turns an approved change request into a change order, once", async () => {
    await call("PUT", `/api/v1/projects/${projectId}/plan/settings`, {
      planEnabled: true,
      methodology: "pmi",
      pmiTools: true,
    });
    const draft = await call("POST", `/api/v1/projects/${projectId}/changes`, {
      title: "Add camera",
      costImpact: 1500,
      submit: true,
    });
    const crId = draft.json().id;
    const early = await call("POST", `${base()}/change-orders`, {
      title: "Add camera",
      amount: 1500,
      changeRequestId: crId,
    });
    expect(early.statusCode).toBe(409);
    await call("POST", `/api/v1/projects/${projectId}/changes/${crId}/decide`, {
      decision: "approved",
    });
    const made = await call("POST", `${base()}/change-orders`, {
      title: "Add camera",
      amount: 1500,
      changeRequestId: crId,
    });
    expect(made.statusCode).toBe(201);
    expect(made.json().contractSum).toBe("100700.00");
    const status = await pool.query("SELECT status FROM project.change_request WHERE id = $1", [
      crId,
    ]);
    expect(status.rows[0]?.status).toBe("implemented");
    const again = await call("POST", `${base()}/change-orders`, {
      title: "Add camera again",
      amount: 1500,
      changeRequestId: crId,
    });
    expect(again.statusCode).toBe(409);
  });

  it("shows the change orders on the printed application", async () => {
    const ov = (await call("GET", base())).json();
    const appId = ov.applications[0].id;
    const r = await app.inject({
      method: "GET",
      url: `${base()}/applications/${appId}/pdf`,
      headers: { "x-dev-member-id": String(boss) },
    });
    expect(r.statusCode).toBe(200);
    expect(r.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
    expect(ov.netChangeOrders).toBe("700.00");
  });
});
