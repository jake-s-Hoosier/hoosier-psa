/**
 * The automation engine (docs/13-crm-and-automation.md, ADR 0013).
 *
 * Two jobs, both safe to run repeatedly:
 *   processEvents   turns recorded events into runs: for each enabled workflow that matches an event it
 *                   plans the steps (one run per workflow and event, enforced by a unique key).
 *   runDueSteps     executes steps whose time has come. In dry-run mode a step only records what it would
 *                   have done. In live mode the internal actions (task, note, lifecycle stage, lead score)
 *                   run; email and webhook steps are blocked in this version in every mode.
 *
 * Changes the engine makes carry the session setting app.automation_run, which the event-capture triggers
 * check, so automation can never start automation.
 */
import { withActor } from "@hoosier/db";
import {
  type AutomationAction,
  type Condition,
  actionSchema,
  clampLeadScore,
  describeStep,
  evaluateConditions,
  isExternalAction,
  planSteps,
} from "@hoosier/shared";
import type pg from "pg";
import { z } from "zod";

interface EventRow {
  id: string;
  event_type: string;
  company_id: string | null;
  payload: Record<string, unknown>;
  occurred_at: Date;
}

interface WorkflowRow {
  id: string;
  conditions: Condition[];
  actions: unknown;
  mode: "dry_run" | "live";
  max_runs_per_day: number | null;
}

export interface ProcessResult {
  events: number;
  runsCreated: number;
  /** Workflows whose saved actions no longer validate; they are skipped and reported. */
  invalidWorkflows: number;
  /** Events that matched a workflow but were not run because it hit its daily limit. */
  limited: number;
  /** True when automation is paused and nothing was looked at. */
  paused?: boolean;
}

/** The admin "pause all" switch. While on, the engine does nothing and leaves everything waiting. */
export async function isPaused(db: pg.Pool | pg.PoolClient): Promise<boolean> {
  const r = await db.query<{ paused: boolean }>(
    "SELECT paused FROM automation.setting WHERE id = 1",
  );
  return r.rows[0]?.paused ?? false;
}

/** Plans runs for events that have not been looked at yet. */
export async function processEvents(pool: pg.Pool, limit = 100): Promise<ProcessResult> {
  if (await isPaused(pool))
    return { events: 0, runsCreated: 0, invalidWorkflows: 0, limited: 0, paused: true };
  return withActor(pool, null, async (client) => {
    const events = await client.query<EventRow>(
      `SELECT id, event_type, company_id, payload, occurred_at
         FROM automation.event
        WHERE processed_at IS NULL
        ORDER BY id
        LIMIT $1
        FOR UPDATE SKIP LOCKED`,
      [limit],
    );
    const byType = new Map<string, WorkflowRow[]>();
    let runsCreated = 0;
    let invalidWorkflows = 0;
    let limited = 0;

    for (const ev of events.rows) {
      let workflows = byType.get(ev.event_type);
      if (!workflows) {
        const w = await client.query<WorkflowRow>(
          `SELECT id, conditions, actions, mode, max_runs_per_day FROM automation.workflow
            WHERE is_enabled AND trigger_event = $1 ORDER BY id`,
          [ev.event_type],
        );
        workflows = w.rows;
        byType.set(ev.event_type, workflows);
      }
      for (const wf of workflows) {
        if (!evaluateConditions(wf.conditions, ev.payload).matched) continue;
        const parsed = z.array(actionSchema).safeParse(wf.actions);
        if (!parsed.success) {
          invalidWorkflows += 1;
          continue;
        }
        if (wf.max_runs_per_day !== null) {
          const recent = await client.query<{ n: string }>(
            "SELECT count(*) AS n FROM automation.run WHERE workflow_id = $1 AND created_at > now() - interval '24 hours'",
            [wf.id],
          );
          if (Number(recent.rows[0]?.n ?? 0) >= wf.max_runs_per_day) {
            limited += 1;
            continue;
          }
        }
        const run = await client.query<{ id: string }>(
          `INSERT INTO automation.run (workflow_id, event_id, mode) VALUES ($1, $2, $3)
           ON CONFLICT (workflow_id, event_id) DO NOTHING RETURNING id`,
          [wf.id, ev.id, wf.mode],
        );
        const runId = run.rows[0]?.id;
        if (!runId) continue; // already planned earlier
        runsCreated += 1;
        for (const step of planSteps(parsed.data, ev.payload, ev.occurred_at)) {
          await client.query(
            `INSERT INTO automation.run_step (run_id, step_index, action_type, params, due_at)
             VALUES ($1, $2, $3, $4, $5)`,
            [runId, step.stepIndex, step.actionType, JSON.stringify(step.params), step.dueAt],
          );
        }
      }
      await client.query("UPDATE automation.event SET processed_at = now() WHERE id = $1", [ev.id]);
    }
    return { events: events.rows.length, runsCreated, invalidWorkflows, limited };
  });
}

interface DueStep {
  step_id: string;
  run_id: string;
  action_type: AutomationAction["type"];
  params: Record<string, unknown>;
  mode: "dry_run" | "live";
  company_id: string | null;
  payload: Record<string, unknown>;
}

export interface StepOutcome {
  status: "done" | "simulated" | "blocked" | "failed" | "skipped";
  result?: Record<string, unknown>;
  error?: string;
}

export interface TickResult {
  done: number;
  simulated: number;
  blocked: number;
  failed: number;
  skipped: number;
}

const num = (v: unknown): number | null =>
  typeof v === "number" && Number.isInteger(v) && v > 0 ? v : null;

