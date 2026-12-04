import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("product catalog API (integration)", () => {
  const dbName = `hoosier_product_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let readOnly: ReturnType<typeof buildApp>;
  const ids: Record<string, number> = {};
  let productId: number;

  const call = (who: string, method: "GET" | "POST" | "PATCH", url: string, payload?: object) =>
    app.inject({ method, url, payload, headers: { "x-dev-member-id": String(ids[who]) } });

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await migrateUp(pool);
    await ensureMarker(pool, "test");
    for (const [who, role] of [
      ["manager", "Manager"],
      ["sales", "Sales"],
      ["tech", "Technician"],
      ["norole", null],
    ] as const) {
      const m = await pool.query<{ id: string }>(
        `INSERT INTO iam.member (identifier, first_name, last_name, email)
         VALUES ($1::text, $1::text, 'Test', $1::text || '@example.com') RETURNING id`,
        [who],
      );
      ids[who] = Number(m.rows[0]?.id);
      if (role)
        await pool.query(
          "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = $2",
          [ids[who], role],
        );
    }
    const config = { AUTH_MODE: "dev", LOG_LEVEL: "silent", APP_ENV: "test" } as const;
    app = buildApp({ pool, config: { ...config, DB_WRITE_MODE: "read_write" } });
    readOnly = buildApp({ pool, config: { ...config, DB_WRITE_MODE: "read_only" } });
  });

  afterAll(async () => {
    await app?.close();
    await readOnly?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
  });

  it("creates and edits a product, and audits who did it", async () => {
    const created = await call("manager", "POST", "/api/v1/products", {
      identifier: "CAM-4MP",
      description: "4MP dome camera",
      kind: "inventory",
      unitPrice: 250,
      unitCost: 140.1234,
      manufacturer: "Acme",
    });
    expect(created.statusCode).toBe(201);
    productId = created.json().id;
    expect(created.json()).toMatchObject({ unitCost: 140.1234, isActive: true, vendor: null });

    const patched = await call("manager", "PATCH", `/api/v1/products/${productId}`, {
      unitPrice: 275,
      qbItemFullName: "CAM-4MP",
      manufacturer: "",
    });
    expect(patched.json()).toMatchObject({
      unitPrice: 275,
      qbItemFullName: "CAM-4MP",
      manufacturer: null,
      unitCost: 140.1234,
    });
    const audit = await call("manager", "GET", `/api/v1/audit/product/${productId}`);
    expect(audit.json().items[0].by).toBe("manager Test");

    const dup = await call("manager", "POST", "/api/v1/products", {
      identifier: "cam-4mp",
      description: "x",
      kind: "inventory",
    });
    expect(dup.statusCode).toBe(409);
    expect(dup.json().detail).toContain("identifier");
  });

  it("finds products by text and filters", async () => {
    await call("manager", "POST", "/api/v1/products", {
      identifier: "OLD-100%",
      description: "Retired cable",
      kind: "non_inventory",
      isActive: false,
    });
    const list = async (q: string) =>
      (
        (await call("manager", "GET", `/api/v1/products?${q}`)).json().items as Array<{
          identifier: string;
        }>
      ).map((p) => p.identifier);
    expect(await list("")).toEqual(["CAM-4MP"]);
    expect(await list("status=all&sort=unitPrice&dir=asc")).toEqual(["OLD-100%", "CAM-4MP"]);
    expect(await list("status=inactive&q=100%25")).toEqual(["OLD-100%"]);
    expect(await list("status=all&q=dome")).toEqual(["CAM-4MP"]);
    expect(await list("status=all&missingQbItem=true")).toEqual(["OLD-100%"]);
    expect(await list("kind=service")).toEqual([]);
  });

  it("keeps unit cost from people without the permission", async () => {
    for (const who of ["sales", "tech"]) {
      const one = await call(who, "GET", `/api/v1/products/${productId}`);
      expect(one.statusCode).toBe(200);
      expect(one.json()).not.toHaveProperty("unitCost");
      const list = await call(who, "GET", "/api/v1/products?sort=unitCost");
      expect(list.json().items[0]).not.toHaveProperty("unitCost");
      const found = await call(who, "GET", "/api/v1/lookups/products?q=CAM");
      if (found.statusCode === 200) expect(found.json().items[0]).not.toHaveProperty("unitCost");
    }
    const found = await call("manager", "GET", "/api/v1/lookups/products?q=CAM");
    expect(Number(found.json().items[0].unitCost)).toBe(140.1234);
    expect(
      (await call("sales", "PATCH", `/api/v1/products/${productId}`, { notes: "x" })).statusCode,
    ).toBe(403);
    expect((await call("norole", "GET", "/api/v1/products")).statusCode).toBe(403);
  });

  it("refuses cost changes and cost history from an editor who may not see cost", async () => {
    await pool.query("INSERT INTO iam.role (name) VALUES ('Catalog clerk')");
    await syncPermissions(pool);
    await pool.query(
      `INSERT INTO iam.role_permission (role_id, permission_key)
       SELECT r.id, k FROM iam.role r, unnest(ARRAY['catalog.product.read','catalog.manage','system.audit.read']) k
        WHERE r.name = 'Catalog clerk'`,
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Catalog clerk'",
      [ids.norole],
    );
    const url = `/api/v1/products/${productId}`;
    expect((await call("norole", "PATCH", url, { unitCost: 1 })).statusCode).toBe(403);
    expect((await call("norole", "PATCH", url, { notes: "checked" })).statusCode).toBe(200);
    await call("manager", "PATCH", url, { unitCost: 150 });
    const audit = await call("norole", "GET", `/api/v1/audit/product/${productId}`);
    expect(audit.statusCode).toBe(200);
    expect(JSON.stringify(audit.json())).not.toContain("unit_cost");
  });

  it("rejects writes in read-only mode", async () => {
    const headers = { "x-dev-member-id": String(ids.manager) };
    const post = await readOnly.inject({
      method: "POST",
      url: "/api/v1/products",
      headers,
      payload: { identifier: "NO", description: "no", kind: "service" },
    });
    const patch = await readOnly.inject({
      method: "PATCH",
      url: `/api/v1/products/${productId}`,
      headers,
      payload: { notes: "no" },
    });
    expect([post.statusCode, patch.statusCode]).toEqual([403, 403]);
    expect((await readOnly.inject({ url: "/api/v1/products", headers })).statusCode).toBe(200);
  });
});
