import { withActor } from "@hoosier/db";
import type pg from "pg";

/** What a payment provider adapter must offer to autopay. Real adapters (WisePay, Global Payments) come later. */
export interface ChargeRequest {
  idempotencyKey: string;
  amount: string;
  kind: "card" | "ach";
  providerToken: string;
  providerCustomerRef: string | null;
  description: string;
}
export type ChargeResult =
  | { ok: true; providerReference: string; feeAmount: string }
  | { ok: false; failureCode: string; message: string };
export interface AutopayProvider {
  readonly id: string;
  charge(req: ChargeRequest): Promise<ChargeResult>;
}

/** Days after a failed attempt to try again. Three attempts in all, then the enrolment pauses for a person. */
export const RETRY_AFTER_DAYS = [3, 7] as const;

type Q = Pick<pg.PoolClient, "query">;

const ymd = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return ymd(d);
};

/**
 * Plans first attempts. An invoice that is posted, has a balance, belongs to a customer with a live enrolment and has no
 * charge yet gets one. A bigger invoice than the enrolment's maximum, or a method that is not usable, is held for a person.
 */
export async function scheduleCharges(
  pool: pg.Pool,
  today: string,
): Promise<{ scheduled: number; held: number }> {
  return withActor(pool, null, async (client) => {
    const { rows } = await client.query<{
      enrolment_id: string;
      invoice_id: string;
      invoice_date: string;
      due_date: string;
      balance: string;
      timing: string;
      days_before: number | null;
      max_amount: string | null;
      method_usable: boolean;
    }>(
      `SELECT e.id AS enrolment_id, i.id AS invoice_id, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date,
              to_char(i.due_date, 'YYYY-MM-DD') AS due_date, (i.total - i.amount_paid)::text AS balance,
              e.timing, e.days_before, e.max_amount::text AS max_amount,
              (m.status = 'active'
               AND (m.exp_year IS NULL OR m.exp_month IS NULL
                    OR make_date(m.exp_year, m.exp_month, 1) + interval '1 month' > $1::date)) AS method_usable
         FROM payments.autopay_enrolment e
         JOIN payments.payment_method m ON m.id = e.payment_method_id
         JOIN billing.invoice i ON i.company_id = e.company_id
        WHERE e.status = 'active'
          AND i.status IN ('posted', 'partially_paid')
          AND i.total - i.amount_paid > 0
          AND i.invoice_date >= e.authorized_at::date
          AND NOT EXISTS (SELECT 1 FROM payments.autopay_charge c WHERE c.invoice_id = i.id)
        ORDER BY i.id`,
      [today],
    );
    let scheduled = 0;
    let held = 0;
    for (const r of rows) {
      const when =
        r.timing === "on_posting"
          ? r.invoice_date
          : r.timing === "days_before_due"
            ? addDays(r.due_date, -(r.days_before ?? 0))
            : r.due_date;
      const overMax = r.max_amount !== null && Number(r.balance) > Number(r.max_amount);
      const hold = overMax || !r.method_usable;
      const reason = overMax
        ? ["over_maximum", "The invoice balance is more than the autopay maximum"]
        : ["method_unusable", "The payment method is expired or removed"];
      await client.query(
        `INSERT INTO payments.autopay_charge
           (enrolment_id, invoice_id, attempt, scheduled_for, amount, status, idempotency_key, failure_code, failure_message)
         VALUES ($1, $2, 1, $3, $4, $5, $6, $7, $8) ON CONFLICT (invoice_id, attempt) DO NOTHING`,
        [
          r.enrolment_id,
          r.invoice_id,
          when < today && !hold ? today : when,
          r.balance,
          hold ? "held" : "scheduled",
          `autopay-inv${r.invoice_id}-a1`,
          hold ? reason[0] : null,
          hold ? reason[1] : null,
        ],
      );
      if (hold) held++;
      else scheduled++;
    }
    return { scheduled, held };
  });
}

interface DueRow {
  id: string;
  enrolment_id: string;
  invoice_id: string;
  attempt: number;
  amount: string;
  company_id: string;
  invoice_number: string | null;
  kind: "card" | "ach";
  provider: string;
  provider_token: string;
  provider_customer_ref: string | null;
  last_four: string | null;
}

/** Marks a due charge as in progress so no other worker takes it. Returns false when it was already taken. */
async function claim(pool: pg.Pool, id: string): Promise<boolean> {
  return withActor(pool, null, async (client) => {
    const r = await client.query(
      "UPDATE payments.autopay_charge SET status = 'processing', attempted_at = now() WHERE id = $1 AND status = 'scheduled'",
      [id],
    );
    return (r.rowCount ?? 0) === 1;
  });
}

