import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import {
  type AutopayProvider,
  cancelStaleCharges,
  runDueCharges,
  scheduleCharges,
} from "../autopay/engine.js";
import { HttpError } from "../errors.js";

const params = z.object({ id: idSchema });
const companyQuery = z.object({ companyId: idSchema.optional() });

const methodInput = z.object({
  companyId: idSchema,
  provider: z.enum(["wisepay", "global_payments", "stripe", "test"]),
  kind: z.enum(["card", "ach"]),
  providerToken: z.string().trim().min(1).max(200),
  providerCustomerRef: z.string().trim().max(200).nullish(),
  brand: z.string().trim().max(80).nullish(),
  lastFour: z
    .string()
    .regex(/^[0-9]{4}$/, "Last four digits only")
    .nullish(),
  expMonth: z.number().int().min(1).max(12).nullish(),
  expYear: z.number().int().min(2000).max(2100).nullish(),
  isDefault: z.boolean().optional(),
});

const enrolmentInput = z
  .object({
    companyId: idSchema,
    paymentMethodId: idSchema,
    timing: z.enum(["on_posting", "on_due_date", "days_before_due"]).default("on_due_date"),
    daysBefore: z.number().int().min(1).max(60).nullish(),
    maxAmount: z.number().positive().nullish(),
    authorizedByName: z.string().trim().min(1).max(200),
    authorizedAt: z.string().datetime().optional(),
    authorizationSource: z.enum(["portal", "phone", "paper", "email", "carried_over"]),
    authorizationNote: z.string().trim().max(500).nullish(),
  })
  .refine((v) => (v.timing === "days_before_due") === (v.daysBefore != null), {
    message: "Days before is needed for, and only for, the days-before-due timing",
    path: ["daysBefore"],
  });

const enrolmentPatch = z.object({
  status: z.enum(["active", "paused", "canceled"]).optional(),
  pausedReason: z.string().trim().max(300).nullish(),
  timing: z.enum(["on_posting", "on_due_date", "days_before_due"]).optional(),
  daysBefore: z.number().int().min(1).max(60).nullish(),
  maxAmount: z.number().positive().nullish(),
});

const today = () => new Date().toISOString().slice(0, 10);

