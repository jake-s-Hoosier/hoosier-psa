import { withActor } from "@hoosier/db";
import type pg from "pg";

export const FIELD_KEYS = [
  "first_name",
  "last_name",
  "email",
  "phone",
  "company_name",
  "message",
] as const;
export type FieldKey = (typeof FIELD_KEYS)[number];
export interface FormField {
  key: FieldKey;
  required: boolean;
}

export const FIELD_LABELS: Record<FieldKey, string> = {
  first_name: "First name",
  last_name: "Last name",
  email: "Email",
  phone: "Phone",
  company_name: "Company",
  message: "How can we help?",
};

const MAX_LEN: Record<FieldKey, number> = {
  first_name: 100,
  last_name: 100,
  email: 200,
  phone: 40,
  company_name: 200,
  message: 3000,
};

const EMAIL = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]{2,}$/;

/** Checks a stored field list and makes sure email is always there and required (it is how a lead is recognised). */
export function normalizeFields(raw: unknown): FormField[] {
  const out: FormField[] = [];
  if (Array.isArray(raw))
    for (const f of raw) {
      const key = (f as { key?: unknown })?.key;
      if (typeof key !== "string" || !(FIELD_KEYS as readonly string[]).includes(key)) continue;
      if (out.some((o) => o.key === key)) continue;
      out.push({ key: key as FieldKey, required: Boolean((f as { required?: unknown }).required) });
    }
  const email = out.find((f) => f.key === "email");
  if (email) email.required = true;
  else out.push({ key: "email", required: true });
  return out;
}

export type Values = Partial<Record<FieldKey, string>>;

/** Trims and checks what a visitor sent against the form's fields. Unknown keys are dropped. */
export function validateSubmission(
  fields: FormField[],
  input: unknown,
): { values: Values; errors: string[] } {
  const src = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const values: Values = {};
  const errors: string[] = [];
  for (const f of fields) {
    const raw = src[f.key];
    const v = typeof raw === "string" ? raw.trim() : "";
    if (v.length > MAX_LEN[f.key]) {
      errors.push(`${FIELD_LABELS[f.key]} is too long`);
      continue;
    }
    if (v === "") {
      if (f.required) errors.push(`${FIELD_LABELS[f.key]} is required`);
      continue;
    }
    if (f.key === "email" && !EMAIL.test(v)) {
      errors.push("Enter a valid email address");
      continue;
    }
    values[f.key] = v;
  }
  return { values, errors };
}

/** US-style phone to E.164, or null when it cannot be read. */
export function normalizePhone(raw: string): string | null {
  const digits = raw.replace(/\D/g, "");
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  if (raw.trim().startsWith("+") && digits.length >= 8 && digits.length <= 15) return `+${digits}`;
  return null;
}

export interface LeadForm {
  id: number;
  slug: string;
  name: string;
  sourceTag: string;
  lifecycleStageId: number | null;
  ownerMemberId: number | null;
  fields: FormField[];
}

export interface SubmissionResult {
  status: "processed" | "duplicate";
  companyId: number;
  contactId: number;
}

type Client = Pick<pg.PoolClient, "query">;

async function newIdentifier(client: Client): Promise<string> {
  for (let i = 0; i < 10; i++) {
    const id = `LEAD-${Math.random().toString(36).slice(2, 8).toUpperCase()}`;
    const r = await client.query("SELECT 1 FROM crm.company WHERE identifier = $1", [id]);
    if (!r.rows[0]) return id;
  }
  throw new Error("Could not make a company identifier");
}