/** Runs steps that are due. Each step is its own savepoint, so one failure never undoes the others. */
export async function runDueSteps(
  pool: pg.Pool,
  opts: { now?: Date; limit?: number } = {},
): Promise<TickResult> {
  const now = opts.now ?? new Date();
  const tally: TickResult = { done: 0, simulated: 0, blocked: 0, failed: 0, skipped: 0 };
  if (await isPaused(pool)) return tally;
  await withActor(pool, null, async (client) => {
    const due = await client.query<DueStep>(
      `SELECT s.id AS step_id, s.run_id, s.action_type, s.params, r.mode,
              e.company_id, e.payload
         FROM automation.run_step s
         JOIN automation.run r ON r.id = s.run_id AND r.status = 'pending'
         JOIN automation.event e ON e.id = r.event_id
        WHERE s.status = 'pending' AND s.due_at <= $1
        ORDER BY s.due_at, s.id
        LIMIT $2
        FOR UPDATE OF s SKIP LOCKED`,
      [now, opts.limit ?? 50],
    );
    const touched = new Set<string>();
    for (const step of due.rows) {
      touched.add(step.run_id);
      await client.query("SAVEPOINT step");
      let outcome: StepOutcome;
      try {
        outcome = await executeStep(client, step);
        await client.query("RELEASE SAVEPOINT step");
      } catch (err) {
        await client.query("ROLLBACK TO SAVEPOINT step");
        await client.query("RELEASE SAVEPOINT step");
        outcome = { status: "failed", error: err instanceof Error ? err.message : String(err) };
      }
      tally[outcome.status] += 1;
      await client.query(
        `UPDATE automation.run_step
            SET status = $2, result = $3, error = $4, executed_at = $5
          WHERE id = $1`,
        [
          step.step_id,
          outcome.status,
          outcome.result ? JSON.stringify(outcome.result) : null,
          outcome.error ?? null,
          now,
        ],
      );
    }
    for (const runId of touched) {
      await client.query(
        `UPDATE automation.run r
            SET status = CASE WHEN EXISTS (SELECT 1 FROM automation.run_step f
                                            WHERE f.run_id = r.id AND f.status = 'failed')
                              THEN 'failed' ELSE 'completed' END,
                completed_at = $2
          WHERE r.id = $1 AND r.status = 'pending'
            AND NOT EXISTS (SELECT 1 FROM automation.run_step p WHERE p.run_id = r.id AND p.status = 'pending')`,
        [runId, now],
      );
    }
  });
  return tally;
}

async function executeStep(client: pg.PoolClient, step: DueStep): Promise<StepOutcome> {
  const description = describeStep({ actionType: step.action_type, params: step.params });
  if (step.mode === "dry_run") {
    return { status: "simulated", result: { description, changed: false } };
  }
  if (isExternalAction(step.action_type)) {
    return {
      status: "blocked",
      result: { description },
      error: "External actions (email, webhook) are not executed by this version of the engine",
    };
  }

  // From here on the changes are the engine's own: the capture triggers must ignore them.
  await client.query("SELECT set_config('app.automation_run', $1, true)", [step.run_id]);
  const companyId = step.company_id === null ? null : Number(step.company_id);
  const p = step.params;

  switch (step.action_type) {
    case "create_task":
    case "add_note": {
      if (companyId === null)
        return { status: "skipped", result: { description, reason: "The event has no company" } };
      const isTask = step.action_type === "create_task";
      const assignee = isTask
        ? (num(p.assignToMemberId) ??
          (p.assignToOwner === true ? num(step.payload.ownerMemberId) : null))
        : null;
      const dueInDays = isTask && typeof p.dueInDays === "number" ? p.dueInDays : null;
      const r = await client.query<{ id: string }>(
        `INSERT INTO crm.activity
           (company_id, contact_id, kind, subject, body, due_date, assigned_member_id, origin, automation_run_id)
         VALUES ($1, $2, $3, $4, $5, CASE WHEN $6::int IS NULL THEN NULL ELSE current_date + $6::int END, $7, 'automation', $8)
         RETURNING id`,
        [
          companyId,
          num(step.payload.contactId),
          isTask ? "task" : "note",
          String(p.subject),
          typeof p.body === "string" ? p.body : null,
          dueInDays,
          assignee,
          step.run_id,
        ],
      );
      return { status: "done", result: { description, activityId: Number(r.rows[0]?.id) } };
    }
    case "set_lifecycle_stage": {
      if (companyId === null)
        return { status: "skipped", result: { description, reason: "The event has no company" } };
      const stage = await client.query<{ id: string }>(
        "SELECT id FROM crm.lifecycle_stage WHERE name = $1 AND is_active",
        [String(p.stage)],
      );
      const stageId = stage.rows[0]?.id;
      if (!stageId)
        return { status: "failed", error: `Unknown lifecycle stage "${String(p.stage)}"` };
      await client.query("UPDATE crm.company SET lifecycle_stage_id = $2 WHERE id = $1", [
        companyId,
        stageId,
      ]);
      return { status: "done", result: { description, companyId } };
    }
    case "adjust_lead_score": {
      if (companyId === null)
        return { status: "skipped", result: { description, reason: "The event has no company" } };
      const cur = await client.query<{ lead_score: number }>(
        "SELECT lead_score FROM crm.company WHERE id = $1 FOR UPDATE",
        [companyId],
      );
      const before = cur.rows[0]?.lead_score;
      if (before === undefined)
        return { status: "skipped", result: { description, reason: "Company not found" } };
      const after = clampLeadScore(before + Number(p.delta));
      await client.query("UPDATE crm.company SET lead_score = $2 WHERE id = $1", [
        companyId,
        after,
      ]);
      return { status: "done", result: { description, before, after } };
    }
    default:
      return { status: "failed", error: `Unsupported action ${step.action_type}` };
  }
}
