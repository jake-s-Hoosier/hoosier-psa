import { withActor } from "@hoosier/db";
import {
  AUTOMATION_EVENT_FIELDS,
  AUTOMATION_EVENT_TYPES,
  EXTERNAL_ACTIONS,
  actionSchema,
  automationEventTypes,
  conditionOps,
  conditionSchema,
  describeStep,
  evaluateConditions,
  idSchema,
  planSteps,
  workflowInputSchema,
  workflowUpdateSchema,
} from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { processEvents, runDueSteps } from "../automation/engine.js";
import { runDueEnrollments } from "../automation/sequences.js";
import { HttpError } from "../errors.js";

interface WorkflowRow {
  id: string;
  name: string;
  description: string | null;
  trigger_event: string;
  conditions: unknown;
  actions: unknown;
  is_enabled: boolean;
  mode: "dry_run" | "live";
  max_runs_per_day: number | null;
  created_at: Date;
  updated_at: Date;
  runs?: string;
}

const toWorkflow = (r: WorkflowRow) => ({
  id: Number(r.id),
  name: r.name,
  description: r.description,
  triggerEvent: r.trigger_event,
  conditions: r.conditions,
  actions: r.actions,
  isEnabled: r.is_enabled,
  mode: r.mode,
  maxRunsPerDay: r.max_runs_per_day,
  runCount: r.runs === undefined ? undefined : Number(r.runs),
  createdAt: r.created_at,
  updatedAt: r.updated_at,
});

const SELECT_WORKFLOW = `
  SELECT w.id, w.name::text AS name, w.description, w.trigger_event, w.conditions, w.actions,
         w.is_enabled, w.mode, w.max_runs_per_day, w.created_at, w.updated_at,
         (SELECT count(*) FROM automation.run r WHERE r.workflow_id = w.id) AS runs
    FROM automation.workflow w`;

const params = z.object({ id: idSchema });

const listQuery = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  workflowId: idSchema.optional(),
  status: z.enum(["pending", "completed", "failed", "cancelled"]).optional(),
});

const eventInput = z.object({
  eventType: z.enum(automationEventTypes),
  entityType: z.string().trim().min(1).max(50),
  entityId: idSchema,
  companyId: idSchema.optional(),
  payload: z.record(z.unknown()).default({}),
});

const testInput = z.object({
  payload: z.record(z.unknown()),
  eventAt: z.coerce.date().optional(),
});

