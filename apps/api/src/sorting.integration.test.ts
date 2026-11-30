import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { AGREEMENT_SORT } from "./routes/agreements.js";
import { AUDIT_ENTITIES } from "./routes/audit.js";
import { INVOICE_SORT } from "./routes/billing.js";
import { COMPANY_SORT } from "./routes/companies.js";
import { ORDER_SORT } from "./routes/orders.js";
import { PO_SORT } from "./routes/procurement.js";
import { PROJECT_SORT } from "./routes/projects.js";
import { OPP_SORT } from "./routes/sales.js";
import { TICKET_SORT } from "./routes/tickets.js";
import { TIME_SORT } from "./routes/time.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("sorting and saved table views (integration)", () => {
  const dbName = `hoosier_sort_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  const get = (url: string) =>
    app.inject({ method: "GET", url, headers: { "x-dev-member-id": String(boss) } });

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await migrateUp(pool);
    await ensureMarker(pool, "test");
    boss = Number(
      (
        await pool.query<{ id: string }>(
          "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('b','Bo','Boss','b@e.com') RETURNING id",
        )
      ).rows[0]?.id,
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    for (const [ident, name, phone] of [
      ["B1", "bravo", "555-0300"],
      ["A1", "Alpha", null],
      ["C1", "Charlie", "555-0100"],
    ])
      await pool.query(
        "INSERT INTO crm.company (identifier, name, phone, status_id) VALUES ($1,$2,$3,(SELECT id FROM crm.company_status WHERE name='Active'))",
        [ident, name, phone],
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
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  const names = async (q: string) =>
    ((await get(`/api/v1/companies?${q}`)).json().items as Array<{ name: string }>).map(
      (c) => c.name,
    );

  it("sorts by a column in either direction, ignoring case, with empty values last", async () => {
    expect(await names("sort=name&dir=asc")).toEqual(["Alpha", "bravo", "Charlie"]);
    expect(await names("sort=name&dir=desc")).toEqual(["Charlie", "bravo", "Alpha"]);
    expect(await names("sort=phone&dir=asc")).toEqual(["Charlie", "bravo", "Alpha"]); // no phone: last
    expect(await names("sort=phone&dir=desc")).toEqual(["bravo", "Charlie", "Alpha"]);
  });

  it("ignores a column it does not know, instead of passing it to the database", async () => {
    const r = await get("/api/v1/companies?sort=name;drop table crm.company&dir=asc");
    expect(r.statusCode).toBe(200);
    expect(await names("sort=nonsense")).toEqual(["Alpha", "bravo", "Charlie"]); // the default order
  });

  // Every column a screen can sort by must run as real SQL against the real list query, both directions.
  const lists: Array<[string, string, Record<string, string>]> = [
    ["companies", "/api/v1/companies?", COMPANY_SORT],
    ["tickets", "/api/v1/tickets?", TICKET_SORT],
    ["projects", "/api/v1/projects?", PROJECT_SORT],
    ["opportunities", "/api/v1/sales/opportunities?", OPP_SORT],
    ["agreements", "/api/v1/agreements?status=all&", AGREEMENT_SORT],
    ["invoices", "/api/v1/billing/invoices?", INVOICE_SORT],
    ["time entries", "/api/v1/time-entries?from=2020-01-01&to=2030-01-01&", TIME_SORT],
    ["sales orders", "/api/v1/sales/orders?", ORDER_SORT],
    ["purchase orders", "/api/v1/procurement/orders?", PO_SORT],
  ];
  for (const [label, base, map] of lists)
    it(`${label}: every sortable column works`, async () => {
      for (const key of Object.keys(map))
        for (const dir of ["asc", "desc"]) {
          const r = await get(`${base}sort=${key}&dir=${dir}`);
          expect(r.statusCode, `${label} sort=${key} ${dir}: ${r.body}`).toBe(200);
        }
    });

  it("saves a person's own table view and gives it back, replacing on the next save", async () => {
    const put = (body: object) =>
      app.inject({
        method: "PUT",
        url: "/api/v1/me/views/companies",
        headers: { "x-dev-member-id": String(boss) },
        payload: body,
      });
    expect((await put({ columns: ["name", "phone"], sort: "name", dir: "desc" })).statusCode).toBe(
      204,
    );
    expect((await get("/api/v1/me/views")).json().items).toEqual([
      { key: "companies", columns: ["name", "phone"], sort: "name", dir: "desc" },
    ]);
    await put({ columns: null, sort: null, dir: null });
    expect((await get("/api/v1/me/views")).json().items).toEqual([
      { key: "companies", columns: null, sort: null, dir: null },
    ]);
    expect((await put({ columns: [], sort: "x", dir: "sideways" })).statusCode).toBe(400);
  });

  it("shows who changed what on a record, and every record type's history query runs", async () => {
    const id = (await pool.query("SELECT id FROM crm.company WHERE identifier = 'A1'")).rows[0].id;
    const patch = await app.inject({
      method: "PATCH",
      url: `/api/v1/companies/${id}`,
      headers: { "x-dev-member-id": String(boss) },
      payload: { phone: "555-0999" },
    });
    expect(patch.statusCode).toBe(200);
    const r = await get(`/api/v1/audit/company/${id}`);
    expect(r.statusCode, r.body).toBe(200);
    const edit = r.json().items.find((e: { action: string }) => e.action === "UPDATE");
    expect(edit.by).toBe("Bo Boss");
    expect(edit.changes).toContainEqual({ field: "phone", from: null, to: "555-0999" });
    expect(r.json().items.at(-1).action).toBe("INSERT");

    for (const entity of Object.keys(AUDIT_ENTITIES))
      expect((await get(`/api/v1/audit/${entity}/1`)).statusCode, entity).toBe(200);
    expect((await get("/api/v1/audit/nonsense/1")).statusCode).toBe(404);
  });
});
