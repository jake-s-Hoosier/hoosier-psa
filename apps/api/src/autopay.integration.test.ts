import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { syncPermissions } from "./auth/permissions.js";
import {
  type AutopayProvider,
  type ChargeRequest,
  type ChargeResult,
  cancelStaleCharges,
  runDueCharges,
  scheduleCharges,
} from "./autopay/engine.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

/** A provider that does what the test tells it to and remembers every request. */
class FakeProvider implements AutopayProvider {
  readonly id = "test";
  mode: "ok" | "decline" = "ok";
  seen: ChargeRequest[] = [];
  async charge(req: ChargeRequest): Promise<ChargeResult> {
    this.seen.push(req);
    if (this.mode === "decline")
      return { ok: false, failureCode: "card_declined", message: "The card was declined" };
    return { ok: true, providerReference: `fake-${req.idempotencyKey}`, feeAmount: "3.50" };
  }
}

suite("autopay (integration)", () => {
  const dbName = `hoosier_autopay_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let companyId: number;
  let otherCompanyId: number;
  let methodId: number;
  let otherMethodId: number;
  let enrolmentId: number;
  let invoiceNo = 1000;
  const provider = new FakeProvider();

  const call = (method: "GET" | "POST" | "PATCH", url: string, payload?: unknown) =>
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
  async function invoice(
    company: number,
    total: number,
    invoiceDate = "2027-01-05",
    dueDate = "2027-02-04",
  ) {
    const id = await one(
      `INSERT INTO billing.invoice (company_id, status, invoice_date, due_date, subtotal, tax_total, total)
       VALUES ($1,'draft',$2,$3,$4,0,$4) RETURNING id`,
      [company, invoiceDate, dueDate, total],
    );
    await pool.query(
      `INSERT INTO billing.invoice_line (invoice_id, line_no, kind, description, quantity, unit_price, amount, taxable)
       VALUES ($1,1,'fee','Monitoring',1,$2,$2,false)`,
      [id, total],
    );
    invoiceNo += 1;
    await pool.query("UPDATE billing.invoice SET status='posted', invoice_number=$2 WHERE id=$1", [
      id,
      invoiceNo,
    ]);
    return id;
  }
  const charges = async (invoiceId: number) =>
    (
      await pool.query<{ attempt: number; status: string; scheduled_for: string; amount: string }>(
        "SELECT attempt, status, to_char(scheduled_for,'YYYY-MM-DD') AS scheduled_for, amount::text FROM payments.autopay_charge WHERE invoice_id = $1 ORDER BY attempt",
        [invoiceId],
      )
    ).rows;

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
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    const statusId = await one("SELECT id FROM crm.company_status WHERE name = 'Active'");
    companyId = await one(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $2::text, $3) RETURNING id",
      ["PAYCO", "Pay Co", statusId],
    );
    otherCompanyId = await one(
      "INSERT INTO crm.company (identifier, name, status_id) VALUES ($1::text, $2::text, $3) RETURNING id",
      ["OTHERCO", "Other Co", statusId],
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

  it("stores a method as a token and refuses a card with no expiry", async () => {
    const bad = await call("POST", "/api/v1/autopay/methods", {
      companyId,
      provider: "test",
      kind: "card",
      providerToken: "tok_1",
      lastFour: "4242",
    });
    expect(bad.statusCode).toBe(400);
    const full = await call("POST", "/api/v1/autopay/methods", {
      companyId,
      provider: "test",
      kind: "card",
      providerToken: "tok_1",
      brand: "Visa",
      lastFour: "4242",
      expMonth: 12,
      expYear: 2030,
      isDefault: true,
    });
    expect(full.statusCode).toBe(201);
    methodId = full.json().id;
    const number = await call("POST", "/api/v1/autopay/methods", {
      companyId,
      provider: "test",
      kind: "card",
      providerToken: "tok_2",
      lastFour: "4242424242424242",
      expMonth: 1,
      expYear: 2030,
    });
    expect(number.statusCode).toBe(400);
    const other = await call("POST", "/api/v1/autopay/methods", {
      companyId: otherCompanyId,
      provider: "test",
      kind: "ach",
      providerToken: "tok_other",
      lastFour: "6789",
    });
    otherMethodId = other.json().id;
  });

  it("enrols a customer once, with their own method", async () => {
    const base = {
      companyId,
      timing: "on_due_date",
      authorizedByName: "Pat Customer",
      authorizationSource: "paper",
      authorizedAt: "2026-12-01T12:00:00Z",
      maxAmount: 500,
    };
    const wrong = await call("POST", "/api/v1/autopay/enrolments", {
      ...base,
      paymentMethodId: otherMethodId,
    });
    expect(wrong.statusCode).toBe(422);
    const ok = await call("POST", "/api/v1/autopay/enrolments", {
      ...base,
      paymentMethodId: methodId,
    });
    expect(ok.statusCode).toBe(201);
    enrolmentId = ok.json().id;
    const dup = await call("POST", "/api/v1/autopay/enrolments", {
      ...base,
      paymentMethodId: methodId,
    });
    expect(dup.statusCode).toBe(409);
    const needDays = await call("POST", "/api/v1/autopay/enrolments", {
      ...base,
      companyId: otherCompanyId,
      paymentMethodId: otherMethodId,
      timing: "days_before_due",
    });
    expect(needDays.statusCode).toBe(400);
  });

  it("plans charges for new invoices only, holds big ones, and never plans twice", async () => {
    const small = await invoice(companyId, 200);
    const big = await invoice(companyId, 900);
    const before = await invoice(companyId, 100, "2026-11-01", "2026-11-30"); // before the customer authorised
    const first = await scheduleCharges(pool, "2027-01-10");
    expect(first).toEqual({ scheduled: 1, held: 1 });
    expect(await charges(small)).toEqual([
      { attempt: 1, status: "scheduled", scheduled_for: "2027-02-04", amount: "200.00" },
    ]);
    expect((await charges(big))[0]?.status).toBe("held");
    expect(await charges(before)).toEqual([]);
    expect(await scheduleCharges(pool, "2027-01-10")).toEqual({ scheduled: 0, held: 0 });
  });

  it("charges what is due, records the payment with its fee and marks the invoice paid", async () => {
    const id = await invoice(companyId, 150, "2027-01-06", "2027-01-20");
    await scheduleCharges(pool, "2027-01-10");
    const early = await runDueCharges(pool, provider, "2027-01-10");
    expect(early.attempted).toBe(0);
    const run = await runDueCharges(pool, provider, "2027-01-20");
    expect(run).toMatchObject({ attempted: 1, succeeded: 1, failed: 0 });
    expect(provider.seen.at(-1)).toMatchObject({
      amount: "150.00",
      kind: "card",
      providerToken: "tok_1",
    });
    expect(provider.seen.at(-1)?.idempotencyKey).toBe(`autopay-inv${id}-a1`);
    const inv = await pool.query<{ status: string; amount_paid: string }>(
      "SELECT status, amount_paid::text FROM billing.invoice WHERE id = $1",
      [id],
    );
    expect(inv.rows[0]).toEqual({ status: "paid", amount_paid: "150.00" });
    const pay = await pool.query<{ method: string; fee_amount: string; provider: string }>(
      "SELECT method, fee_amount::text, provider FROM payments.payment WHERE company_id = $1 AND provider = 'test'",
      [companyId],
    );
    expect(pay.rows[0]).toEqual({ method: "card", fee_amount: "3.50", provider: "test" });
    expect((await charges(id))[0]?.status).toBe("succeeded");
    const again = await runDueCharges(pool, provider, "2027-01-21");
    expect(again.attempted).toBe(0);
  });

  it("retries a decline after 3 and 7 days, then pauses the enrolment for a person", async () => {
    const id = await invoice(companyId, 80, "2027-02-01", "2027-02-10");
    await scheduleCharges(pool, "2027-02-02");
    // Clear the earlier invoice planned for 4 February so this test sees only its own charge.
    await runDueCharges(pool, provider, "2027-02-09");
    provider.mode = "decline";
    const r1 = await runDueCharges(pool, provider, "2027-02-10");
    expect(r1).toMatchObject({ attempted: 1, failed: 1, paused: 0 });
    expect((await charges(id)).map((c) => [c.attempt, c.status, c.scheduled_for])).toEqual([
      [1, "failed", "2027-02-10"],
      [2, "scheduled", "2027-02-13"],
    ]);
    expect((await runDueCharges(pool, provider, "2027-02-12")).attempted).toBe(0);
    await runDueCharges(pool, provider, "2027-02-13");
    const r3 = await runDueCharges(pool, provider, "2027-02-20");
    expect(r3).toMatchObject({ attempted: 1, failed: 1, paused: 1 });
    const e = await pool.query<{ status: string; paused_reason: string }>(
      "SELECT status, paused_reason FROM payments.autopay_enrolment WHERE id = $1",
      [enrolmentId],
    );
    expect(e.rows[0]?.status).toBe("paused");
    expect(e.rows[0]?.paused_reason).toContain("3 times");
    provider.mode = "ok";
    // A paused enrolment is never charged, and can be resumed by staff.
    const next = await invoice(companyId, 60, "2027-03-01", "2027-03-05");
    expect(await scheduleCharges(pool, "2027-03-02")).toEqual({ scheduled: 0, held: 0 });
    const resume = await call("PATCH", `/api/v1/autopay/enrolments/${enrolmentId}`, {
      status: "active",
    });
    expect(resume.statusCode).toBe(200);
    expect(await scheduleCharges(pool, "2027-03-02")).toEqual({ scheduled: 1, held: 0 });
    expect((await charges(next))[0]?.status).toBe("scheduled");
  });

  it("cancels planned charges for an invoice that is no longer payable", async () => {
    const id = await invoice(companyId, 40, "2027-04-01", "2027-04-20");
    await scheduleCharges(pool, "2027-04-02");
    await pool.query(
      "UPDATE billing.invoice SET status='void', voided_at=now(), void_reason='test' WHERE id=$1",
      [id],
    );
    expect(await cancelStaleCharges(pool)).toBeGreaterThanOrEqual(1);
    expect((await charges(id))[0]?.status).toBe("canceled");
  });

  it("refuses to run charges while no provider is connected", async () => {
    const r = await call("POST", "/api/v1/autopay/run", {});
    expect(r.statusCode).toBe(409);
    const plan = await call("POST", "/api/v1/autopay/plan", {});
    expect(plan.statusCode).toBe(200);
    const list = await call("GET", "/api/v1/autopay/charges");
    expect(list.statusCode).toBe(200);
    expect(list.json().items.length).toBeGreaterThan(0);
  });
});
