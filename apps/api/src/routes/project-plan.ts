import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { HttpError } from "../errors.js";

type Q = Pick<pg.Pool, "query">;

const params = z.object({ id: idSchema });
const taskParams = z.object({ id: idSchema, taskId: idSchema });
const depParams = z.object({ id: idSchema, depId: idSchema });

const METHODOLOGIES = ["simple", "waterfall", "agile", "hybrid", "pmi"] as const;
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

const settingsInput = z
  .object({
    planEnabled: z.boolean().optional(),
    methodology: z.enum(METHODOLOGIES).optional(),
    pmiTools: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Send at least one setting");

const taskCreate = z.object({
  name: z.string().trim().min(1).max(300),
  notes: z.string().max(5000).nullish(),
  phaseId: idSchema.nullish(),
  startDate: date.nullish(),
  endDate: date.nullish(),
  percentComplete: z.number().int().min(0).max(100).optional(),
  isMilestone: z.boolean().optional(),
  assigneeMemberId: idSchema.nullish(),
});
const taskPatch = taskCreate.partial();

const depInput = z.object({
  taskId: idSchema,
  dependsOnTaskId: idSchema,
  lagDays: z.number().int().min(-365).max(365).optional(),
});

interface TaskRow {
  id: string;
  project_id: string;
  phase_id: string | null;
  name: string;
  notes: string | null;
  sort_order: number;
  start_date: string | null;
  end_date: string | null;
  percent_complete: number;
  is_milestone: boolean;
  assignee_member_id: string | null;
}
interface DepRow {
  id: string;
  task_id: string;
  depends_on_task_id: string;
  lag_days: number;
}

const toTask = (r: TaskRow) => ({
  id: Number(r.id),
  projectId: Number(r.project_id),
  phaseId: r.phase_id === null ? null : Number(r.phase_id),
  name: r.name,
  notes: r.notes,
  sortOrder: r.sort_order,
  startDate: r.start_date,
  endDate: r.end_date,
  percentComplete: r.percent_complete,
  isMilestone: r.is_milestone,
  assigneeMemberId: r.assignee_member_id === null ? null : Number(r.assignee_member_id),
});
const toDep = (r: DepRow) => ({
  id: Number(r.id),
  taskId: Number(r.task_id),
  dependsOnTaskId: Number(r.depends_on_task_id),
  lagDays: r.lag_days,
});

const SELECT_TASK = `
  SELECT id, project_id, phase_id, name, notes, sort_order,
         to_char(start_date, 'YYYY-MM-DD') AS start_date, to_char(end_date, 'YYYY-MM-DD') AS end_date,
         percent_complete, is_milestone, assignee_member_id
    FROM project.task`;

async function loadSettings(q: Q, id: number) {
  const { rows } = await q.query<{
    plan_enabled: boolean;
    methodology: string;
    pmi_tools: boolean;
  }>("SELECT plan_enabled, methodology, pmi_tools FROM project.project WHERE id = $1", [id]);
  const r = rows[0];
  if (!r) throw new HttpError(404, "Not Found", `Project ${id} not found`);
  return { planEnabled: r.plan_enabled, methodology: r.methodology, pmiTools: r.pmi_tools };
}

async function requirePlan(q: Q, id: number) {
  const s = await loadSettings(q, id);
  if (!s.planEnabled)
    throw new HttpError(
      409,
      "Planning is off",
      "Turn on project planning for this project first (choose a methodology).",
    );
  return s;
}

async function loadPlan(q: Q, id: number) {
  const settings = await loadSettings(q, id);
  const tasks = await q.query<TaskRow>(
    `${SELECT_TASK} WHERE project_id = $1 ORDER BY sort_order, id`,
    [id],
  );
  const deps = await q.query<DepRow>(
    `SELECT d.id, d.task_id, d.depends_on_task_id, d.lag_days
       FROM project.task_dependency d JOIN project.task t ON t.id = d.task_id
      WHERE t.project_id = $1 ORDER BY d.id`,
    [id],
  );
  return { settings, tasks: tasks.rows.map(toTask), dependencies: deps.rows.map(toDep) };
}

async function loadTask(q: Q, projectId: number, taskId: number) {
  const { rows } = await q.query<TaskRow>(`${SELECT_TASK} WHERE id = $1 AND project_id = $2`, [
    taskId,
    projectId,
  ]);
  if (!rows[0]) throw new HttpError(404, "Not Found", `Task ${taskId} not found in this project`);
  return toTask(rows[0]);
}

async function checkPhase(q: Q, projectId: number, phaseId: number | null | undefined) {
  if (phaseId === null || phaseId === undefined) return;
  const { rows } = await q.query("SELECT 1 FROM project.phase WHERE id = $1 AND project_id = $2", [
    phaseId,
    projectId,
  ]);
  if (!rows[0])
    throw new HttpError(400, "Bad Request", "That phase belongs to a different project");
}

const addDays = (iso: string, n: number): string => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const diffDays = (a: string, b: string): number =>
  Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

interface PlanTask {
  id: number;
  startDate: string | null;
  endDate: string | null;
}
interface PlanDep {
  taskId: number;
  dependsOnTaskId: number;
  lagDays: number;
}

/** True when `from` can already reach `target` by following "depends on" links (so adding target -> from would loop). */
export function wouldLoop(deps: PlanDep[], taskId: number, dependsOnTaskId: number): boolean {
  const seen = new Set<number>();
  const stack = [dependsOnTaskId];
  while (stack.length > 0) {
    const cur = stack.pop() as number;
    if (cur === taskId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    for (const d of deps) if (d.taskId === cur) stack.push(d.dependsOnTaskId);
  }
  return false;
}

/**
 * Forward pass: a task may not start before every task it depends on has finished (plus the lag).
 * Only pushes tasks later, never earlier, and keeps each task's length. Returns the new dates for tasks that moved.
 */
export function reschedule(
  tasks: PlanTask[],
  deps: PlanDep[],
): { id: number; startDate: string; endDate: string | null }[] {
  const byId = new Map(tasks.map((t) => [t.id, { ...t }]));
  const indegree = new Map<number, number>(tasks.map((t) => [t.id, 0]));
  for (const d of deps)
    if (byId.has(d.taskId) && byId.has(d.dependsOnTaskId))
      indegree.set(d.taskId, (indegree.get(d.taskId) ?? 0) + 1);
  const order: number[] = [];
  const ready = tasks.filter((t) => indegree.get(t.id) === 0).map((t) => t.id);
  while (ready.length > 0) {
    const id = ready.shift() as number;
    order.push(id);
    for (const d of deps) {
      if (d.dependsOnTaskId !== id || !byId.has(d.taskId)) continue;
      const left = (indegree.get(d.taskId) ?? 1) - 1;
      indegree.set(d.taskId, left);
      if (left === 0) ready.push(d.taskId);
    }
  }
  const moved = new Map<number, { id: number; startDate: string; endDate: string | null }>();
  for (const id of order) {
    const t = byId.get(id) as PlanTask;
    if (!t.startDate) continue;
    let earliest: string | null = null;
    for (const d of deps) {
      if (d.taskId !== id) continue;
      const p = byId.get(d.dependsOnTaskId);
      const pEnd = p?.endDate ?? p?.startDate;
      if (!pEnd) continue;
      const candidate = addDays(pEnd, 1 + d.lagDays);
      if (earliest === null || candidate > earliest) earliest = candidate;
    }
    if (earliest !== null && earliest > t.startDate) {
      const length = t.endDate ? diffDays(t.startDate, t.endDate) : null;
      t.startDate = earliest;
      t.endDate = length === null ? null : addDays(earliest, length);
      moved.set(id, { id, startDate: t.startDate, endDate: t.endDate });
    }
  }
  return [...moved.values()];
}

/** Project planning prototype: methodology toggle, tasks, dependencies, auto-schedule. Mounted under /api/v1/projects. */
export const projectPlanRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "project.read" as const } };
  const write = { config: { perm: "project.write" as const } };

  app.get("/:id/plan", read, async (req) => {
    const { id } = params.parse(req.params);
    return loadPlan(app.pool, id);
  });

  app.put("/:id/plan/settings", write, async (req) => {
    const { id } = params.parse(req.params);
    const body = settingsInput.parse(req.body);
    return withActor(app.pool, req.memberId as number, async (client) => {
      const cur = await loadSettings(client, id);
      const next = {
        planEnabled: body.planEnabled ?? cur.planEnabled,
        methodology: body.methodology ?? cur.methodology,
        pmiTools: body.pmiTools ?? cur.pmiTools,
      };
      if (next.planEnabled && next.methodology === "simple")
        throw new HttpError(
          400,
          "Bad Request",
          "Choose a methodology (waterfall, agile, hybrid or PMI) when you turn planning on.",
        );
      if (!next.planEnabled) next.pmiTools = false;
      await client.query(
        "UPDATE project.project SET plan_enabled = $1, methodology = $2, pmi_tools = $3 WHERE id = $4",
        [next.planEnabled, next.methodology, next.pmiTools, id],
      );
      return next;
    });
  });

  app.post("/:id/tasks", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const body = taskCreate.parse(req.body);
    if (body.startDate && body.endDate && body.endDate < body.startDate)
      throw new HttpError(400, "Bad Request", "The end date is before the start date");
    const created = await withActor(app.pool, req.memberId as number, async (client) => {
      await requirePlan(client, id);
      await checkPhase(client, id, body.phaseId);
      const next = await client.query<{ n: number }>(
        "SELECT COALESCE(max(sort_order), 0) + 10 AS n FROM project.task WHERE project_id = $1",
        [id],
      );
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO project.task (project_id, phase_id, name, notes, sort_order, start_date, end_date,
                                   percent_complete, is_milestone, assignee_member_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id`,
        [
          id,
          body.phaseId ?? null,
          body.name,
          body.notes ?? null,
          next.rows[0]?.n,
          body.startDate ?? null,
          body.isMilestone ? (body.startDate ?? null) : (body.endDate ?? null),
          body.percentComplete ?? 0,
          body.isMilestone ?? false,
          body.assigneeMemberId ?? null,
        ],
      );
      return loadTask(client, id, Number(rows[0]?.id));
    });
    return reply.status(201).send(created);
  });

  app.patch("/:id/tasks/:taskId", write, async (req) => {
    const p = taskParams.parse(req.params);
    const body = taskPatch.parse(req.body);
    return withActor(app.pool, req.memberId as number, async (client) => {
      await requirePlan(client, p.id);
      const cur = await loadTask(client, p.id, p.taskId);
      await checkPhase(client, p.id, body.phaseId);
      const start = body.startDate === undefined ? cur.startDate : body.startDate;
      const end = body.endDate === undefined ? cur.endDate : body.endDate;
      if (start && end && end < start)
        throw new HttpError(400, "Bad Request", "The end date is before the start date");
      const cols: Record<string, unknown> = {
        phase_id: body.phaseId,
        name: body.name,
        notes: body.notes,
        start_date: body.startDate,
        end_date: body.endDate,
        percent_complete: body.percentComplete,
        is_milestone: body.isMilestone,
        assignee_member_id: body.assigneeMemberId,
      };
      const sets: string[] = [];
      const values: unknown[] = [];
      for (const [col, v] of Object.entries(cols)) {
        if (v === undefined) continue;
        values.push(v);
        sets.push(`${col} = $${values.length}`);
      }
      if (sets.length > 0) {
        values.push(p.taskId);
        await client.query(
          `UPDATE project.task SET ${sets.join(", ")} WHERE id = $${values.length}`,
          values,
        );
      }
      return loadTask(client, p.id, p.taskId);
    });
  });

  app.delete("/:id/tasks/:taskId", write, async (req, reply) => {
    const p = taskParams.parse(req.params);
    await withActor(app.pool, req.memberId as number, async (client) => {
      await requirePlan(client, p.id);
      await loadTask(client, p.id, p.taskId);
      await client.query("DELETE FROM project.task WHERE id = $1", [p.taskId]);
    });
    return reply.status(204).send();
  });

  app.post("/:id/dependencies", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const body = depInput.parse(req.body);
    if (body.taskId === body.dependsOnTaskId)
      throw new HttpError(400, "Bad Request", "A task cannot depend on itself");
    const created = await withActor(app.pool, req.memberId as number, async (client) => {
      await requirePlan(client, id);
      await loadTask(client, id, body.taskId);
      await loadTask(client, id, body.dependsOnTaskId);
      const plan = await loadPlan(client, id);
      if (
        plan.dependencies.some(
          (d) => d.taskId === body.taskId && d.dependsOnTaskId === body.dependsOnTaskId,
        )
      )
        throw new HttpError(409, "Conflict", "That dependency already exists");
      if (wouldLoop(plan.dependencies, body.taskId, body.dependsOnTaskId))
        throw new HttpError(
          409,
          "Circular dependency",
          "That would make the tasks wait on each other in a circle",
        );
      const { rows } = await client.query<DepRow>(
        `INSERT INTO project.task_dependency (task_id, depends_on_task_id, lag_days)
         VALUES ($1,$2,$3) RETURNING id, task_id, depends_on_task_id, lag_days`,
        [body.taskId, body.dependsOnTaskId, body.lagDays ?? 0],
      );
      return toDep(rows[0] as DepRow);
    });
    return reply.status(201).send(created);
  });

  app.delete("/:id/dependencies/:depId", write, async (req, reply) => {
    const p = depParams.parse(req.params);
    await withActor(app.pool, req.memberId as number, async (client) => {
      await requirePlan(client, p.id);
      const { rowCount } = await client.query(
        `DELETE FROM project.task_dependency d USING project.task t
          WHERE d.id = $1 AND t.id = d.task_id AND t.project_id = $2`,
        [p.depId, p.id],
      );
      if (!rowCount) throw new HttpError(404, "Not Found", `Dependency ${p.depId} not found`);
    });
    return reply.status(204).send();
  });

  // Pushes tasks later when a task they depend on now finishes after they were due to start.
  app.post("/:id/plan/reschedule", write, async (req) => {
    const { id } = params.parse(req.params);
    return withActor(app.pool, req.memberId as number, async (client) => {
      await requirePlan(client, id);
      const plan = await loadPlan(client, id);
      const moved = reschedule(plan.tasks, plan.dependencies);
      for (const m of moved)
        await client.query("UPDATE project.task SET start_date = $1, end_date = $2 WHERE id = $3", [
          m.startDate,
          m.endDate,
          m.id,
        ]);
      return { moved: moved.length, tasks: (await loadPlan(client, id)).tasks };
    });
  });
};
