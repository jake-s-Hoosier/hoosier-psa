import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import { HttpError } from "../errors.js";

type Q = Pick<pg.Pool, "query">;

const params = z.object({ id: idSchema });
const riskParams = z.object({ id: idSchema, riskId: idSchema });
const changeParams = z.object({ id: idSchema, changeId: idSchema });
const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");

const riskCreate = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000).nullish(),
  probability: z.number().int().min(1).max(5).optional(),
  impact: z.number().int().min(1).max(5).optional(),
  status: z.enum(["open", "mitigating", "occurred", "closed"]).optional(),
  mitigation: z.string().max(5000).nullish(),
  ownerMemberId: idSchema.nullish(),
  reviewDate: date.nullish(),
});
const riskPatch = riskCreate.partial();

const changeCreate = z.object({
  title: z.string().trim().min(1).max(300),
  description: z.string().max(5000).nullish(),
  reason: z.string().max(5000).nullish(),
  costImpact: z.number().min(-100_000_000).max(100_000_000).optional(),
  scheduleImpactDays: z.number().int().min(-3650).max(3650).optional(),
  submit: z.boolean().optional(),
});
const changePatch = changeCreate.omit({ submit: true }).partial();
const decision = z.object({
  decision: z.enum(["approved", "rejected"]),
  note: z.string().trim().max(2000).nullish(),
});

interface RiskRow {
  id: string;
  title: string;
  description: string | null;
  probability: number;
  impact: number;
  score: number;
  status: string;
  mitigation: string | null;
  owner_member_id: string | null;
  review_date: string | null;
}
interface ChangeRow {
  id: string;
  number: number;
  title: string;
  description: string | null;
  reason: string | null;
  cost_impact: string;
  schedule_impact_days: number;
  status: string;
  requested_by: string | null;
  decided_by: string | null;
  decided_at: Date | null;
  decision_note: string | null;
  created_at: Date;
}

const toRisk = (r: RiskRow) => ({
  id: Number(r.id),
  title: r.title,
  description: r.description,
  probability: r.probability,
  impact: r.impact,
  score: r.score,
  status: r.status,
  mitigation: r.mitigation,
  ownerMemberId: r.owner_member_id === null ? null : Number(r.owner_member_id),
  reviewDate: r.review_date,
});
const toChange = (r: ChangeRow) => ({
  id: Number(r.id),
  number: r.number,
  title: r.title,
  description: r.description,
  reason: r.reason,
  costImpact: r.cost_impact,
  scheduleImpactDays: r.schedule_impact_days,
  status: r.status,
  requestedBy: r.requested_by,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at,
  decisionNote: r.decision_note,
  createdAt: r.created_at,
});

const RISK_SQL = `SELECT id, title, description, probability, impact, score, status, mitigation, owner_member_id,
                         to_char(review_date, 'YYYY-MM-DD') AS review_date
                    FROM project.risk`;
const CHANGE_SQL = `SELECT c.id, c.number, c.title, c.description, c.reason, c.cost_impact, c.schedule_impact_days, c.status,
                           NULLIF(trim(concat(rq.first_name, ' ', rq.last_name)), '') AS requested_by,
                           NULLIF(trim(concat(dc.first_name, ' ', dc.last_name)), '') AS decided_by,
                           c.decided_at, c.decision_note, c.created_at
                      FROM project.change_request c
                      LEFT JOIN iam.member rq ON rq.id = c.requested_by_member_id
                      LEFT JOIN iam.member dc ON dc.id = c.decided_by_member_id`;

async function requireProject(q: Q, id: number): Promise<{ pmiTools: boolean }> {
  const r = await q.query<{ pmi_tools: boolean }>(
    "SELECT pmi_tools FROM project.project WHERE id = $1",
    [id],
  );
  if (!r.rows[0]) throw new HttpError(404, "Not found", "No such project");
  return { pmiTools: r.rows[0].pmi_tools };
}
async function requirePmi(q: Q, id: number): Promise<void> {
  const p = await requireProject(q, id);
  if (!p.pmiTools)
    throw new HttpError(
      409,
      "PMI extras are off",
      "Turn on PMI extras in the project's Plan card first",
    );
}

