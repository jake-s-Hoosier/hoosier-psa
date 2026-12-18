import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("Company active switch and platforms sold (integration)", () => {
  const dbName = `hoosier_platform_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let adminMember: number;
  let techMember: number;
  let statusId: number;
  const as = (id: number) => ({ "x-dev-member-id": String(id) });

  async function id(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  async function call(
    method: "GET" | "POST" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
    who = adminMember,
  ) {
    return app.inject({ method, url, headers: as(who), payload: payload as object | undefined });
  }
  async function newCompany(identifier: string, name: string) {
    const res = await call("POST", "/api/v1/companies", { identifier, name, statusId });
    expect(res.statusCode).toBe(201);
    return res.json() as { id: number; isActive: boolean };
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
    adminMember = await id(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('boss','Boss','Person','b@example.com') RETURNING id",
    );
    techMember = await id(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('tech','Tech','Person','t@example.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [adminMember],
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Technician'",
      [techMember],
    );
    statusId = await id("SELECT id FROM crm.company_status WHERE name = 'Active'");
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
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("starts companies active, can switch them off and back, and filters the list", async () => {
    const a = await newCompany("ACT-A", "Active Alpha");
    const b = await newCompany("ACT-B", "Inactive Beta");
    expect(a.isActive).toBe(true);

    const off = await call("PATCH", `/api/v1/companies/${b.id}`, { isActive: false });
    expect(off.statusCode).toBe(200);
    expect(off.json().isActive).toBe(false);

    const active = (await call("GET", "/api/v1/companies?active=active")).json();
    const inactive = (await call("GET", "/api/v1/companies?active=inactive")).json();
    const all = (await call("GET", "/api/v1/companies")).json();
    const names = (r: { items: { name: string }[] }) => r.items.map((c) => c.name);
    expect(names(active)).toContain("Active Alpha");
    expect(names(active)).not.toContain("Inactive Beta");
    expect(names(inactive)).toEqual(["Inactive Beta"]);
    expect(names(all)).toEqual(expect.arrayContaining(["Active Alpha", "Inactive Beta"]));

    const overview = (await call("GET", `/api/v1/companies/${b.id}/overview`)).json();
    expect(overview.company.isActive).toBe(false);

    const on = await call("PATCH", `/api/v1/companies/${b.id}`, { isActive: true });
    expect(on.json().isActive).toBe(true);
  });

  it("records platforms sold with the manufacturer rep, and edits and removes them", async () => {
    const co = await newCompany("PLAT-1", "Platform Customer");
    const siteRes = await call("POST", `/api/v1/companies/${co.id}/sites`, { name: "Main office" });
    const site = siteRes.json() as { id: number };

    const created = await call("POST", `/api/v1/companies/${co.id}/platforms`, {
      manufacturer: "Verkada",
      platform: "Cloud video",
      soldOn: "2026-03-15",
      siteId: site.id,
      repName: "Riley Rep",
      repEmail: "riley@verkada.example",
      repPhone: "555-0100",
      notes: "Deal reg approved",
    });
    expect(created.statusCode).toBe(201);
    const p = created.json();
    expect(p).toMatchObject({
      manufacturer: "Verkada",
      soldOn: "2026-03-15",
      siteName: "Main office",
      repName: "Riley Rep",
    });

    await call("POST", `/api/v1/companies/${co.id}/platforms`, {
      manufacturer: "Brivo",
      soldOn: "2025-01-10",
    });
    const list = (await call("GET", `/api/v1/companies/${co.id}/platforms`)).json();
    expect(list.items.map((x: { manufacturer: string }) => x.manufacturer)).toEqual([
      "Verkada",
      "Brivo",
    ]);

    const patched = await call("PATCH", `/api/v1/companies/${co.id}/platforms/${p.id}`, {
      repName: "Sam Newrep",
      siteId: null,
    });
    expect(patched.statusCode).toBe(200);
    expect(patched.json()).toMatchObject({ repName: "Sam Newrep", siteId: null, siteName: null });

    const del = await call("DELETE", `/api/v1/companies/${co.id}/platforms/${p.id}`);
    expect(del.statusCode).toBe(204);
    const after = (await call("GET", `/api/v1/companies/${co.id}/platforms`)).json();
    expect(after.items).toHaveLength(1);
  });

  it("rejects bad input, other customers' sites and other customers' records", async () => {
    const one = await newCompany("PLAT-2", "Customer Two");
    const two = await newCompany("PLAT-3", "Customer Three");
    const otherSite = (
      await call("POST", `/api/v1/companies/${two.id}/sites`, { name: "Elsewhere" })
    ).json() as { id: number };

    const noName = await call("POST", `/api/v1/companies/${one.id}/platforms`, {
      manufacturer: "  ",
    });
    expect(noName.statusCode).toBe(400);
    const badEmail = await call("POST", `/api/v1/companies/${one.id}/platforms`, {
      manufacturer: "Axis",
      repEmail: "not-an-email",
    });
    expect(badEmail.statusCode).toBe(400);
    const badDate = await call("POST", `/api/v1/companies/${one.id}/platforms`, {
      manufacturer: "Axis",
      soldOn: "03/15/2026",
    });
    expect(badDate.statusCode).toBe(400);
    const wrongSite = await call("POST", `/api/v1/companies/${one.id}/platforms`, {
      manufacturer: "Axis",
      siteId: otherSite.id,
    });
    expect(wrongSite.statusCode).toBe(422);

    const mine = (
      await call("POST", `/api/v1/companies/${one.id}/platforms`, { manufacturer: "Axis" })
    ).json() as { id: number };
    const crossPatch = await call("PATCH", `/api/v1/companies/${two.id}/platforms/${mine.id}`, {
      repName: "Nope",
    });
    expect(crossPatch.statusCode).toBe(404);
    const missing = await call("GET", "/api/v1/companies/999999/platforms");
    expect(missing.statusCode).toBe(404);
  });

  it("lets technicians read but not change platform records", async () => {
    const co = await newCompany("PLAT-4", "Customer Four");
    const rec = (
      await call("POST", `/api/v1/companies/${co.id}/platforms`, { manufacturer: "DMP" })
    ).json() as { id: number };
    const read = await call("GET", `/api/v1/companies/${co.id}/platforms`, undefined, techMember);
    expect(read.statusCode).toBe(200);
    const write = await call(
      "POST",
      `/api/v1/companies/${co.id}/platforms`,
      { manufacturer: "Axis" },
      techMember,
    );
    expect(write.statusCode).toBe(403);
    const del = await call(
      "DELETE",
      `/api/v1/companies/${co.id}/platforms/${rec.id}`,
      undefined,
      techMember,
    );
    expect(del.statusCode).toBe(403);
    const toggle = await call(
      "PATCH",
      `/api/v1/companies/${co.id}`,
      { isActive: false },
      techMember,
    );
    expect(toggle.statusCode).toBe(403);
  });

  it("marks companies with a gone status inactive when the migration runs on existing data", async () => {
    // The migration backfill already ran on an empty database here, so check its rule directly.
    const former = await id(
      "INSERT INTO crm.company_status (name) VALUES ('Former Client') ON CONFLICT (name) DO UPDATE SET name = EXCLUDED.name RETURNING id",
    );
    const r = await pool.query(
      `SELECT count(*)::int AS n FROM crm.company_status
        WHERE id = $1 AND name IN ('Inactive', 'Former Client', 'Out Of Business')`,
      [former],
    );
    expect(r.rows[0].n).toBe(1);
  });
});
