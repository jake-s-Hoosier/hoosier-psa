import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { HttpError } from "../errors.js";

const params = z.object({ id: idSchema });

const stepInput = z.object({
  kind: z.enum(["task", "call", "email_draft"]),
  delayDays: z.number().int().min(0).max(365).default(0),
  subject: z.string().trim().min(1).max(300),
  body: z.string().max(10_000).nullish(),
});

const sequenceInput = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(2000).nullish(),
  steps: z.array(stepInput).min(1).max(30),
});

const enrollInput = z.object({
  contactId: idSchema,
  assignedMemberId: idSchema.nullish(),
});

/** Contact sequences (tracks). Mounted under /api/v1/crm. Email steps only ever make drafts. */
export const sequenceRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "crm.company.read" as const } };
  const write = { config: { perm: "crm.company.write" as const } };
  const manage = { config: { perm: "automation.manage" as const } };

  app.get("/sequences", read, async () => {
    const { rows } = await app.pool.query<{
      id: string;
      name: string;
      description: string | null;
      is_active: boolean;
      steps: string;
      active: string;
      completed: string;
    }>(
      `SELECT s.id, s.name::text AS name, s.description, s.is_active,
              (SELECT count(*) FROM crm.sequence_step p WHERE p.sequence_id = s.id) AS steps,
              (SELECT count(*) FROM crm.sequence_enrollment e WHERE e.sequence_id = s.id AND e.status = 'active') AS active,
              (SELECT count(*) FROM crm.sequence_enrollment e WHERE e.sequence_id = s.id AND e.status = 'completed') AS completed
         FROM crm.sequence s ORDER BY s.name`,
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        name: r.name,
        description: r.description,
        isActive: r.is_active,
        steps: Number(r.steps),
        active: Number(r.active),
        completed: Number(r.completed),
      })),
    };
  });

  app.get("/sequences/:id", read, async (req) => {
    const { id } = params.parse(req.params);
    const s = await app.pool.query<{
      id: string;
      name: string;
      description: string | null;
      is_active: boolean;
    }>("SELECT id, name::text AS name, description, is_active FROM crm.sequence WHERE id = $1", [
      id,
    ]);
    const row = s.rows[0];
    if (!row) throw new HttpError(404, "Not Found", `Sequence ${id} not found`);
    const steps = await app.pool.query<{
      step_index: number;
      kind: string;
      delay_days: number;
      subject: string;
      body: string | null;
    }>(
      "SELECT step_index, kind, delay_days, subject, body FROM crm.sequence_step WHERE sequence_id = $1 ORDER BY step_index",
      [id],
    );
    const enrollments = await app.pool.query<{
      id: string;
      contact_id: string;
      contact: string | null;
      status: string;
      next_step_index: number;
      next_due_at: Date | null;
      stop_reason: string | null;
    }>(
      `SELECT e.id, e.contact_id, NULLIF(trim(concat(c.first_name, ' ', c.last_name)), '') AS contact,
              e.status, e.next_step_index, e.next_due_at, e.stop_reason
         FROM crm.sequence_enrollment e JOIN crm.contact c ON c.id = e.contact_id
        WHERE e.sequence_id = $1 ORDER BY e.id DESC LIMIT 200`,
      [id],
    );
    return {
      id: Number(row.id),
      name: row.name,
      description: row.description,
      isActive: row.is_active,
      steps: steps.rows.map((p) => ({
        stepIndex: p.step_index,
        kind: p.kind,
        delayDays: p.delay_days,
        subject: p.subject,
        body: p.body,
      })),
      enrollments: enrollments.rows.map((e) => ({
        id: Number(e.id),
        contactId: Number(e.contact_id),
        contact: e.contact,
        status: e.status,
        nextStepIndex: e.next_step_index,
        nextDueAt: e.next_due_at,
        stopReason: e.stop_reason,
      })),
    };
  });

  app.post("/sequences", manage, async (req, reply) => {
    const b = sequenceInput.parse(req.body);
    const newId = await withActor(app.pool, req.memberId, async (c) => {
      const dup = await c.query("SELECT 1 FROM crm.sequence WHERE name = $1", [b.name]);
      if (dup.rowCount)
        throw new HttpError(409, "Conflict", `A sequence named "${b.name}" already exists`);
      const r = await c.query<{ id: string }>(
        "INSERT INTO crm.sequence (name, description, created_by) VALUES ($1, $2, $3) RETURNING id",
        [b.name, b.description ?? null, req.memberId],
      );
      const seqId = Number(r.rows[0]?.id);
      let i = 0;
      for (const s of b.steps) {
        await c.query(
          `INSERT INTO crm.sequence_step (sequence_id, step_index, kind, delay_days, subject, body)
           VALUES ($1, $2, $3, $4, $5, $6)`,
          [seqId, i, s.kind, s.delayDays, s.subject, s.body ?? null],
        );
        i += 1;
      }
      return seqId;
    });
    void reply.status(201);
    return { id: newId };
  });

  app.post("/sequences/:id/enroll", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const b = enrollInput.parse(req.body);
    const enrollmentId = await withActor(app.pool, req.memberId, async (c) => {
      const seq = await c.query<{ delay: number | null }>(
        `SELECT (SELECT delay_days FROM crm.sequence_step WHERE sequence_id = s.id AND step_index = 0) AS delay
           FROM crm.sequence s WHERE s.id = $1 AND s.is_active`,
        [id],
      );
      if (!seq.rowCount) throw new HttpError(404, "Not Found", `Sequence ${id} not found`);
      const contact = await c.query<{ company_id: string }>(
        "SELECT company_id FROM crm.contact WHERE id = $1 AND deleted_at IS NULL",
        [b.contactId],
      );
      const ct = contact.rows[0];
      if (!ct) throw new HttpError(404, "Not Found", `Contact ${b.contactId} not found`);
      const already = await c.query(
        "SELECT 1 FROM crm.sequence_enrollment WHERE sequence_id = $1 AND contact_id = $2 AND status = 'active'",
        [id, b.contactId],
      );
      if (already.rowCount)
        throw new HttpError(409, "Conflict", "This contact is already in the sequence");
      const r = await c.query<{ id: string }>(
        `INSERT INTO crm.sequence_enrollment
           (sequence_id, contact_id, company_id, assigned_member_id, next_step_index, next_due_at, enrolled_by)
         VALUES ($1, $2, $3, $4, 0, now() + make_interval(days => $5), $6) RETURNING id`,
        [
          id,
          b.contactId,
          ct.company_id,
          b.assignedMemberId ?? req.memberId,
          seq.rows[0]?.delay ?? 0,
          req.memberId,
        ],
      );
      return Number(r.rows[0]?.id);
    });
    void reply.status(201);
    return { id: enrollmentId };
  });

  app.post("/enrollments/:id/stop", write, async (req) => {
    const { id } = params.parse(req.params);
    const b = z.object({ reason: z.string().max(300).optional() }).parse(req.body ?? {});
    const changed = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query(
        `UPDATE crm.sequence_enrollment
            SET status = 'stopped', next_due_at = NULL, ended_at = now(), stop_reason = $2
          WHERE id = $1 AND status = 'active'`,
        [id, b.reason ?? "Stopped by hand"],
      );
      return r.rowCount;
    });
    if (!changed) throw new HttpError(404, "Not Found", `No active enrolment ${id}`);
    return { stopped: true };
  });
};
