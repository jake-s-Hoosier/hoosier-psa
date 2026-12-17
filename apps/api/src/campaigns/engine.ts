/**
 * Email campaigns (migration 0031).
 *
 * prepareCampaign works out who a campaign would reach and renders each person's subject and body.
 * recordCampaign "sends" through a MarketingSender. The only sender today is record-only: it marks each
 * recipient as recorded and puts a "RECORDED (not sent)" email on the contact's timeline. A real sender
 * (Microsoft Graph from a marketing mailbox, or an email service) will implement the same interface later.
 */
import type pg from "pg";
import { HttpError } from "../errors.js";
import { segmentFilterSchema, segmentWhere } from "../routes/crm-engagement.js";

export const MERGE_FIELDS = ["first_name", "last_name", "company"] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

const MERGE_RE = /\{\{\s*([a-z_]+)\s*\}\}/g;

/** Merge fields used in a text that are not in the supported list. */
export function unknownMergeFields(text: string): string[] {
  const bad = new Set<string>();
  for (const m of text.matchAll(MERGE_RE)) {
    const name = m[1] as string;
    if (!(MERGE_FIELDS as readonly string[]).includes(name)) bad.add(name);
  }
  return [...bad];
}

/** Fills {{first_name}}, {{last_name}} and {{company}}; anything else is left alone. */
export function renderTemplate(text: string, values: Record<MergeField, string>): string {
  return text.replace(MERGE_RE, (whole, name: string) =>
    (MERGE_FIELDS as readonly string[]).includes(name) ? values[name as MergeField] : whole,
  );
}

export interface OutgoingMessage {
  campaignId: number;
  recipientId: number;
  to: string;
  subject: string;
  body: string;
}

export interface MarketingSender {
  /** Short name stored on the campaign, such as "record-only". */
  name: string;
  /** True when nothing is delivered; the engine then records instead of marking as sent. */
  recordOnly: boolean;
  send(msg: OutgoingMessage): Promise<void>;
}

export const recordOnlySender: MarketingSender = {
  name: "record-only",
  recordOnly: true,
  async send() {
    /* nothing leaves from here */
  },
};

interface CampaignRow {
  id: string;
  status: "draft" | "prepared" | "recorded";
  subject: string;
  body: string;
  segment_id: string;
  entity: "company" | "contact";
  kind: "dynamic" | "static";
  filter: unknown;
}

interface AudienceRow {
  id: string;
  company_id: string;
  first_name: string;
  last_name: string;
  company: string;
  opt_out: boolean;
  email: string | null;
}

export interface PrepareResult {
  queued: number;
  skippedOptOut: number;
  skippedNoEmail: number;
}

async function loadCampaign(client: pg.PoolClient, id: number): Promise<CampaignRow> {
  const r = await client.query<CampaignRow>(
    `SELECT c.id, c.status, t.subject, t.body, c.segment_id, s.entity, s.kind, s.filter
       FROM crm.campaign c
       JOIN crm.email_template t ON t.id = c.template_id
       JOIN crm.segment s ON s.id = c.segment_id
      WHERE c.id = $1
      FOR UPDATE OF c`,
    [id],
  );
  const row = r.rows[0];
  if (!row) throw new HttpError(404, "Not Found", `Campaign ${id} not found`);
  return row;
}

