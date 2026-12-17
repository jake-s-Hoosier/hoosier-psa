import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("company timeline with tickets, invoices and payments", () => {
  const dbName = `hoosier_timeline_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let crmOnly: number;
  let companyId: number;

  const get = (url: string, who: number) =>
    app.inject({ method: "GET", url, headers: { "x-dev-member-id": String(who) } });
  async function one(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }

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
    crmOnly = await one(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('crm','Crm','Only','c@example.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    const roleId = await one("INSERT INTO iam.role (name) VALUES ('CrmOnly') RETURNING id");
    await pool.query(
      "INSERT INTO iam.role_permission (role_id, permission_key) VALUES ($1, 'crm.company.read')",
      [roleId],
    );
    await pool.query("INSERT INTO iam.member_role (member_id, role_id) VALUES ($1, $2)", [
      crmOnly,
      roleId,
    ]);
    const statusId = await one("SELECT id FROM crm.company_status WHERE name = 'Active'");
    companyId = await one(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ('TLCO','Timeline Co',$1) RETURNING id",
      [statusId],
    );
    const board = await one("INSERT INTO service.board (name) VALUES ('Service') RETURNING id");
    const st = await one(
      "INSERT INTO service.board_status (board_id, name, is_default) VALUES ($1,'New',true) RETURNING id",
      [board],
    );
    const pri = await one("SELECT id FROM service.priority ORDER BY id LIMIT 1");
    await pool.query(
      "INSERT INTO service.ticket (summary, company_id, board_id, status_id, priority_id) VALUES ('Camera offline', $1, $2, $3, $4)",
      [companyId, board, st, pri],
    );
    await pool.query(
      "INSERT INTO billing.invoice (company_id, status, invoice_date, due_date, invoice_number, subtotal, total, posted_at) VALUES ($1,'posted',current_date,current_date,9001,120,120,now())",
      [companyId],
    );
    await pool.query(
      "INSERT INTO billing.invoice (company_id, status, invoice_date, due_date, subtotal, total) VALUES ($1,'draft',current_date,current_date,55,55)",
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

  it("shows tickets and posted invoices (not drafts) to someone who may see them", async () => {
    const r = await get(`/api/v1/crm/companies/${companyId}/timeline`, boss);
    expect(r.statusCode).toBe(200);
    const items = r.json().items as Array<{ recordSource: string; subject: string }>;
    expect(
      items.some((i) => i.recordSource === "ticket" && i.subject.includes("Camera offline")),
    ).toBe(true);
    const inv = items.filter((i) => i.recordSource === "invoice");
    expect(inv.length).toBe(1);
    expect(inv[0]?.subject).toContain("9001");
  });

  it("leaves them out for someone without ticket and billing access", async () => {
    const r = await get(`/api/v1/crm/companies/${companyId}/timeline`, crmOnly);
    expect(r.statusCode).toBe(200);
    const kinds = (r.json().items as Array<{ recordSource: string }>).map((i) => i.recordSource);
    expect(kinds).not.toContain("ticket");
    expect(kinds).not.toContain("invoice");
  });
});