/** Risk register and change control for projects with PMI extras on. Mounted under /api/v1/projects. */
export const projectPmiRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "project.read" as const } };
  const write = { config: { perm: "project.write" as const } };

  app.get("/:id/pmi", read, async (req) => {
    const { id } = params.parse(req.params);
    const p = await requireProject(app.pool, id);
    const risks = await app.pool.query<RiskRow>(
      `${RISK_SQL} WHERE project_id = $1 ORDER BY score DESC, id`,
      [id],
    );
    const changes = await app.pool.query<ChangeRow>(
      `${CHANGE_SQL} WHERE c.project_id = $1 ORDER BY c.number DESC`,
      [id],
    );
    const rs = risks.rows;
    const cs = changes.rows;
    const approved = cs.filter((c) => c.status === "approved" || c.status === "implemented");
    return {
      enabled: p.pmiTools,
      risks: rs.map(toRisk),
      changes: cs.map(toChange),
      summary: {
        openRisks: rs.filter((r) => r.status === "open" || r.status === "mitigating").length,
        highRisks: rs.filter(
          (r) => (r.status === "open" || r.status === "mitigating") && r.score >= 15,
        ).length,
        pendingChanges: cs.filter((c) => c.status === "submitted").length,
        approvedCostImpact: approved.reduce((a, c) => a + Number(c.cost_impact), 0).toFixed(2),
        approvedScheduleDays: approved.reduce((a, c) => a + c.schedule_impact_days, 0),
      },
    };
  });

  // ---- Risks ---------------------------------------------------------------------------------------------------
  app.post("/:id/risks", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const b = riskCreate.parse(req.body);
    await requirePmi(app.pool, id);
    const rid = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO project.risk (project_id, title, description, probability, impact, status, mitigation, owner_member_id, review_date)
         VALUES ($1,$2,$3,COALESCE($4,3),COALESCE($5,3),COALESCE($6,'open'),$7,$8,$9) RETURNING id`,
        [
          id,
          b.title,
          b.description ?? null,
          b.probability ?? null,
          b.impact ?? null,
          b.status ?? null,
          b.mitigation ?? null,
          b.ownerMemberId ?? null,
          b.reviewDate ?? null,
        ],
      );
      return Number(r.rows[0]?.id);
    });
    return reply.status(201).send({ id: rid });
  });

  app.patch("/:id/risks/:riskId", write, async (req) => {
    const { id, riskId } = riskParams.parse(req.params);
    const b = riskPatch.parse(req.body);
    await withActor(app.pool, req.memberId, async (c) => {
      const cur = await c.query<RiskRow>(
        `${RISK_SQL} WHERE id = $1 AND project_id = $2 FOR UPDATE`,
        [riskId, id],
      );
      const o = cur.rows[0];
      if (!o) throw new HttpError(404, "Not found", "No such risk on this project");
      const pick = <T>(v: T | undefined, old: T) => (v === undefined ? old : v);
      await c.query(
        `UPDATE project.risk SET title=$2, description=$3, probability=$4, impact=$5, status=$6, mitigation=$7,
                owner_member_id=$8, review_date=$9 WHERE id=$1`,
        [
          riskId,
          b.title ?? o.title,
          pick(b.description, o.description),
          b.probability ?? o.probability,
          b.impact ?? o.impact,
          b.status ?? o.status,
          pick(b.mitigation, o.mitigation),
          pick(b.ownerMemberId, o.owner_member_id === null ? null : Number(o.owner_member_id)),
          pick(b.reviewDate, o.review_date),
        ],
      );
    });
    return { id: riskId };
  });

  app.delete("/:id/risks/:riskId", write, async (req, reply) => {
    const { id, riskId } = riskParams.parse(req.params);
    const n = await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query("DELETE FROM project.risk WHERE id = $1 AND project_id = $2", [
        riskId,
        id,
      ]);
      return r.rowCount ?? 0;
    });
    if (!n) throw new HttpError(404, "Not found", "No such risk on this project");
    return reply.status(204).send();
  });

  // ---- Change control --------------------------------------------------------------------------------------------
  app.post("/:id/changes", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const b = changeCreate.parse(req.body);
    await requirePmi(app.pool, id);
    const cid = await withActor(app.pool, req.memberId, async (c) => {
      await c.query("SELECT 1 FROM project.project WHERE id = $1 FOR UPDATE", [id]);
      const r = await c.query<{ id: string }>(
        `INSERT INTO project.change_request (project_id, number, title, description, reason, cost_impact, schedule_impact_days, status, requested_by_member_id)
         VALUES ($1, (SELECT COALESCE(max(number), 0) + 1 FROM project.change_request WHERE project_id = $1),
                 $2,$3,$4,COALESCE($5,0),COALESCE($6,0),$7,$8) RETURNING id`,
        [
          id,
          b.title,
          b.description ?? null,
          b.reason ?? null,
          b.costImpact ?? null,
          b.scheduleImpactDays ?? null,
          b.submit ? "submitted" : "draft",
          req.memberId,
        ],
      );
      return Number(r.rows[0]?.id);
    });
    return reply.status(201).send({ id: cid });
  });

  app.patch("/:id/changes/:changeId", write, async (req) => {
    const { id, changeId } = changeParams.parse(req.params);
    const b = changePatch.parse(req.body);
    await withActor(app.pool, req.memberId, async (c) => {
      const cur = await c.query<ChangeRow>(
        `${CHANGE_SQL} WHERE c.id = $1 AND c.project_id = $2 FOR UPDATE OF c`,
        [changeId, id],
      );
      const o = cur.rows[0];
      if (!o) throw new HttpError(404, "Not found", "No such change request on this project");
      if (o.status !== "draft" && o.status !== "submitted")
        throw new HttpError(
          409,
          "Already decided",
          "A decided change request can no longer be edited",
        );
      await c.query(
        "UPDATE project.change_request SET title=$2, description=$3, reason=$4, cost_impact=$5, schedule_impact_days=$6 WHERE id=$1",
        [
          changeId,
          b.title ?? o.title,
          b.description === undefined ? o.description : b.description,
          b.reason === undefined ? o.reason : b.reason,
          b.costImpact ?? o.cost_impact,
          b.scheduleImpactDays ?? o.schedule_impact_days,
        ],
      );
    });
    return { id: changeId };
  });

  app.post("/:id/changes/:changeId/submit", write, async (req) => {
    const { id, changeId } = changeParams.parse(req.params);
    await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query(
        "UPDATE project.change_request SET status = 'submitted' WHERE id = $1 AND project_id = $2 AND status = 'draft'",
        [changeId, id],
      );
      if (!r.rowCount)
        throw new HttpError(409, "Cannot submit", "Only a draft change request can be submitted");
    });
    return { id: changeId };
  });

  app.post("/:id/changes/:changeId/decide", write, async (req) => {
    const { id, changeId } = changeParams.parse(req.params);
    const b = decision.parse(req.body);
    await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query(
        `UPDATE project.change_request SET status = $3, decided_by_member_id = $4, decided_at = now(), decision_note = $5
          WHERE id = $1 AND project_id = $2 AND status = 'submitted'`,
        [changeId, id, b.decision, req.memberId, b.note ?? null],
      );
      if (!r.rowCount)
        throw new HttpError(
          409,
          "Cannot decide",
          "Only a submitted change request can be approved or rejected",
        );
    });
    return { id: changeId };
  });

  app.post("/:id/changes/:changeId/implement", write, async (req) => {
    const { id, changeId } = changeParams.parse(req.params);
    await withActor(app.pool, req.memberId, async (c) => {
      const r = await c.query(
        "UPDATE project.change_request SET status = 'implemented' WHERE id = $1 AND project_id = $2 AND status = 'approved'",
        [changeId, id],
      );
      if (!r.rowCount)
        throw new HttpError(
          409,
          "Cannot mark implemented",
          "Only an approved change request can be marked implemented",
        );
    });
    return { id: changeId };
  });
};
