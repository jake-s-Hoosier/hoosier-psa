import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { HttpError } from "../errors.js";

const params = z.object({ id: idSchema });

const activityInput = z
  .object({
    kind: z.enum(["note", "call", "email", "meeting", "task"]),
    direction: z.enum(["inbound", "outbound"]).nullish(),
    subject: z.string().trim().min(1).max(300),
    body: z.string().max(10_000).nullish(),
    contactId: idSchema.nullish(),
    occurredAt: z.coerce.date().optional(),
    dueDate: z
      .string()
      .regex(/^\d{4}-\d{2}-\d{2}$/)
      .nullish(),
    assignedMemberId: idSchema.nullish(),
  })
  .refine((a) => a.dueDate == null || a.kind === "task", {
    message: "Only a task has a due date",
    path: ["dueDate"],
  });

const lifecycleInput = z.object({
  lifecycleStageId: idSchema.nullable(),
  leadScore: z.number().int().min(0).max(100).optional(),
});

// --- segments ---------------------------------------------------------------------------------------

type FieldType = "text" | "number" | "boolean";
interface FieldDef {
  expr: string;
  type: FieldType;
}

/** The only fields a segment filter can name. Anything else is rejected, so no filter can reach other SQL. */
const SEGMENT_FIELDS: Record<"company" | "contact", Record<string, FieldDef>> = {
  company: {
    lifecycleStage: { expr: "ls.name::text", type: "text" },
    leadSource: { expr: "e.lead_source", type: "text" },
    isLead: { expr: "e.is_lead", type: "boolean" },
    leadScore: { expr: "e.lead_score", type: "number" },
    marketingOptOut: { expr: "e.is_marketing_opt_out", type: "boolean" },
  },
  contact: {
    lifecycleStage: { expr: "ls.name::text", type: "text" },
    leadScore: { expr: "e.lead_score", type: "number" },
    title: { expr: "e.title", type: "text" },
    marketingOptOut: { expr: "e.is_marketing_opt_out", type: "boolean" },
  },
};

export const segmentFilterSchema = z.object({
  field: z.string().min(1).max(50),
  op: z.enum(["eq", "neq", "gte", "lte", "contains", "exists"]),
  value: z.union([z.string(), z.number(), z.boolean()]).optional(),
});
type SegmentFilter = z.infer<typeof segmentFilterSchema>;

const segmentInput = z
  .object({
    name: z.string().trim().min(1).max(200),
    description: z.string().max(2000).nullish(),
    entity: z.enum(["company", "contact"]),
    kind: z.enum(["dynamic", "static"]).default("dynamic"),
    filter: z.array(segmentFilterSchema).max(20).default([]),
  })
  .superRefine((s, ctx) => {
    s.filter.forEach((f, i) => {
      const def = SEGMENT_FIELDS[s.entity][f.field];
      if (!def) {
        ctx.addIssue({
          code: "custom",
          path: ["filter", i, "field"],
          message: `Unknown field ${f.field}`,
        });
        return;
      }
      if (f.op !== "exists" && f.value === undefined)
        ctx.addIssue({
          code: "custom",
          path: ["filter", i, "value"],
          message: "A value is required",
        });
      if ((f.op === "gte" || f.op === "lte") && def.type !== "number")
        ctx.addIssue({
          code: "custom",
          path: ["filter", i, "op"],
          message: "Only numbers can use gte or lte",
        });
      if (f.op === "contains" && def.type !== "text")
        ctx.addIssue({
          code: "custom",
          path: ["filter", i, "op"],
          message: "Only text can use contains",
        });
    });
  });

/** Builds a parameterised WHERE fragment from a filter; the field names come from SEGMENT_FIELDS, values are bound. */
export function segmentWhere(
  entity: "company" | "contact",
  filter: readonly SegmentFilter[],
  startAt = 1,
): { sql: string; values: unknown[] } {
  const parts: string[] = [];
  const values: unknown[] = [];
  for (const f of filter) {
    const def = SEGMENT_FIELDS[entity][f.field];
    if (!def) throw new HttpError(422, "Unprocessable Entity", `Unknown field ${f.field}`);
    const bind = (v: unknown) => {
      values.push(v);
      return `$${startAt + values.length - 1}`;
    };
    switch (f.op) {
      case "exists":
        parts.push(
          def.type === "text"
            ? `(${def.expr} IS NOT NULL AND ${def.expr} <> '')`
            : `${def.expr} IS NOT NULL`,
        );
        break;
      case "contains":
        parts.push(
          `${def.expr} ILIKE '%' || ${bind(String(f.value).replace(/[\\%_]/g, "\\$&"))} || '%'`,
        );
        break;
      case "gte":
        parts.push(`${def.expr} >= ${bind(Number(f.value))}`);
        break;
      case "lte":
        parts.push(`${def.expr} <= ${bind(Number(f.value))}`);
        break;
      case "eq":
      case "neq": {
        const op = f.op === "eq" ? "=" : "IS DISTINCT FROM";
        if (def.type === "text")
          parts.push(`lower(${def.expr}) ${op} lower(${bind(String(f.value))})`);
        else if (def.type === "number") parts.push(`${def.expr} ${op} ${bind(Number(f.value))}`);
        else parts.push(`${def.expr} ${op} ${bind(f.value === true || f.value === "true")}`);
        break;
      }
    }
  }
  return { sql: parts.length ? ` AND ${parts.join(" AND ")}` : "", values };
}

