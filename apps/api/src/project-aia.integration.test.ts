import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { computeApplication } from "./aia/compute.js";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";

const line = (id: number, scheduled: number, prior: number, work: number, stored = 0) => ({
  sovLineId: id,
  description: `Line ${id}`,
  scheduledCents: scheduled * 100,
  priorCents: prior * 100,
  workCents: work * 100,
  storedCents: stored * 100,
});

describe("AIA arithmetic", () => {
  it("holds retainage on the first application", () => {
    const r = computeApplication(
      [line(1, 50000, 0, 20000), line(2, 30000, 0, 5000, 5000)],
      10,
      { releasedCents: 0, heldCents: 0 },
      0,
    );
    expect(r.thisPeriodCents).toBe(3_000_000);
    expect(r.retainageHeldCents).toBe(300_000);
    expect(r.currentDueCents).toBe(2_700_000);
    expect(r.errors).toEqual([]);
  });

  it("charges only the change in retainage on the next application", () => {
    const r = computeApplication(
      [line(1, 50000, 20000, 10000), line(2, 30000, 10000, 0)],
      10,
      { releasedCents: 0, heldCents: 300_000 },
      0,
    );
    expect(r.grossToDateCents).toBe(4_000_000);
    expect(r.retainageHeldCents).toBe(400_000);
    expect(r.currentDueCents).toBe(900_000);
  });

  it("releases held retainage and refuses to release more than is held", () => {
    const lines = [line(1, 50000, 40000, 0)];
    const ok = computeApplication(lines, 10, { releasedCents: 0, heldCents: 400_000 }, 400_000);
    expect(ok.retainageHeldCents).toBe(0);
    expect(ok.currentDueCents).toBe(400_000);
    const bad = computeApplication(lines, 10, { releasedCents: 0, heldCents: 400_000 }, 500_000);
    expect(bad.errors[0]).toContain("cannot be released");
  });

  it("refuses to bill a line past its scheduled value", () => {
    const r = computeApplication(
      [line(1, 20000, 15000, 6000)],
      0,
      { releasedCents: 0, heldCents: 0 },
      0,
    );
    expect(r.errors[0]).toContain("more than its scheduled value");
  });
});

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

