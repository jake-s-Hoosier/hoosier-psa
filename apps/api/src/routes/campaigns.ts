import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { prepareCampaign, recordCampaign, unknownMergeFields } from "../campaigns/engine.js";
import { HttpError } from "../errors.js";

const params = z.object({ id: idSchema });

const templateInput = z.object({
  name: z.string().trim().min(1).max(200),
  subject: z.string().trim().min(1).max(300),
  body: z.string().trim().min(1).max(50_000),
});

const campaignInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullish(),
  templateId: idSchema,
  segmentId: idSchema,
});

function checkMergeFields(t: { subject: string; body: string }): void {
  const bad = unknownMergeFields(`${t.subject}\n${t.body}`);
  if (bad.length)
    throw new HttpError(
      400,
      "Bad Request",
      `Unknown merge field(s): ${bad.map((b) => `{{${b}}}`).join(", ")}. Use {{first_name}}, {{last_name}} or {{company}}.`,
    );
}

/** Email templates and campaigns (record-only sending). Mounted under /api/v1/crm. */
export const campaignRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "crm.company.read" as const } };
  const manage = { config: { perm: "automation.manage" as const } };

  app.get("/email-templates", read, async () => {
    const { rows } = await app.pool.query<{
      id: string;
      name: string;
      subject: string;
      body: string;
      is_active: boolean;
    }>(
      "SELECT id, name::text AS name, subject, body, is_active FROM crm.email_template ORDER BY name",
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        subject: r.subject,
        body: r.body,
        isActive: r.is_active,
      })),
    };
  });

  app.post("/email-templates", manage, async (req, reply) => {
    const b = templateInput.parse(req.body);
    checkMergeFields(b);
    const newId = await withActor(app.pool, req.memberId, async (c) => {
      const dup = await c.query("SELECT 1 FROM crm.email_template WHERE name = $1", [b.name]);
      if (dup.rowCount)
        throw new HttpError(409, "Conflict", `A template named "${b.name}" already exists`);
      const r = await c.query<{ id: string }>(
        "INSERT INTO crm.email_template (name, subject, body, created_by) VALUES ($1, $2, $3, $4) RETURNING id",
        [b.name, b.subject, b.body, req.memberId],
      );
      return Number(r.rows[0]?.id);
    });
    void reply.status(201);
    return { id: newId };
  });

  app.get("/campaigns", read, async () => {
    const { rows } = await app.pool.query<{
      id: string;
      name: string;
      status: string;
      template: string;
      segment: string;
      sender: string | null;
      queued: string;
      recorded: string;
      skipped: string;
    }>(
      `SELECT c.id, c.name::text AS name, c.status, t.name::text AS template, s.name::text AS segment, c.sender,
              (SELECT count(*) FROM crm.campaign_recipient r WHERE r.campaign_id = c.id AND r.status = 'queued') AS queued,
              (SELECT count(*) FROM crm.campaign_recipient r WHERE r.campaign_id = c.id AND r.status = 'recorded') AS recorded,
              (SELECT count(*) FROM crm.campaign_recipient r WHERE r.campaign_id = c.id AND r.status LIKE 'skipped%') AS skipped
         FROM crm.campaign c
         JOIN crm.email_template t ON t.id = c.template_id
         JOIN crm.segment s ON s.id = c.segment_id
        ORDER BY c.created_at DESC, c.id DESC`,
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        status: r.status,
        template: r.template,
        segment: r.segment,
        sender: r.sender,
        queued: Number(r.queued),
        recorded: Number(r.recorded),
        skipped: Number(r.skipped),
      })),
    };
  });

  app.get("/campaigns/:id", read, async (req) => {
    const { id } = params.parse(req.params);
    const c = await app.pool.query<{
      id: string;
      name: string;
      description: string | null;
      status: string;
      template_id: string;
      segment_id: string;
      sender: string | null;
      prepared_at: Date | null;
      recorded_at: Date | null;
    }>(
      `SELECT id, name::text AS name, description, status, template_id, segment_id, sender, prepared_at, recorded_at
         FROM crm.campaign WHERE id = $1`,
      [id],
    );
    const row = c.rows[0];
    if (!row) throw new HttpError(404, "Not Found", `Campaign ${id} not found`);
    const counts = await app.pool.query<{ status: string; n: string }>(
      "SELECT status, count(*) AS n FROM crm.campaign_recipient WHERE campaign_id = $1 GROUP BY status",
      [id],
    );
    const recips = await app.pool.query<{
      id: string;
      contact_id: string;
      contact: string | null;
      email: string | null;
      status: string;
      rendered_subject: string | null;
    }>(
      `SELECT r.id, r.contact_id, NULLIF(trim(concat(c.first_name, ' ', c.last_name)), '') AS contact,
              r.email, r.status, r.rendered_subject
         FROM crm.campaign_recipient r JOIN crm.contact c ON c.id = r.contact_id
        WHERE r.campaign_id = $1 ORDER BY r.id LIMIT 100`,
      [id],
    );
    return {
      id: Number(row.id),
      name: row.name,
      description: row.description,
      status: row.status,
      templateId: Number(row.template_id),
      segmentId: Number(row.segment_id),
      sender: row.sender,
      preparedAt: row.prepared_at,
      recordedAt: row.recorded_at,
      counts: Object.fromEntries(counts.rows.map((r) => [r.status, Number(r.n)])),
      recipients: recips.rows.map((r) => ({
        id: Number(r.id),
        contactId: Number(r.contact_id),
        contact: r.contact,
        email: r.email,
        status: r.status,
        subject: r.rendered_subject,
      })),
    };
  });

  app.post("/campaigns", manage, async (req, reply) => {
    const b = campaignInput.parse(req.body);
    const newId = await withActor(app.pool, req.memberId, async (c) => {
      const dup = await c.query("SELECT 1 FROM crm.campaign WHERE name = $1", [b.name]);
      if (dup.rowCount)
        throw new HttpError(409, "Conflict", `A campaign named "${b.name}" already exists`);
      const t = await c.query("SELECT 1 FROM crm.email_template WHERE id = $1 AND is_active", [
        b.templateId,
      ]);
      if (!t.rowCount) throw new HttpError(404, "Not Found", `Template ${b.templateId} not found`);
      const s = await c.query<{ entity: string }>(
        "SELECT entity FROM crm.segment WHERE id = $1 AND is_active",
        [b.segmentId],
      );
      if (!s.rows[0]) throw new HttpError(404, "Not Found", `Segment ${b.segmentId} not found`);
      if (s.rows[0].entity !== "contact")
        throw new HttpError(422, "Unprocessable Entity", "A campaign needs a segment of contacts");
      const r = await c.query<{ id: string }>(
        `INSERT INTO crm.campaign (name, description, template_id, segment_id, created_by)
         VALUES ($1, $2, $3, $4, $5) RETURNING id`,
        [b.name, b.description ?? null, b.templateId, b.segmentId, req.memberId],
      );
      return Number(r.rows[0]?.id);
    });
    void reply.status(201);
    return { id: newId };
  });

  app.post("/campaigns/:id/prepare", manage, async (req) => {
    const { id } = params.parse(req.params);
    return withActor(app.pool, req.memberId, (c) => prepareCampaign(c, id));
  });

  app.post("/campaigns/:id/record", manage, async (req) => {
    const { id } = params.parse(req.params);
    return withActor(app.pool, req.memberId, (c) => recordCampaign(c, id));
  });
};
