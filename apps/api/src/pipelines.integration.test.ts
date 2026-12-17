import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("sales pipelines (integration)", () => {
  const dbName = `hoosier_pipelines_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let reader: number;
  let companyId: number;
  let grantsId = 0;

  const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown, who = boss) =>
    app.inject({
      method,
      url,
      headers: { "x-dev-member-id": String(who) },
      payload: payload as object | undefined,
    });
  async function one(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  type Stage = { id: number; name: string; pipelineId: number; isWon: boolean; isLost: boolean };
  const stagesOf = async (pipelineId: number) =>
    (await call("GET", `/api/v1/sales/stages?pipelineId=${pipelineId}`)).json().items as Stage[];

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
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('boss','Boss','P','b@example.com') RETURNING id",
    );
    reader = await one(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('rd','Read','Er','r@example.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    const roleId = await one("INSERT INTO iam.role (name) VALUES ('SalesReader') RETURNING id");
    await pool.query(
      "INSERT INTO iam.role_permission (role_id, permission_key) VALUES ($1, 'sales.opportunity.read')",
      [roleId],
    );
    await pool.query("INSERT INTO iam.member_role (member_id, role_id) VALUES ($1, $2)", [
      reader,
      roleId,
    ]);
    const statusId = await one("SELECT id FROM crm.company_status WHERE name = 'Active'");
    companyId = await one(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ('PLCO','Pipeline Co',$1) RETURNING id",
      [statusId],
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

  it("starts with one default pipeline holding the existing stages", async () => {
    const list = (await call("GET", "/api/v1/sales/pipelines")).json().items;
    expect(list.length).toBe(1);
    expect(list[0]).toMatchObject({ name: "Sales", isDefault: true });
    const all = (await call("GET", "/api/v1/sales/stages")).json().items as Stage[];
    expect(all.every((s) => s.pipelineId === list[0].id)).toBe(true);
  });

  it("creates a pipeline with its own Won and Lost stages", async () => {
    const r = await call("POST", "/api/v1/sales/pipelines", {
      name: "Grants",
      stages: [
        { name: "Identify grant", probability: 10 },
        { name: "Application", probability: 40 },
      ],
    });
    expect(r.statusCode).toBe(201);
    grantsId = r.json().id;
    const st = await stagesOf(grantsId);
    expect(st.map((s) => s.name)).toEqual(["Identify grant", "Application", "Won", "Lost"]);
    expect(st.filter((s) => s.isWon).length).toBe(1);
    expect(
      (
        await call("POST", "/api/v1/sales/pipelines", {
          name: "Grants",
          stages: [{ name: "A", probability: 1 }],
        })
      ).statusCode,
    ).toBe(409);
    expect(
      (
        await call("POST", "/api/v1/sales/pipelines", {
          name: "Bad",
          stages: [{ name: "Won", probability: 1 }],
        })
      ).statusCode,
    ).toBe(422);
  });

  it("puts new opportunities at the start of the chosen pipeline and filters by it", async () => {
    const g = await call("POST", "/api/v1/sales/opportunities", {
      companyId,
      name: "State school safety grant",
      pipelineId: grantsId,
      expectedAmount: 50000,
    });
    expect(g.statusCode).toBe(201);
    expect(g.json().stage).toBe("Identify grant");
    const d = await call("POST", "/api/v1/sales/opportunities", {
      companyId,
      name: "Plain commercial job",
      expectedAmount: 20000,
    });
    expect(d.statusCode).toBe(201);
    expect(d.json().stage).toBe("Qualify");
    const inGrants = (
      await call("GET", `/api/v1/sales/opportunities?pipelineId=${grantsId}`)
    ).json();
    expect(inGrants.items.map((o: { name: string }) => o.name)).toEqual([
      "State school safety grant",
    ]);
    const sum = (await call("GET", `/api/v1/sales/pipeline?pipelineId=${grantsId}`)).json().items;
    expect(sum.map((s: { stage: string }) => s.stage)).toEqual(["Identify grant", "Application"]);
    expect(sum[0].count).toBe(1);
  });

  it("will not switch off a pipeline that still has open opportunities, nor the default", async () => {
    expect(
      (await call("PATCH", `/api/v1/sales/pipelines/${grantsId}`, { isActive: false })).statusCode,
    ).toBe(409);
    const def = (await call("GET", "/api/v1/sales/pipelines"))
      .json()
      .items.find((p: { isDefault: boolean }) => p.isDefault);
    expect(
      (await call("PATCH", `/api/v1/sales/pipelines/${def.id}`, { isActive: false })).statusCode,
    ).toBe(409);
    expect(
      (await call("PATCH", `/api/v1/sales/pipelines/${grantsId}`, { name: "Grant funded" }))
        .statusCode,
    ).toBe(200);
  });

  it("adds, renames and protects stages", async () => {
    const add = await call("POST", `/api/v1/sales/pipelines/${grantsId}/stages`, {
      name: "Awarded, contracting",
      probability: 80,
    });
    expect(add.statusCode).toBe(201);
    expect(
      (
        await call("POST", `/api/v1/sales/pipelines/${grantsId}/stages`, {
          name: "Application",
          probability: 5,
        })
      ).statusCode,
    ).toBe(409);
    const st = await stagesOf(grantsId);
    const won = st.find((s) => s.isWon) as Stage;
    expect(
      (await call("PATCH", `/api/v1/sales/stages/${won.id}`, { isActive: false })).statusCode,
    ).toBe(409);
    const first = st[0] as Stage;
    expect(
      (await call("PATCH", `/api/v1/sales/stages/${first.id}`, { isActive: false })).statusCode,
    ).toBe(409); // has an opportunity
    expect(
      (await call("PATCH", `/api/v1/sales/stages/${first.id}`, { name: "Find grant" })).statusCode,
    ).toBe(200);
  });

  it("closing a grant moves it to that pipeline's own Won stage", async () => {
    const opp = (await call("GET", `/api/v1/sales/opportunities?pipelineId=${grantsId}`)).json()
      .items[0];
    const won = (await stagesOf(grantsId)).find((s) => s.isWon) as Stage;
    const r = await call("PATCH", `/api/v1/sales/opportunities/${opp.id}`, { stageId: won.id });
    expect(r.statusCode).toBe(200);
    expect(r.json().closedAt).not.toBeNull();
    expect(r.json().stageId).toBe(won.id);
  });

  it("keeps changes to people who may make them", async () => {
    expect((await call("GET", "/api/v1/sales/pipelines", undefined, reader)).statusCode).toBe(200);
    expect(
      (
        await call(
          "POST",
          "/api/v1/sales/pipelines",
          { name: "Nope", stages: [{ name: "A", probability: 1 }] },
          reader,
        )
      ).statusCode,
    ).toBe(403);
  });

  it("lets sales staff work deals but keeps pipeline management to pipeline managers", async () => {
    const writer = await one(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('seller','Sel','Ler','s@example.com') RETURNING id",
    );
    const role = await one("INSERT INTO iam.role (name) VALUES ('SalesWriter') RETURNING id");
    await pool.query(
      "INSERT INTO iam.role_permission (role_id, permission_key) SELECT $1, k FROM unnest(ARRAY['sales.opportunity.read','sales.opportunity.write']) AS k",
      [role],
    );
    await pool.query("INSERT INTO iam.member_role (member_id, role_id) VALUES ($1, $2)", [
      writer,
      role,
    ]);
    const body = { name: "Nope", stages: [{ name: "A", probability: 1 }] };
    expect((await call("POST", "/api/v1/sales/pipelines", body, writer)).statusCode).toBe(403);
    expect(
      (await call("PATCH", `/api/v1/sales/pipelines/${grantsId}`, { name: "X" }, writer))
        .statusCode,
    ).toBe(403);
    expect((await call("GET", "/api/v1/sales/pipelines", undefined, writer)).statusCode).toBe(200);
    expect(
      (await call("POST", "/api/v1/sales/pipelines", { ...body, name: "Yes" })).statusCode,
    ).toBe(201);
  });
});