suite("AIA billing (integration)", () => {
  const dbName = `hoosier_aia_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let tech: number;
  let projectId: number;
  let hourlyProjectId: number;
  let sov: number[] = [];

  const call = (
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE",
    url: string,
    payload?: unknown,
    who = boss,
  ) =>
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
  const base = () => `/api/v1/projects/${projectId}/aia`;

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
    const statusId = await one("SELECT id FROM crm.company_status WHERE name = 'Active'");
    const companyId = await one(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $2::text, $3) RETURNING id",
      ["AIACO", "AIA Co", statusId],
    );
    projectId = await one(
      "INSERT INTO project.project (company_id, name, billing_method, billing_amount) VALUES ($1, 'Campus access control', 'fixed_fee', 100000) RETURNING id",
      [companyId],
    );
    hourlyProjectId = await one(
      "INSERT INTO project.project (company_id, name) VALUES ($1, 'Hourly work') RETURNING id",
      [companyId],
    );
    await pool.query(
      "UPDATE project.project SET billing_method = 'actual_rates', billing_amount = NULL WHERE id = $1",
      [hourlyProjectId],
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

  it("needs a fixed fee and the project manager's switch before anything else works", async () => {
    const off = await call("POST", `${base()}/sov`, {
      description: "Too early",
      scheduledValue: 100,
    });
    expect(off.statusCode).toBe(409);
    const hourly = await call("PUT", `/api/v1/projects/${hourlyProjectId}/aia/settings`, {
      aiaBilling: true,
    });
    expect(hourly.statusCode).toBe(409);
    const on = await call("PUT", `${base()}/settings`, { aiaBilling: true, retainagePct: 10 });
    expect(on.statusCode).toBe(200);
    expect(on.json().settings).toMatchObject({ aiaBilling: true, retainagePct: 10 });
    const denied = await call("PUT", `${base()}/settings`, { retainagePct: 5 }, tech);
    expect(denied.statusCode).toBe(403);
  });

  it("builds the schedule of values and says whether it matches the contract", async () => {
    for (const [d, v] of [
      ["Equipment", 50000],
      ["Installation labor", 30000],
      ["Programming and training", 20000],
    ] as const) {
      const r = await call("POST", `${base()}/sov`, { description: d, scheduledValue: v });
      expect(r.statusCode).toBe(201);
    }
    const o = (await call("GET", base())).json();
    expect(o.sovTotal).toBe("100000.00");
    expect(o.sovMatchesContract).toBe(true);
    sov = o.current.lines.map((l: { sovLineId: number }) => l.sovLineId);
    expect(sov).toHaveLength(3);
  });

  it("previews an application, refuses over-billing, then bills it as a draft invoice net of retainage", async () => {
    const [a, b] = sov as [number, number, number];
    const over = await call("PUT", `${base()}/draft`, {
      periodTo: "2027-01-31",
      lines: [{ sovLineId: sov[2], workThisPeriod: 25000 }],
    });
    expect(over.statusCode).toBe(200);
    expect(over.json().current.errors[0]).toContain("more than its scheduled value");
    const blocked = await call("POST", `${base()}/draft/bill`, {});
    expect(blocked.statusCode).toBe(422);

    const ok = await call("PUT", `${base()}/draft`, {
      periodTo: "2027-01-31",
      lines: [
        { sovLineId: a, workThisPeriod: 20000 },
        { sovLineId: b, workThisPeriod: 5000, storedThisPeriod: 5000 },
      ],
    });
    expect(ok.json().current).toMatchObject({
      thisPeriod: "30000.00",
      retainageHeld: "3000.00",
      currentDue: "27000.00",
      errors: [],
    });
    const billed = await call("POST", `${base()}/draft/bill`, {});
    expect(billed.statusCode).toBe(201);
    const inv = await pool.query<{ total: string; status: string }>(
      "SELECT total::text, status FROM billing.invoice WHERE id = $1",
      [billed.json().invoiceId],
    );
    expect(inv.rows[0]).toEqual({ total: "27000.00", status: "draft" });
    const lines = await pool.query<{ kind: string; amount: string; project_fee: boolean }>(
      "SELECT kind, amount::text, project_fee FROM billing.invoice_line WHERE invoice_id = $1 ORDER BY line_no",
      [billed.json().invoiceId],
    );
    expect(lines.rows).toEqual([
      { kind: "fee", amount: "20000.00", project_fee: true },
      { kind: "fee", amount: "10000.00", project_fee: true },
      { kind: "adjustment", amount: "-3000.00", project_fee: false },
    ]);
    expect(billed.json().retainageHeld).toBe("3000.00");
    expect(billed.json().applications).toHaveLength(1);
  });

  it("bills the next application from what is already billed, then releases the retainage", async () => {
    const [a, b, c] = sov as [number, number, number];
    const second = await call("PUT", `${base()}/draft`, {
      periodTo: "2027-02-28",
      lines: [
        { sovLineId: a, workThisPeriod: 30000 },
        { sovLineId: b, workThisPeriod: 20000 },
        { sovLineId: c, workThisPeriod: 20000 },
      ],
    });
    expect(second.json().draft.appNo).toBe(2);
    expect(second.json().current.lines[0].previouslyBilled).toBe("20000.00");
    expect(second.json().current).toMatchObject({
      grossToDate: "100000.00",
      retainageHeld: "10000.00",
      currentDue: "63000.00",
    });
    const billed = await call("POST", `${base()}/draft/bill`, {});
    expect(billed.statusCode).toBe(201);

    const release = await call("PUT", `${base()}/draft`, {
      periodTo: "2027-03-31",
      retainageRelease: 10000,
      lines: [],
    });
    expect(release.json().current).toMatchObject({
      retainageHeld: "0.00",
      currentDue: "10000.00",
      errors: [],
    });
    const tooMuch = await call("PUT", `${base()}/draft`, {
      periodTo: "2027-03-31",
      retainageRelease: 12000,
      lines: [],
    });
    expect(tooMuch.json().current.errors[0]).toContain("cannot be released");
    await call("PUT", `${base()}/draft`, {
      periodTo: "2027-03-31",
      retainageRelease: 10000,
      lines: [],
    });
    const done = await call("POST", `${base()}/draft/bill`, {});
    expect(done.statusCode).toBe(201);
    const totals = await pool.query<{ total: string }>(
      "SELECT sum(total)::text AS total FROM billing.invoice WHERE company_id = (SELECT company_id FROM project.project WHERE id = $1)",
      [projectId],
    );
    expect(totals.rows[0]?.total).toBe("100000.00");
    expect(done.json().retainageHeld).toBe("0.00");
  });

  it("will not change a billed line below what was billed, or remove it", async () => {
    const cut = await call("PATCH", `${base()}/sov/${sov[0]}`, { scheduledValue: 10000 });
    expect(cut.statusCode).toBe(422);
    const del = await call("DELETE", `${base()}/sov/${sov[0]}`);
    expect(del.statusCode).toBe(409);
    const rate = await call("PUT", `${base()}/settings`, { retainagePct: 5 });
    expect(rate.statusCode).toBe(409);
  });
  it("prints each billed application as a PDF and nothing else", async () => {
    const ov = (await call("GET", base())).json();
    expect(ov.applications.length).toBeGreaterThanOrEqual(2);
    for (const a of ov.applications) {
      const r = await app.inject({
        method: "GET",
        url: `${base()}/applications/${a.id}/pdf`,
        headers: { "x-dev-member-id": String(boss) },
      });
      expect(r.statusCode).toBe(200);
      expect(r.headers["content-type"]).toBe("application/pdf");
      expect(r.rawPayload.subarray(0, 5).toString()).toBe("%PDF-");
      // summary page and one continuation sheet, no blank pages
      expect((r.rawPayload.toString("latin1").match(/\/Type \/Page\b/g) ?? []).length).toBe(2);
    }
    expect((await call("GET", `${base()}/applications/999999/pdf`)).statusCode).toBe(404);
  });
});