async function succeed(
  client: Q,
  c: DueRow,
  ok: { providerReference: string; feeAmount: string },
  today: string,
) {
  const pay = await client.query<{ id: string }>(
    `INSERT INTO payments.payment (company_id, received_on, method, reference, amount, fee_amount, provider, provider_reference, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
    [
      c.company_id,
      today,
      c.kind,
      c.last_four ? `autopay ****${c.last_four}` : "autopay",
      c.amount,
      ok.feeAmount,
      c.provider,
      ok.providerReference,
      `Autopay charge for invoice ${c.invoice_number ?? c.invoice_id}`,
    ],
  );
  const paymentId = pay.rows[0]?.id;
  await client.query(
    "INSERT INTO payments.payment_application (payment_id, invoice_id, amount) VALUES ($1, $2, $3)",
    [paymentId, c.invoice_id, c.amount],
  );
  await client.query("SELECT billing.refresh_invoice_paid($1)", [c.invoice_id]);
  await client.query(
    "UPDATE payments.autopay_charge SET status = 'succeeded', payment_id = $1, failure_code = NULL, failure_message = NULL WHERE id = $2",
    [paymentId, c.id],
  );
}

async function fail(
  client: Q,
  c: DueRow,
  code: string,
  message: string,
  today: string,
): Promise<"retry" | "paused"> {
  await client.query(
    "UPDATE payments.autopay_charge SET status = 'failed', failure_code = $1, failure_message = $2 WHERE id = $3",
    [code, message.slice(0, 500), c.id],
  );
  const wait = RETRY_AFTER_DAYS[c.attempt - 1];
  if (wait !== undefined) {
    await client.query(
      `INSERT INTO payments.autopay_charge (enrolment_id, invoice_id, attempt, scheduled_for, amount, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6) ON CONFLICT (invoice_id, attempt) DO NOTHING`,
      [
        c.enrolment_id,
        c.invoice_id,
        c.attempt + 1,
        addDays(today, wait),
        c.amount,
        `autopay-inv${c.invoice_id}-a${c.attempt + 1}`,
      ],
    );
    return "retry";
  }
  await client.query(
    "UPDATE payments.autopay_enrolment SET status = 'paused', paused_reason = $1 WHERE id = $2",
    [
      `Charge failed ${c.attempt} times (last: ${message.slice(0, 200)}). A person must follow up.`,
      c.enrolment_id,
    ],
  );
  return "paused";
}

export interface RunResult {
  attempted: number;
  succeeded: number;
  failed: number;
  paused: number;
}

/** Charges everything due. Each charge is its own transaction, so one failure never undoes another's payment. */
export async function runDueCharges(
  pool: pg.Pool,
  provider: AutopayProvider,
  today: string,
): Promise<RunResult> {
  const due = await pool.query<DueRow>(
    `SELECT c.id, c.enrolment_id, c.invoice_id, c.attempt, (i.total - i.amount_paid)::text AS amount, e.company_id,
            i.invoice_number::text AS invoice_number, m.kind, m.provider, m.provider_token, m.provider_customer_ref, m.last_four
       FROM payments.autopay_charge c
       JOIN payments.autopay_enrolment e ON e.id = c.enrolment_id AND e.status = 'active'
       JOIN payments.payment_method m ON m.id = e.payment_method_id AND m.status = 'active'
       JOIN billing.invoice i ON i.id = c.invoice_id AND i.status IN ('posted', 'partially_paid')
      WHERE c.status = 'scheduled' AND c.scheduled_for <= $1::date
        AND i.total - i.amount_paid > 0
      ORDER BY c.scheduled_for, c.id`,
    [today],
  );
  const result: RunResult = { attempted: 0, succeeded: 0, failed: 0, paused: 0 };
  for (const c of due.rows) {
    if (!(await claim(pool, c.id))) continue;
    result.attempted++;
    let outcome: Awaited<ReturnType<AutopayProvider["charge"]>>;
    try {
      outcome = await provider.charge({
        idempotencyKey: `autopay-inv${c.invoice_id}-a${c.attempt}`,
        amount: c.amount,
        kind: c.kind,
        providerToken: c.provider_token,
        providerCustomerRef: c.provider_customer_ref,
        description: `Invoice ${c.invoice_number ?? c.invoice_id}`,
      });
    } catch (e) {
      outcome = {
        ok: false,
        failureCode: "provider_error",
        message: e instanceof Error ? e.message : "Provider error",
      };
    }
    await withActor(pool, null, async (client) => {
      if (outcome.ok) {
        await succeed(client, c, outcome, today);
        result.succeeded++;
      } else {
        result.failed++;
        if ((await fail(client, c, outcome.failureCode, outcome.message, today)) === "paused")
          result.paused++;
      }
    });
  }
  return result;
}

/** Charges planned for invoices that are no longer payable (voided, or paid another way) are canceled. */
export async function cancelStaleCharges(pool: pg.Pool): Promise<number> {
  return withActor(pool, null, async (client) => {
    const r = await client.query(
      `UPDATE payments.autopay_charge c SET status = 'canceled'
         FROM billing.invoice i
        WHERE i.id = c.invoice_id AND c.status IN ('scheduled', 'held')
          AND (i.status NOT IN ('posted', 'partially_paid') OR i.total - i.amount_paid <= 0)`,
    );
    return r.rowCount ?? 0;
  });
}