/** Creates or finds the contact and company for a valid submission and leaves a note (and a task if there is an owner). */
export async function processSubmission(
  pool: pg.Pool,
  form: LeadForm,
  values: Values,
  payload: unknown,
): Promise<SubmissionResult> {
  return withActor(pool, null, async (client) => {
    const email = (values.email as string).toLowerCase();
    const found = await client.query<{ contact_id: string; company_id: string }>(
      `SELECT ch.contact_id, c.company_id
         FROM crm.contact_channel ch JOIN crm.contact c ON c.id = ch.contact_id
        WHERE ch.kind = 'email' AND ch.value_normalized = $1 AND c.deleted_at IS NULL AND NOT c.is_inactive
        ORDER BY c.id LIMIT 1`,
      [email],
    );
    let status: SubmissionResult["status"] = "duplicate";
    let companyId: number;
    let contactId: number;
    const display =
      [values.first_name, values.last_name].filter(Boolean).join(" ") || (values.email as string);
    if (found.rows[0]) {
      companyId = Number(found.rows[0].company_id);
      contactId = Number(found.rows[0].contact_id);
    } else {
      status = "processed";
      const stage = await client.query<{ id: string }>(
        form.lifecycleStageId
          ? "SELECT id FROM crm.lifecycle_stage WHERE id = $1"
          : "SELECT id FROM crm.lifecycle_stage WHERE name = 'Lead'",
        form.lifecycleStageId ? [form.lifecycleStageId] : [],
      );
      const stageId = stage.rows[0] ? Number(stage.rows[0].id) : null;
      const co = await client.query<{ id: string }>(
        `INSERT INTO crm.company (identifier, name, status_id, lead_source, is_lead, lifecycle_stage_id)
         VALUES ($1, $2, (SELECT id FROM crm.company_status WHERE name = 'Prospect'), $3, true, $4) RETURNING id`,
        [await newIdentifier(client), values.company_name ?? display, form.sourceTag, stageId],
      );
      companyId = Number(co.rows[0]?.id);
      const ct = await client.query<{ id: string }>(
        "INSERT INTO crm.contact (company_id, first_name, last_name, lifecycle_stage_id) VALUES ($1,$2,$3,$4) RETURNING id",
        [
          companyId,
          values.first_name ?? (values.email as string).split("@")[0],
          values.last_name ?? null,
          stageId,
        ],
      );
      contactId = Number(ct.rows[0]?.id);
      await client.query(
        "INSERT INTO crm.contact_channel (contact_id, kind, value, value_normalized, is_default) VALUES ($1,'email',$2,$3,true)",
        [contactId, values.email, email],
      );
      const phone = values.phone ? normalizePhone(values.phone) : null;
      if (phone)
        await client.query(
          "INSERT INTO crm.contact_channel (contact_id, kind, value, value_normalized) VALUES ($1,'direct',$2,$3)",
          [contactId, values.phone, phone],
        );
    }
    const lines = FIELD_KEYS.filter((k) => values[k]).map(
      (k) => `${FIELD_LABELS[k]}: ${values[k]}`,
    );
    await client.query(
      `INSERT INTO crm.activity (company_id, contact_id, kind, direction, subject, body, origin)
       VALUES ($1,$2,'note','inbound',$3,$4,'api')`,
      [
        companyId,
        contactId,
        `Form submitted: ${form.name}`,
        [`Source: ${form.sourceTag}`, ...lines].join("\n"),
      ],
    );
    if (form.ownerMemberId)
      await client.query(
        `INSERT INTO crm.activity (company_id, contact_id, kind, subject, body, due_date, assigned_member_id, origin)
         VALUES ($1,$2,'task',$3,$4,current_date + 1,$5,'api')`,
        [
          companyId,
          contactId,
          `Follow up with ${display} (${form.name})`,
          values.message ?? null,
          form.ownerMemberId,
        ],
      );
    await client.query(
      "INSERT INTO crm.form_submission (form_id, status, payload, company_id, contact_id) VALUES ($1,$2,$3,$4,$5)",
      [form.id, status, JSON.stringify(payload), companyId, contactId],
    );
    return { status, companyId, contactId };
  });
}

/** Keeps a record of a submission that was not turned into a lead. */
export async function recordRejected(
  pool: pg.Pool,
  formId: number,
  status: "spam" | "error",
  payload: unknown,
  error?: string,
): Promise<void> {
  await withActor(pool, null, async (client) => {
    await client.query(
      "INSERT INTO crm.form_submission (form_id, status, payload, error) VALUES ($1,$2,$3,$4)",
      [formId, status, JSON.stringify(payload).slice(0, 4000), error ?? null],
    );
  });
}

/** A small per-visitor limit: at most `max` submissions in `windowMs`. In memory, so it resets on restart. */
export class RateLimiter {
  private hits = new Map<string, number[]>();
  constructor(
    private max = 5,
    private windowMs = 10 * 60_000,
  ) {}
  allow(key: string, now = Date.now()): boolean {
    const recent = (this.hits.get(key) ?? []).filter((t) => now - t < this.windowMs);
    if (recent.length >= this.max) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(now);
    this.hits.set(key, recent);
    if (this.hits.size > 5000)
      for (const [k, v] of this.hits)
        if (v.every((t) => now - t >= this.windowMs)) this.hits.delete(k);
    return true;
  }
}
