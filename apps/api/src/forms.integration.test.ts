import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";
import {
  RateLimiter,
  normalizeFields,
  normalizePhone,
  validateSubmission,
} from "./forms/engine.js";

describe("form checks", () => {
  it("always keeps email, and required", () => {
    const f = normalizeFields([
      { key: "first_name", required: true },
      { key: "bogus", required: true },
    ]);
    expect(f.map((x) => x.key)).toEqual(["first_name", "email"]);
    expect(f.find((x) => x.key === "email")?.required).toBe(true);
  });

  it("trims, requires and checks values; drops unknown keys", () => {
    const fields = normalizeFields([
      { key: "first_name", required: true },
      { key: "email", required: true },
      { key: "phone", required: false },
    ]);
    const ok = validateSubmission(fields, {
      first_name: "  Ann ",
      email: "ann@example.com",
      evil: "x",
    });
    expect(ok.errors).toEqual([]);
    expect(ok.values).toEqual({ first_name: "Ann", email: "ann@example.com" });
    const bad = validateSubmission(fields, { email: "nope" });
    expect(bad.errors).toContain("First name is required");
    expect(bad.errors).toContain("Enter a valid email address");
  });

  it("reads US phone numbers", () => {
    expect(normalizePhone("(317) 555-0100")).toBe("+13175550100");
    expect(normalizePhone("1-317-555-0100")).toBe("+13175550100");
    expect(normalizePhone("12")).toBeNull();
  });

  it("limits repeat submissions", () => {
    const l = new RateLimiter(2, 1000);
    expect(l.allow("a", 0)).toBe(true);
    expect(l.allow("a", 10)).toBe(true);
    expect(l.allow("a", 20)).toBe(false);
    expect(l.allow("b", 20)).toBe(true);
    expect(l.allow("a", 2000)).toBe(true);
  });
});

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("lead forms (integration)", () => {
  const dbName = `hoosier_forms_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;

  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH",
    url: string,
    payload?: unknown,
    who: number | null = boss,
  ) =>
    app.inject({
      method,
      url,
      headers: who === null ? {} : { "x-dev-member-id": String(who) },
      payload: payload as object | undefined,
    });
  async function one(sql: string, params: unknown[] = []): Promise<number> {
    const r = await pool.query<{ id: string }>(sql, params);
    return Number(r.rows[0]?.id);
  }
  const count = async (sql: string, params: unknown[] = []) =>
    Number((await pool.query<{ n: string }>(sql, params)).rows[0]?.n);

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
    boss = await one(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('boss','Boss','Person','b@example.com') RETURNING id",
    );
    tech = await one(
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

  const formBody = (slug: string, extra: object = {}) => ({
    slug,
    name: `Form ${slug}`,
    heading: "Talk to us <b>now</b>",
    fields: [
      { key: "first_name", required: true },
      { key: "last_name", required: false },
      { key: "email", required: true },
      { key: "company_name", required: false },
      { key: "phone", required: false },
      { key: "message", required: false },
    ],
    sourceTag: "Website: contact",
    ...extra,
  });

  it("is closed until public submissions are switched on and the form is active", async () => {
    const made = await call(
      "POST",
      "/api/v1/forms",
      formBody("contact-us", { ownerMemberId: boss }),
    );
    expect(made.statusCode).toBe(201);
    expect(made.json().isActive).toBe(false);
    expect((await call("GET", "/api/v1/public/forms/contact-us", undefined, null)).statusCode).toBe(
      404,
    );
    await call("PATCH", `/api/v1/forms/${made.json().id}`, { isActive: true });
    // Form is on but the master switch is still off.
    expect((await call("GET", "/api/v1/public/forms/contact-us", undefined, null)).statusCode).toBe(
      404,
    );
    expect((await call("GET", "/f/contact-us", undefined, null)).statusCode).toBe(404);
    const sw = await call("PUT", "/api/v1/forms/settings", { acceptSubmissions: true });
    expect(sw.statusCode).toBe(200);
    const pub = await call("GET", "/api/v1/public/forms/contact-us", undefined, null);
    expect(pub.statusCode).toBe(200);
    expect(pub.json().fields.map((f: { key: string }) => f.key)).toContain("email");
  });

  it("keeps the admin side for people with permission", async () => {
    expect((await call("POST", "/api/v1/forms", formBody("tech-form"), tech)).statusCode).toBe(403);
    expect((await call("GET", "/api/v1/forms", undefined, null)).statusCode).toBe(401);
    expect((await call("POST", "/api/v1/forms", formBody("contact-us"))).statusCode).toBe(409);
  });

  it("serves a landing page with the heading escaped", async () => {
    const r = await call("GET", "/f/contact-us", undefined, null);
    expect(r.statusCode).toBe(200);
    expect(r.headers["content-type"]).toContain("text/html");
    expect(r.body).toContain("Talk to us &lt;b&gt;now&lt;/b&gt;");
    expect(r.body).not.toContain("<b>now</b>");
    expect(r.body).toContain('name="email"');
  });

  it("turns a submission into a lead with a note and a follow-up task", async () => {
    const r = await call(
      "POST",
      "/api/v1/public/forms/contact-us/submit",
      {
        first_name: "Pat",
        last_name: "Lee",
        email: "Pat.Lee@Example.com",
        company_name: "Lee Foods",
        phone: "(317) 555-0111",
        message: "Need cameras for a warehouse",
      },
      null,
    );
    expect(r.statusCode).toBe(200);
    expect(r.json().ok).toBe(true);
    const co = await pool.query(
      "SELECT c.name, c.lead_source, c.is_lead, s.name AS status, l.name AS stage FROM crm.company c JOIN crm.company_status s ON s.id = c.status_id LEFT JOIN crm.lifecycle_stage l ON l.id = c.lifecycle_stage_id WHERE c.name = 'Lee Foods'",
    );
    expect(co.rows[0]).toMatchObject({
      lead_source: "Website: contact",
      is_lead: true,
      status: "Prospect",
      stage: "Lead",
    });
    expect(
      await count(
        "SELECT count(*) n FROM crm.contact_channel WHERE value_normalized = 'pat.lee@example.com'",
      ),
    ).toBe(1);
    expect(
      await count(
        "SELECT count(*) n FROM crm.contact_channel WHERE value_normalized = '+13175550111'",
      ),
    ).toBe(1);
    const acts = await pool.query(
      "SELECT kind, subject, assigned_member_id FROM crm.activity ORDER BY id",
    );
    expect(acts.rows.map((a) => a.kind)).toEqual(["note", "task"]);
    expect(Number(acts.rows[1]?.assigned_member_id)).toBe(boss);
  });

  it("recognises a repeat visitor by email and adds only a note", async () => {
    const before = await count("SELECT count(*) n FROM crm.company");
    const r = await call(
      "POST",
      "/api/v1/public/forms/contact-us/submit",
      { first_name: "Patricia", email: "pat.lee@example.com", message: "Second thoughts" },
      null,
    );
    expect(r.statusCode).toBe(200);
    expect(await count("SELECT count(*) n FROM crm.company")).toBe(before);
    expect(
      await count("SELECT count(*) n FROM crm.form_submission WHERE status = 'duplicate'"),
    ).toBe(1);
    expect(await count("SELECT count(*) n FROM crm.activity WHERE kind = 'note'")).toBe(2);
  });

  it("refuses bad input and quietly drops bot submissions", async () => {
    const bad = await call("POST", "/api/v1/public/forms/contact-us/submit", { email: "x" }, null);
    expect(bad.statusCode).toBe(400);
    expect(bad.json().errors.length).toBeGreaterThan(0);
    const before = await count("SELECT count(*) n FROM crm.company");
    const bot = await call(
      "POST",
      "/api/v1/public/forms/contact-us/submit",
      { first_name: "Bot", email: "bot@example.com", website_url: "http://spam" },
      null,
    );
    expect(bot.statusCode).toBe(200);
    expect(await count("SELECT count(*) n FROM crm.company")).toBe(before);
    expect(await count("SELECT count(*) n FROM crm.form_submission WHERE status = 'spam'")).toBe(1);
  });

  it("limits how often one visitor can submit", async () => {
    const made = await call("POST", "/api/v1/forms", formBody("quote-request", { isActive: true }));
    expect(made.statusCode).toBe(201);
    const codes: number[] = [];
    for (let i = 0; i < 7; i++) {
      const r = await call(
        "POST",
        "/api/v1/public/forms/quote-request/submit",
        { first_name: "N", email: `n${i}@example.com` },
        null,
      );
      codes.push(r.statusCode);
    }
    expect(codes.slice(0, 5).every((c) => c === 200)).toBe(true);
    expect(codes.slice(5)).toEqual([429, 429]);
  });

  it("lists forms with their counts and recent submissions", async () => {
    const list = await call("GET", "/api/v1/forms");
    const f = list.json().items.find((x: { slug: string }) => x.slug === "contact-us");
    expect(f.submissions).toBe(2);
    expect(list.json().acceptSubmissions).toBe(true);
    const subs = await call("GET", `/api/v1/forms/${f.id}/submissions`);
    expect(subs.json().items.length).toBe(3);
    expect(
      subs
        .json()
        .items.map((s: { status: string }) => s.status)
        .sort(),
    ).toEqual(["duplicate", "processed", "spam"]);
  });
});