/** Automation: settings, workflows, runs and the manual engine tick. Mounted under /api/v1/automation. */
export const automationRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "automation.read" as const } };
  const manage = { config: { perm: "automation.manage" as const } };

  /** What the workflow editor offers: events and their fields, condition operators, action types. */
  app.get("/catalog", read, async () => ({
    events: automationEventTypes.map((type) => ({
      type,
      description: AUTOMATION_EVENT_TYPES[type],
      fields: AUTOMATION_EVENT_FIELDS[type],
    })),
    conditionOps,
    actions: actionSchema.options.map((o) => ({
      type: o.shape.type.value,
      external: EXTERNAL_ACTIONS.has(o.shape.type.value),
    })),
  }));

  app.get("/status", read, async () => {
    const { rows } = await app.pool.query<{
      capture_events: boolean;
      paused: boolean;
      pending_events: string;
      workflows: string;
      enabled_workflows: string;
      pending_steps: string;
    }>(
      `SELECT (SELECT capture_events FROM automation.setting WHERE id = 1) AS capture_events,
              (SELECT paused FROM automation.setting WHERE id = 1) AS paused,
              (SELECT count(*) FROM automation.event WHERE processed_at IS NULL) AS pending_events,
              (SELECT count(*) FROM automation.workflow) AS workflows,
              (SELECT count(*) FROM automation.workflow WHERE is_enabled) AS enabled_workflows,
              (SELECT count(*) FROM automation.run_step WHERE status = 'pending') AS pending_steps`,
    );
    const r = rows[0];
    return {
      captureEvents: r?.capture_events ?? false,
      paused: r?.paused ?? false,
      pendingEvents: Number(r?.pending_events ?? 0),
      workflows: Number(r?.workflows ?? 0),
      enabledWorkflows: Number(r?.enabled_workflows ?? 0),
      pendingSteps: Number(r?.pending_steps ?? 0),
    };
  });

  /**
   * Switches event capture on or off (while off, the database records no events at all) and the admin
   * "pause all" (while on, the engine plans and runs nothing; everything waits).
   */
  app.put("/settings", manage, async (req) => {
    const body = z
      .object({ captureEvents: z.boolean().optional(), paused: z.boolean().optional() })
      .refine((b) => b.captureEvents !== undefined || b.paused !== undefined, {
        message: "Give captureEvents, paused or both",
      })
      .parse(req.body);
    const r = await withActor(app.pool, req.memberId, (c) =>
      c.query<{ capture_events: boolean; paused: boolean }>(
        `UPDATE automation.setting
            SET capture_events = COALESCE($1, capture_events), paused = COALESCE($2, paused)
          WHERE id = 1 RETURNING capture_events, paused`,
        [body.captureEvents ?? null, body.paused ?? null],
      ),
    );
    return { captureEvents: r.rows[0]?.capture_events, paused: r.rows[0]?.paused };
  });

  app.get("/workflows", read, async () => {
    const { rows } = await app.pool.query<WorkflowRow>(`${SELECT_WORKFLOW} ORDER BY w.name`);
    return { items: rows.map(toWorkflow) };
  });

  app.get("/workflows/:id", read, async (req) => {
    const { id } = params.parse(req.params);
    const { rows } = await app.pool.query<WorkflowRow>(`${SELECT_WORKFLOW} WHERE w.id = $1`, [id]);
    const row = rows[0];
    if (!row) throw new HttpError(404, "Not Found", `Workflow ${id} not found`);
    return toWorkflow(row);
  });

  app.post("/workflows", manage, async (req, reply) => {
    const w = workflowInputSchema.parse(req.body);
    const id = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO automation.workflow
           (name, description, trigger_event, conditions, actions, is_enabled, mode, max_runs_per_day, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          w.name,
          w.description ?? null,
          w.triggerEvent,
          JSON.stringify(w.conditions),
          JSON.stringify(w.actions),
          w.isEnabled,
          w.mode,
          w.maxRunsPerDay ?? null,
          req.memberId,
        ],
      );
      return Number(r.rows[0]?.id);
    });
    const { rows } = await app.pool.query<WorkflowRow>(`${SELECT_WORKFLOW} WHERE w.id = $1`, [id]);
    void reply.status(201);
    return toWorkflow(rows[0] as WorkflowRow);
  });

  app.patch("/workflows/:id", manage, async (req) => {
    const { id } = params.parse(req.params);
    const patch = workflowUpdateSchema.parse(req.body);
    const sets: string[] = [];
    const values: unknown[] = [id];
    const add = (col: string, v: unknown) => {
      values.push(v);
      sets.push(`${col} = $${values.length}`);
    };
    if (patch.name !== undefined) add("name", patch.name);
    if (patch.description !== undefined) add("description", patch.description);
    if (patch.triggerEvent !== undefined) add("trigger_event", patch.triggerEvent);
    if (patch.conditions !== undefined) add("conditions", JSON.stringify(patch.conditions));
    if (patch.actions !== undefined) add("actions", JSON.stringify(patch.actions));
    if (patch.isEnabled !== undefined) add("is_enabled", patch.isEnabled);
    if (patch.mode !== undefined) add("mode", patch.mode);
    if (patch.maxRunsPerDay !== undefined) add("max_runs_per_day", patch.maxRunsPerDay);
    if (sets.length === 0) throw new HttpError(400, "Bad Request", "Nothing to change");
    const found = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query(
        `UPDATE automation.workflow SET ${sets.join(", ")} WHERE id = $1`,
        values,
      );
      return r.rowCount;
    });
    if (!found) throw new HttpError(404, "Not Found", `Workflow ${id} not found`);
    const { rows } = await app.pool.query<WorkflowRow>(`${SELECT_WORKFLOW} WHERE w.id = $1`, [id]);
    return toWorkflow(rows[0] as WorkflowRow);
  });

  /**
   * Shows what a workflow would do with a sample event. Pure: writes nothing, runs nothing, and works
   * whether or not the workflow is enabled.
   */
  app.post("/workflows/:id/test", read, async (req) => {
    const { id } = params.parse(req.params);
    const body = testInput.parse(req.body);
    const { rows } = await app.pool.query<WorkflowRow>(`${SELECT_WORKFLOW} WHERE w.id = $1`, [id]);
    const row = rows[0];
    if (!row) throw new HttpError(404, "Not Found", `Workflow ${id} not found`);
    const conditions = z.array(conditionSchema).parse(row.conditions);
    const actions = z.array(actionSchema).parse(row.actions);
    const evaluation = evaluateConditions(conditions, body.payload);
    const eventAt = body.eventAt ?? new Date();
    const steps = evaluation.matched
      ? planSteps(actions, body.payload, eventAt).map((s) => ({
          stepIndex: s.stepIndex,
          actionType: s.actionType,
          dueAt: s.dueAt,
          description: describeStep(s),
          external: EXTERNAL_ACTIONS.has(s.actionType),
        }))
      : [];
    return { matched: evaluation.matched, conditions: evaluation.results, steps };
  });

  /** Records an event by hand (for testing a workflow end to end). Obeys the capture switch only for triggers, not here. */
  app.post("/events", manage, async (req, reply) => {
    const e = eventInput.parse(req.body);
    const id = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO automation.event (event_type, entity_type, entity_id, company_id, payload, actor_member_id)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          e.eventType,
          e.entityType,
          e.entityId,
          e.companyId ?? null,
          JSON.stringify(e.payload),
          req.memberId,
        ],
      );
      return Number(r.rows[0]?.id);
    });
    void reply.status(201);
    return { id };
  });

  /** Runs the engine once: plan runs for new events, then execute steps that are due. */
  app.post("/tick", manage, async () => {
    const planned = await processEvents(app.pool);
    const executed = await runDueSteps(app.pool);
    const sequences = await runDueEnrollments(app.pool);
    return { planned, executed, sequences };
  });

  app.get("/runs", read, async (req) => {
    const q = listQuery.parse(req.query);
    const where: string[] = [];
    const values: unknown[] = [];
    if (q.workflowId !== undefined) {
      values.push(q.workflowId);
      where.push(`r.workflow_id = $${values.length}`);
    }
    if (q.status !== undefined) {
      values.push(q.status);
      where.push(`r.status = $${values.length}`);
    }
    const w = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const total = await app.pool.query<{ n: string }>(
      `SELECT count(*) AS n FROM automation.run r ${w}`,
      values,
    );
    values.push(q.limit, q.offset);
    const { rows } = await app.pool.query<{
      id: string;
      workflow_id: string;
      workflow: string;
      event_id: string;
      event_type: string;
      company_id: string | null;
      mode: string;
      status: string;
      created_at: Date;
      completed_at: Date | null;
      steps: string;
      pending: string;
    }>(
      `SELECT r.id, r.workflow_id, w.name::text AS workflow, r.event_id, e.event_type, e.company_id, r.mode,
              r.status, r.created_at, r.completed_at,
              (SELECT count(*) FROM automation.run_step s WHERE s.run_id = r.id) AS steps,
              (SELECT count(*) FROM automation.run_step s WHERE s.run_id = r.id AND s.status = 'pending') AS pending
         FROM automation.run r
         JOIN automation.workflow w ON w.id = r.workflow_id
         JOIN automation.event e ON e.id = r.event_id
         ${w}
        ORDER BY r.id DESC
        LIMIT $${values.length - 1} OFFSET $${values.length}`,
      values,
    );
    return {
      items: rows.map((r) => ({
        id: Number(r.id),
        workflowId: Number(r.workflow_id),
        workflow: r.workflow,
        eventId: Number(r.event_id),
        eventType: r.event_type,
        companyId: r.company_id === null ? null : Number(r.company_id),
        mode: r.mode,
        status: r.status,
        createdAt: r.created_at,
        completedAt: r.completed_at,
        steps: Number(r.steps),
        pendingSteps: Number(r.pending),
      })),
      total: Number(total.rows[0]?.n ?? 0),
      limit: q.limit,
      offset: q.offset,
    };
  });

  app.get("/runs/:id", read, async (req) => {
    const { id } = params.parse(req.params);
    const run = await app.pool.query<{
      id: string;
      workflow_id: string;
      workflow: string;
      mode: string;
      status: string;
      event_type: string;
      payload: unknown;
      occurred_at: Date;
    }>(
      `SELECT r.id, r.workflow_id, w.name::text AS workflow, r.mode, r.status, e.event_type, e.payload, e.occurred_at
         FROM automation.run r
         JOIN automation.workflow w ON w.id = r.workflow_id
         JOIN automation.event e ON e.id = r.event_id
        WHERE r.id = $1`,
      [id],
    );
    const r = run.rows[0];
    if (!r) throw new HttpError(404, "Not Found", `Run ${id} not found`);
    const steps = await app.pool.query<{
      step_index: number;
      action_type: string;
      params: unknown;
      due_at: Date;
      status: string;
      result: unknown;
      error: string | null;
      executed_at: Date | null;
    }>(
      `SELECT step_index, action_type, params, due_at, status, result, error, executed_at
         FROM automation.run_step WHERE run_id = $1 ORDER BY step_index`,
      [id],
    );
    return {
      id: Number(r.id),
      workflowId: Number(r.workflow_id),
      workflow: r.workflow,
      mode: r.mode,
      status: r.status,
      eventType: r.event_type,
      eventPayload: r.payload,
      eventAt: r.occurred_at,
      steps: steps.rows.map((s) => ({
        stepIndex: s.step_index,
        actionType: s.action_type,
        params: s.params,
        dueAt: s.due_at,
        status: s.status,
        result: s.result,
        error: s.error,
        executedAt: s.executed_at,
      })),
    };
  });
};