/** Autopay set-up and monitoring. No provider is connected yet, so nothing here can move money. Mounted at /api/v1/autopay. */
export const autopayRoutes: FastifyPluginAsync<{ provider?: AutopayProvider }> = async (
  app,
  opts,
) => {
  const read = { config: { perm: "billing.payment.read" as const } };
  const write = { config: { perm: "billing.payment.write" as const } };

  app.get("/methods", read, async (req) => {
    const q = companyQuery.parse(req.query);
    const { rows } = await app.pool.query(
      `SELECT m.id, m.company_id AS "companyId", c.name AS company, m.provider, m.kind, m.brand,
              m.last_four AS "lastFour", m.exp_month AS "expMonth", m.exp_year AS "expYear", m.status,
              m.is_default AS "isDefault"
         FROM payments.payment_method m JOIN crm.company c ON c.id = m.company_id
        WHERE ($1::bigint IS NULL OR m.company_id = $1) ORDER BY c.name, m.id`,
      [q.companyId ?? null],
    );
    return { items: rows.map((r) => ({ ...r, id: Number(r.id), companyId: Number(r.companyId) })) };
  });

  app.post("/methods", write, async (req, reply) => {
    const b = methodInput.parse(req.body);
    if (b.kind === "card" && (b.expMonth == null || b.expYear == null))
      throw new HttpError(400, "Bad Request", "A card needs its expiry month and year");
    const created = await withActor(app.pool, req.memberId as number, async (client) => {
      const co = await client.query("SELECT 1 FROM crm.company WHERE id = $1", [b.companyId]);
      if (!co.rows[0]) throw new HttpError(404, "Not Found", `Company ${b.companyId} not found`);
      if (b.isDefault)
        await client.query(
          "UPDATE payments.payment_method SET is_default = false WHERE company_id = $1 AND is_default",
          [b.companyId],
        );
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO payments.payment_method
           (company_id, provider, kind, provider_customer_ref, provider_token, brand, last_four, exp_month, exp_year, is_default)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          b.companyId,
          b.provider,
          b.kind,
          b.providerCustomerRef ?? null,
          b.providerToken,
          b.brand ?? null,
          b.lastFour ?? null,
          b.expMonth ?? null,
          b.expYear ?? null,
          b.isDefault ?? false,
        ],
      );
      return { id: Number(rows[0]?.id) };
    });
    return reply.status(201).send(created);
  });

  app.patch("/methods/:id", write, async (req) => {
    const { id } = params.parse(req.params);
    const b = z.object({ status: z.enum(["active", "expired", "removed"]) }).parse(req.body);
    await withActor(app.pool, req.memberId as number, async (client) => {
      const r = await client.query(
        "UPDATE payments.payment_method SET status = $1, is_default = CASE WHEN $1 = 'active' THEN is_default ELSE false END WHERE id = $2",
        [b.status, id],
      );
      if (!r.rowCount) throw new HttpError(404, "Not Found", `Payment method ${id} not found`);
    });
    return { id, status: b.status };
  });

  app.get("/enrolments", read, async (req) => {
    const q = companyQuery.parse(req.query);
    const { rows } = await app.pool.query(
      `SELECT e.id, e.company_id AS "companyId", c.name AS company, e.payment_method_id AS "paymentMethodId",
              m.kind, m.brand, m.last_four AS "lastFour", e.timing, e.days_before AS "daysBefore",
              e.max_amount::float AS "maxAmount", e.status, e.paused_reason AS "pausedReason",
              e.authorized_by_name AS "authorizedByName", e.authorized_at AS "authorizedAt",
              e.authorization_source AS "authorizationSource", e.authorization_note AS "authorizationNote"
         FROM payments.autopay_enrolment e
         JOIN crm.company c ON c.id = e.company_id
         JOIN payments.payment_method m ON m.id = e.payment_method_id
        WHERE ($1::bigint IS NULL OR e.company_id = $1) ORDER BY c.name, e.id`,
      [q.companyId ?? null],
    );
    return {
      items: rows.map((r) => ({
        ...r,
        id: Number(r.id),
        companyId: Number(r.companyId),
        paymentMethodId: Number(r.paymentMethodId),
      })),
    };
  });

  app.post("/enrolments", write, async (req, reply) => {
    const b = enrolmentInput.parse(req.body);
    const created = await withActor(app.pool, req.memberId as number, async (client) => {
      const m = await client.query<{ company_id: string; status: string }>(
        "SELECT company_id, status FROM payments.payment_method WHERE id = $1",
        [b.paymentMethodId],
      );
      if (!m.rows[0])
        throw new HttpError(404, "Not Found", `Payment method ${b.paymentMethodId} not found`);
      if (Number(m.rows[0].company_id) !== b.companyId)
        throw new HttpError(
          422,
          "Wrong customer",
          "That payment method belongs to a different customer",
        );
      if (m.rows[0].status !== "active")
        throw new HttpError(422, "Not usable", "That payment method is not active");
      const live = await client.query(
        "SELECT 1 FROM payments.autopay_enrolment WHERE company_id = $1 AND status <> 'canceled'",
        [b.companyId],
      );
      if (live.rows[0])
        throw new HttpError(
          409,
          "Already enrolled",
          "This customer already has a live autopay enrolment",
        );
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO payments.autopay_enrolment
           (company_id, payment_method_id, timing, days_before, max_amount, authorized_by_name, authorized_at,
            authorization_source, authorization_note)
         VALUES ($1,$2,$3,$4,$5,$6,COALESCE($7::timestamptz, now()),$8,$9) RETURNING id`,
        [
          b.companyId,
          b.paymentMethodId,
          b.timing,
          b.daysBefore ?? null,
          b.maxAmount ?? null,
          b.authorizedByName,
          b.authorizedAt ?? null,
          b.authorizationSource,
          b.authorizationNote ?? null,
        ],
      );
      return { id: Number(rows[0]?.id) };
    });
    return reply.status(201).send(created);
  });

  app.patch("/enrolments/:id", write, async (req) => {
    const { id } = params.parse(req.params);
    const b = enrolmentPatch.parse(req.body);
    await withActor(app.pool, req.memberId as number, async (client) => {
      const cur = await client.query<{ timing: string; days_before: number | null }>(
        "SELECT timing, days_before FROM payments.autopay_enrolment WHERE id = $1 FOR UPDATE",
        [id],
      );
      if (!cur.rows[0]) throw new HttpError(404, "Not Found", `Enrolment ${id} not found`);
      const timing = b.timing ?? cur.rows[0].timing;
      const daysBefore =
        b.timing === undefined && b.daysBefore === undefined
          ? cur.rows[0].days_before
          : (b.daysBefore ?? null);
      if ((timing === "days_before_due") !== (daysBefore !== null))
        throw new HttpError(
          400,
          "Bad Request",
          "Days before is needed for, and only for, the days-before-due timing",
        );
      const sets = ["timing = $1", "days_before = $2"];
      const values: unknown[] = [timing, daysBefore];
      if (b.maxAmount !== undefined) {
        values.push(b.maxAmount);
        sets.push(`max_amount = $${values.length}`);
      }
      if (b.status !== undefined) {
        values.push(b.status);
        sets.push(`status = $${values.length}`);
        values.push(b.status === "paused" ? (b.pausedReason ?? "Paused by staff") : null);
        sets.push(`paused_reason = $${values.length}`);
      }
      values.push(id);
      await client.query(
        `UPDATE payments.autopay_enrolment SET ${sets.join(", ")} WHERE id = $${values.length}`,
        values,
      );
    });
    return { id };
  });

  app.get("/charges", read, async (req) => {
    const q = z
      .object({
        companyId: idSchema.optional(),
        status: z.string().optional(),
        limit: z.coerce.number().int().min(1).max(500).default(100),
      })
      .parse(req.query);
    const { rows } = await app.pool.query(
      `SELECT c.id, c.enrolment_id AS "enrolmentId", e.company_id AS "companyId", co.name AS company,
              c.invoice_id AS "invoiceId", i.invoice_number AS "invoiceNumber", c.attempt,
              to_char(c.scheduled_for, 'YYYY-MM-DD') AS "scheduledFor", c.amount::float AS amount, c.status,
              c.failure_code AS "failureCode", c.failure_message AS "failureMessage", c.payment_id AS "paymentId"
         FROM payments.autopay_charge c
         JOIN payments.autopay_enrolment e ON e.id = c.enrolment_id
         JOIN crm.company co ON co.id = e.company_id
         JOIN billing.invoice i ON i.id = c.invoice_id
        WHERE ($1::bigint IS NULL OR e.company_id = $1) AND ($2::text IS NULL OR c.status = $2)
        ORDER BY c.scheduled_for DESC, c.id DESC LIMIT $3`,
      [q.companyId ?? null, q.status ?? null, q.limit],
    );
    return {
      items: rows.map((r) => ({
        ...r,
        id: Number(r.id),
        enrolmentId: Number(r.enrolmentId),
        companyId: Number(r.companyId),
        invoiceId: Number(r.invoiceId),
        invoiceNumber: r.invoiceNumber === null ? null : Number(r.invoiceNumber),
        paymentId: r.paymentId === null ? null : Number(r.paymentId),
      })),
    };
  });

  // Plans charges for invoices that need one. Safe: it only writes schedule rows, it never charges.
  app.post("/plan", write, async () => {
    const canceled = await cancelStaleCharges(app.pool);
    return { ...(await scheduleCharges(app.pool, today())), canceled };
  });

  // Charges what is due. Refused until a payment provider is connected.
  app.post("/run", write, async () => {
    if (!opts.provider)
      throw new HttpError(
        409,
        "No payment provider",
        "No payment provider is connected yet, so no charges can be run. Charges stay scheduled.",
      );
    return runDueCharges(app.pool, opts.provider, today());
  });
};