export async function prepareCampaign(client: pg.PoolClient, id: number): Promise<PrepareResult> {
  const c = await loadCampaign(client, id);
  if (c.status === "recorded")
    throw new HttpError(409, "Conflict", "This campaign has already been recorded");
  if (c.entity !== "contact")
    throw new HttpError(422, "Unprocessable Entity", "A campaign needs a segment of contacts");
  const filter = segmentFilterSchema.array().parse(c.filter);
  const w = segmentWhere("contact", filter, 2);
  const base =
    c.kind === "static"
      ? "AND e.id IN (SELECT entity_id FROM crm.segment_member WHERE segment_id = $1)"
      : "AND $1::bigint IS NOT NULL";
  const audience = await client.query<AudienceRow>(
    `SELECT e.id, e.company_id, e.first_name, coalesce(e.last_name, '') AS last_name,
            co.name AS company, e.is_marketing_opt_out AS opt_out,
            (SELECT ch.value FROM crm.contact_channel ch
              WHERE ch.contact_id = e.id AND ch.kind = 'email'
              ORDER BY ch.is_default DESC, ch.id LIMIT 1) AS email
       FROM crm.contact e
       JOIN crm.company co ON co.id = e.company_id
       LEFT JOIN crm.lifecycle_stage ls ON ls.id = e.lifecycle_stage_id
      WHERE e.deleted_at IS NULL AND NOT e.is_inactive ${base}${w.sql}
      ORDER BY e.id`,
    [c.segment_id, ...w.values],
  );

  await client.query("DELETE FROM crm.campaign_recipient WHERE campaign_id = $1", [id]);
  const result: PrepareResult = { queued: 0, skippedOptOut: 0, skippedNoEmail: 0 };
  for (const p of audience.rows) {
    let status: "queued" | "skipped_opt_out" | "skipped_no_email" = "queued";
    if (p.opt_out) status = "skipped_opt_out";
    else if (!p.email) status = "skipped_no_email";
    let subject: string | null = null;
    let body: string | null = null;
    if (status === "queued") {
      const values = { first_name: p.first_name, last_name: p.last_name, company: p.company };
      subject = renderTemplate(c.subject, values);
      body = renderTemplate(c.body, values);
    }
    await client.query(
      `INSERT INTO crm.campaign_recipient
         (campaign_id, contact_id, company_id, email, status, rendered_subject, rendered_body)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [id, p.id, p.company_id, p.email, status, subject, body],
    );
    if (status === "queued") result.queued += 1;
    else if (status === "skipped_opt_out") result.skippedOptOut += 1;
    else result.skippedNoEmail += 1;
  }
  await client.query(
    "UPDATE crm.campaign SET status = 'prepared', prepared_at = now(), updated_at = now() WHERE id = $1",
    [id],
  );
  return result;
}

export async function recordCampaign(
  client: pg.PoolClient,
  id: number,
  sender: MarketingSender = recordOnlySender,
): Promise<{ recorded: number }> {
  if (!sender.recordOnly)
    throw new HttpError(
      501,
      "Not Implemented",
      "Only the record-only sender exists so far; real sending is not built yet",
    );
  const c = await loadCampaign(client, id);
  if (c.status !== "prepared")
    throw new HttpError(409, "Conflict", "Prepare the campaign before recording it");
  const queued = await client.query<{
    id: string;
    contact_id: string;
    company_id: string;
    email: string;
    rendered_subject: string;
    rendered_body: string;
  }>(
    `SELECT id, contact_id, company_id, email, rendered_subject, rendered_body
       FROM crm.campaign_recipient WHERE campaign_id = $1 AND status = 'queued' ORDER BY id`,
    [id],
  );
  for (const r of queued.rows) {
    await sender.send({
      campaignId: id,
      recipientId: Number(r.id),
      to: r.email,
      subject: r.rendered_subject,
      body: r.rendered_body,
    });
    await client.query(
      "UPDATE crm.campaign_recipient SET status = 'recorded', recorded_at = now() WHERE id = $1",
      [r.id],
    );
    await client.query(
      `INSERT INTO crm.activity (company_id, contact_id, kind, direction, subject, body, origin)
       VALUES ($1, $2, 'email', 'outbound', $3, $4, 'api')`,
      [
        r.company_id,
        r.contact_id,
        `RECORDED (not sent): ${r.rendered_subject}`.slice(0, 300),
        r.rendered_body,
      ],
    );
  }
  await client.query(
    "UPDATE crm.campaign SET status = 'recorded', recorded_at = now(), sender = $2, updated_at = now() WHERE id = $1",
    [id, sender.name],
  );
  return { recorded: queued.rows.length };
}