const FROM_ENTITY = {
  company: `FROM crm.company e LEFT JOIN crm.lifecycle_stage ls ON ls.id = e.lifecycle_stage_id
            WHERE e.deleted_at IS NULL`,
  contact: `FROM crm.contact e LEFT JOIN crm.lifecycle_stage ls ON ls.id = e.lifecycle_stage_id
            WHERE e.deleted_at IS NULL`,
} as const;
const LABEL = {
  company: "e.name",
  contact: "NULLIF(trim(concat(e.first_name, ' ', e.last_name)), '')",
} as const;

/** CRM engagement: lifecycle, activity timeline and segments. Mounted under /api/v1/crm. */
export const crmEngagementRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "crm.company.read" as const } };
  const write = { config: { perm: "crm.company.write" as const } };

  async function requireCompany(id: number): Promise<void> {
    const { rowCount } = await app.pool.query(
      "SELECT 1 FROM crm.company WHERE id = $1 AND deleted_at IS NULL",
      [id],
    );
    if (!rowCount) throw new HttpError(404, "Not Found", `Company ${id} not found`);
  }

  app.get("/lifecycle-stages", read, async () => {
    const { rows } = await app.pool.query<{
      id: string;
      name: string;
      sort_order: number;
      is_customer: boolean;
    }>(
      "SELECT id, name::text AS name, sort_order, is_customer FROM crm.lifecycle_stage WHERE is_active ORDER BY sort_order",
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        sortOrder: r.sort_order,
        isCustomer: r.is_customer,
      })),
    };
  });

  app.get("/companies/:id/lifecycle", read, async (req) => {
    const { id } = params.parse(req.params);
    await requireCompany(id);
    const { rows } = await app.pool.query<{
      lifecycle_stage_id: string | null;
      stage: string | null;
      lead_score: number;
    }>(
      `SELECT c.lifecycle_stage_id, ls.name::text AS stage, c.lead_score
         FROM crm.company c LEFT JOIN crm.lifecycle_stage ls ON ls.id = c.lifecycle_stage_id WHERE c.id = $1`,
      [id],
    );
    const r = rows[0];
    return {
      lifecycleStageId: r?.lifecycle_stage_id == null ? null : Number(r.lifecycle_stage_id),
      lifecycleStage: r?.stage ?? null,
      leadScore: r?.lead_score ?? 0,
    };
  });

  app.put("/companies/:id/lifecycle", write, async (req) => {
    const { id } = params.parse(req.params);
    const body = lifecycleInput.parse(req.body);
    await requireCompany(id);
    await withActor(app.pool, req.memberId, async (c) => {
      if (body.lifecycleStageId !== null) {
        const s = await c.query("SELECT 1 FROM crm.lifecycle_stage WHERE id = $1 AND is_active", [
          body.lifecycleStageId,
        ]);
        if (!s.rowCount)
          throw new HttpError(422, "Unprocessable Entity", "Unknown lifecycle stage");
      }
      await c.query(
        "UPDATE crm.company SET lifecycle_stage_id = $2, lead_score = COALESCE($3, lead_score) WHERE id = $1",
        [id, body.lifecycleStageId, body.leadScore ?? null],
      );
    });
    const { rows } = await app.pool.query<{
      lifecycle_stage_id: string | null;
      stage: string | null;
      lead_score: number;
    }>(
      `SELECT c.lifecycle_stage_id, ls.name::text AS stage, c.lead_score
         FROM crm.company c LEFT JOIN crm.lifecycle_stage ls ON ls.id = c.lifecycle_stage_id WHERE c.id = $1`,
      [id],
    );
    const r = rows[0];
    return {
      lifecycleStageId: r?.lifecycle_stage_id == null ? null : Number(r.lifecycle_stage_id),
      lifecycleStage: r?.stage ?? null,
      leadScore: r?.lead_score ?? 0,
    };
  });

  /** One timeline for the company: CRM activities and opportunity activities, newest first. */
  app.get("/companies/:id/timeline", read, async (req) => {
    const { id } = params.parse(req.params);
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(200).default(50) })
      .parse(req.query);
    await requireCompany(id);
    const { rows } = await app.pool.query<{
      record_source: string;
      id: string;
      contact_id: string | null;
      opportunity_id: string | null;
      kind: string;
      direction: string | null;
      subject: string;
      body: string | null;
      occurred_at: Date;
      due_date: string | null;
      completed_at: Date | null;
      assigned: string | null;
      origin: string;
    }>(
      `SELECT t.record_source, t.id, t.contact_id, t.opportunity_id, t.kind, t.direction, t.subject, t.body,
              t.occurred_at, to_char(t.due_date, 'YYYY-MM-DD') AS due_date, t.completed_at,
              NULLIF(trim(concat(m.first_name, ' ', m.last_name)), '') AS assigned, t.origin
         FROM crm.timeline t
         LEFT JOIN iam.member m ON m.id = t.assigned_member_id
        WHERE t.company_id = $1
        ORDER BY t.occurred_at DESC, t.id DESC
        LIMIT $2`,
      [id, q.limit],
    );
    const base = rows.map((r) => ({
      recordSource: r.record_source,
      id: Number(r.id),
      contactId: r.contact_id === null ? null : Number(r.contact_id),
      opportunityId: r.opportunity_id === null ? null : Number(r.opportunity_id),
      kind: r.kind,
      direction: r.direction,
      subject: r.subject,
      body: r.body,
      occurredAt: r.occurred_at,
      dueDate: r.due_date,
      completedAt: r.completed_at,
      assigned: r.assigned,
      origin: r.origin,
    }));

    // Tickets, invoices and payments sit on the same timeline for people who may see them.
    const extras: typeof base = [];
    const perms = req.permissions;
    const mk = (
      recordSource: string,
      id: string,
      subject: string,
      body: string | null,
      occurredAt: Date | string,
    ) => ({
      recordSource,
      id: Number(id),
      contactId: null,
      opportunityId: null,
      kind: recordSource,
      direction: null,
      subject,
      body,
      occurredAt: occurredAt as unknown as Date,
      dueDate: null,
      completedAt: null,
      assigned: null,
      origin: "system" as string,
    });
    if (perms?.has("service.ticket.read")) {
      const r = await app.pool.query<{
        id: string;
        summary: string;
        status: string;
        created_at: Date;
      }>(
        `SELECT t.id, t.summary, s.name AS status, t.entered_at AS created_at
           FROM service.ticket t JOIN service.board_status s ON s.id = t.status_id
          WHERE t.company_id = $1 ORDER BY t.entered_at DESC LIMIT $2`,
        [id, q.limit],
      );
      for (const x of r.rows)
        extras.push(
          mk("ticket", x.id, `Ticket #${x.id}: ${x.summary}`, `Status: ${x.status}`, x.created_at),
        );
    }
    if (perms?.has("billing.invoice.read")) {
      const r = await app.pool.query<{
        id: string;
        invoice_number: string | null;
        status: string;
        total: string;
        posted_at: Date;
      }>(
        `SELECT id, invoice_number, status, total, COALESCE(posted_at, created_at) AS posted_at
           FROM billing.invoice WHERE company_id = $1 AND status <> 'draft'
          ORDER BY COALESCE(posted_at, created_at) DESC LIMIT $2`,
        [id, q.limit],
      );
      for (const x of r.rows)
        extras.push(
          mk(
            "invoice",
            x.id,
            `Invoice ${x.invoice_number ?? x.id}: $${x.total}`,
            `Status: ${x.status}`,
            x.posted_at,
          ),
        );
    }
    if (perms?.has("billing.payment.read")) {
      const r = await app.pool.query<{
        id: string;
        amount: string;
        reference: string | null;
        received_on: string;
      }>(
        `SELECT id, amount, reference, to_char(received_on, 'YYYY-MM-DD') AS received_on
           FROM payments.payment WHERE company_id = $1 AND status = 'posted'
          ORDER BY received_on DESC, id DESC LIMIT $2`,
        [id, q.limit],
      );
      for (const x of r.rows)
        extras.push(
          mk(
            "payment",
            x.id,
            `Payment received: $${x.amount}`,
            x.reference ? `Reference: ${x.reference}` : null,
            x.received_on,
          ),
        );
    }
    const when = (d: Date | string) => new Date(d).getTime();
    return {
      items: [...base, ...extras]
        .sort((a, b) => when(b.occurredAt) - when(a.occurredAt))
        .slice(0, q.limit),
    };
  });

  app.post("/companies/:id/activities", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const a = activityInput.parse(req.body);
    await requireCompany(id);
    const newId = await withActor(app.pool, req.memberId, async (c) => {
      if (a.contactId != null) {
        const ok = await c.query(
          "SELECT 1 FROM crm.contact WHERE id = $1 AND company_id = $2 AND deleted_at IS NULL",
          [a.contactId, id],
        );
        if (!ok.rowCount)
          throw new HttpError(
            422,
            "Unprocessable Entity",
            "That contact does not belong to this company",
          );
      }
      const r = await c.query<{ id: string }>(
        `INSERT INTO crm.activity
           (company_id, contact_id, kind, direction, subject, body, occurred_at, due_date,
            assigned_member_id, created_by_member_id, origin)
         VALUES ($1, $2, $3, $4, $5, $6, COALESCE($7, now()), $8, $9, $10, 'manual') RETURNING id`,
        [
          id,
          a.contactId ?? null,
          a.kind,
          a.direction ?? null,
          a.subject,
          a.body ?? null,
          a.occurredAt ?? null,
          a.dueDate ?? null,
          a.assignedMemberId ?? null,
          req.memberId,
        ],
      );
      return Number(r.rows[0]?.id);
    });
    void reply.status(201);
    return { id: newId };
  });

  app.post("/activities/:id/complete", write, async (req) => {
    const { id } = params.parse(req.params);
    const n = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query(
        "UPDATE crm.activity SET completed_at = COALESCE(completed_at, now()) WHERE id = $1 AND kind = 'task'",
        [id],
      );
      return r.rowCount;
    });
    if (!n) throw new HttpError(404, "Not Found", `Task ${id} not found`);
    return { id, completed: true };
  });

  app.get("/segments", read, async () => {
    const { rows } = await app.pool.query<{
      id: string;
      name: string;
      description: string | null;
      entity: string;
      kind: string;
      filter: unknown;
      members: string;
    }>(
      `SELECT s.id, s.name::text AS name, s.description, s.entity, s.kind, s.filter,
              (SELECT count(*) FROM crm.segment_member m WHERE m.segment_id = s.id) AS members
         FROM crm.segment s WHERE s.is_active ORDER BY s.name`,
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        description: r.description,
        entity: r.entity,
        kind: r.kind,
        filter: r.filter,
        savedMembers: Number(r.members),
      })),
    };
  });

  app.post("/segments", write, async (req, reply) => {
    const s = segmentInput.parse(req.body);
    const newId = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO crm.segment (name, description, entity, kind, filter, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [s.name, s.description ?? null, s.entity, s.kind, JSON.stringify(s.filter), req.memberId],
      );
      return Number(r.rows[0]?.id);
    });
    void reply.status(201);
    return { id: newId };
  });

  /** Who is in the segment right now (dynamic: the filter is evaluated; static: the saved list). */
  app.get("/segments/:id/members", read, async (req) => {
    const { id } = params.parse(req.params);
    const q = z
      .object({ limit: z.coerce.number().int().min(1).max(500).default(100) })
      .parse(req.query);
    const seg = await app.pool.query<{
      entity: "company" | "contact";
      kind: string;
      filter: unknown;
    }>("SELECT entity, kind, filter FROM crm.segment WHERE id = $1 AND is_active", [id]);
    const s = seg.rows[0];
    if (!s) throw new HttpError(404, "Not Found", `Segment ${id} not found`);
    const filter = z.array(segmentFilterSchema).parse(s.filter);
    const w = segmentWhere(s.entity, filter, 2);
    const base =
      s.kind === "static"
        ? "AND e.id IN (SELECT entity_id FROM crm.segment_member WHERE segment_id = $1)"
        : "AND $1::bigint IS NOT NULL";
    const from = `${FROM_ENTITY[s.entity]} ${base}${w.sql}`;
    const total = await app.pool.query<{ n: string }>(`SELECT count(*) AS n ${from}`, [
      id,
      ...w.values,
    ]);
    const { rows } = await app.pool.query<{ id: string; label: string | null }>(
      `SELECT e.id, ${LABEL[s.entity]} AS label ${from} ORDER BY e.id LIMIT $${w.values.length + 2}`,
      [id, ...w.values, q.limit],
    );
    return {
      entity: s.entity,
      total: Number(total.rows[0]?.n ?? 0),
      items: rows.map((r) => ({ id: Number(r.id), label: r.label })),
    };
  });
};
