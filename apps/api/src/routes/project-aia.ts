import { withActor } from "@hoosier/db";
import { dueDate, idSchema, invoiceTotals } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import type pg from "pg";
import { z } from "zod";
import {
  type AiaLineInput,
  type AiaResult,
  computeApplication,
  fromCents,
  toCents,
} from "../aia/compute.js";
import { renderAiaPdf } from "../aia/pdf.js";
import { HttpError } from "../errors.js";
import { sellerFromEnv } from "../seller.js";

type Q = Pick<pg.Pool, "query">;

const params = z.object({ id: idSchema });
const lineParams = z.object({ id: idSchema, lineId: idSchema });
const money = z.number().min(0).max(100_000_000);

const settingsInput = z
  .object({
    aiaBilling: z.boolean().optional(),
    retainagePct: z.number().min(0).max(100).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Send at least one setting");
const sovInput = z.object({
  description: z.string().trim().min(1).max(300),
  scheduledValue: z.number().positive().max(100_000_000),
});
const changeOrderInput = z.object({
  title: z.string().trim().min(1).max(200),
  amount: z
    .number()
    .refine((n) => n !== 0, "A change order needs an amount")
    .refine((n) => Math.abs(n) <= 100_000_000),
  sovLineId: idSchema.optional(),
  approvedOn: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .optional(),
  changeRequestId: idSchema.optional(),
});
const draftInput = z.object({
  periodTo: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD"),
  retainageRelease: money.optional(),
  notes: z.string().max(2000).nullish(),
  lines: z
    .array(
      z.object({
        sovLineId: idSchema,
        workThisPeriod: money.default(0),
        storedThisPeriod: money.default(0),
      }),
    )
    .max(500),
});

const today = () => new Date().toISOString().slice(0, 10);

interface ProjectRow {
  id: string;
  company_id: string;
  name: string;
  billing_method: string;
  billing_amount: string | null;
  aia_billing: boolean;
  retainage_pct: string;
  status: string;
}

async function loadProject(q: Q, id: number, lock = false): Promise<ProjectRow> {
  const { rows } = await q.query<ProjectRow>(
    `SELECT id, company_id, name, billing_method, billing_amount, aia_billing, retainage_pct, status
       FROM project.project WHERE id = $1${lock ? " FOR UPDATE" : ""}`,
    [id],
  );
  if (!rows[0]) throw new HttpError(404, "Not Found", `Project ${id} not found`);
  return rows[0];
}

function requireAia(p: ProjectRow) {
  if (!p.aia_billing)
    throw new HttpError(
      409,
      "AIA billing is off",
      "Turn on AIA progress billing for this project first (it needs a fixed fee).",
    );
}

interface Sov {
  id: number;
  lineNo: number;
  description: string;
  scheduledCents: number;
}

async function loadSov(q: Q, projectId: number): Promise<Sov[]> {
  const { rows } = await q.query<{
    id: string;
    line_no: number;
    description: string;
    scheduled_value: string;
  }>(
    "SELECT id, line_no, description, scheduled_value::text FROM project.sov_line WHERE project_id = $1 ORDER BY line_no",
    [projectId],
  );
  return rows.map((r) => ({
    id: Number(r.id),
    lineNo: r.line_no,
    description: r.description,
    scheduledCents: toCents(r.scheduled_value),
  }));
}

/** What earlier, live (not voided) applications billed: per line, retainage released, and retainage held now. */
async function loadPrior(q: Q, projectId: number, beforeAppNo: number | null) {
  const apps = await q.query<{ id: string; app_no: number; release: string; held: string }>(
    `SELECT a.id, a.app_no, a.retainage_release::text AS release, a.retainage_held::text AS held
       FROM project.pay_application a JOIN billing.invoice i ON i.id = a.invoice_id
      WHERE a.project_id = $1 AND a.status = 'billed' AND i.status <> 'void'
        AND ($2::int IS NULL OR a.app_no < $2)
      ORDER BY a.app_no`,
    [projectId, beforeAppNo],
  );
  const perLine = new Map<number, number>();
  if (apps.rows.length > 0) {
    const l = await q.query<{ sov_line_id: string; billed: string }>(
      `SELECT sov_line_id, sum(work_this_period + stored_this_period)::text AS billed
         FROM project.pay_application_line WHERE pay_application_id = ANY($1::bigint[]) GROUP BY sov_line_id`,
      [apps.rows.map((a) => a.id)],
    );
    for (const r of l.rows) perLine.set(Number(r.sov_line_id), toCents(r.billed));
  }
  const releasedCents = apps.rows.reduce((s, a) => s + toCents(a.release), 0);
  const last = apps.rows.at(-1);
  return {
    perLine,
    releasedCents,
    heldCents: last ? toCents(last.held) : 0,
    lastAppNo: last?.app_no ?? 0,
  };
}

interface DraftRow {
  id: string;
  app_no: number;
  period_to: string;
  retainage_pct: string;
  retainage_release: string;
  notes: string | null;
}

async function loadDraft(q: Q, projectId: number) {
  const { rows } = await q.query<DraftRow>(
    `SELECT id, app_no, to_char(period_to, 'YYYY-MM-DD') AS period_to, retainage_pct::text, retainage_release::text, notes
       FROM project.pay_application WHERE project_id = $1 AND status = 'draft'`,
    [projectId],
  );
  const d = rows[0];
  if (!d) return null;
  const l = await q.query<{ sov_line_id: string; work: string; stored: string }>(
    "SELECT sov_line_id, work_this_period::text AS work, stored_this_period::text AS stored FROM project.pay_application_line WHERE pay_application_id = $1",
    [d.id],
  );
  return { ...d, lines: l.rows };
}

function figures(
  sov: Sov[],
  prior: Awaited<ReturnType<typeof loadPrior>>,
  entered: Map<number, { work: number; stored: number }>,
  pct: number,
  releaseCents: number,
): AiaResult {
  const lines: AiaLineInput[] = sov.map((s) => ({
    sovLineId: s.id,
    description: s.description,
    scheduledCents: s.scheduledCents,
    priorCents: prior.perLine.get(s.id) ?? 0,
    workCents: entered.get(s.id)?.work ?? 0,
    storedCents: entered.get(s.id)?.stored ?? 0,
  }));
  return computeApplication(
    lines,
    pct,
    { releasedCents: prior.releasedCents, heldCents: prior.heldCents },
    releaseCents,
  );
}

const present = (r: AiaResult) => ({
  lines: r.lines.map((l) => ({
    sovLineId: l.sovLineId,
    description: l.description,
    scheduledValue: fromCents(l.scheduledCents),
    previouslyBilled: fromCents(l.priorCents),
    work: fromCents(l.workCents),
    stored: fromCents(l.storedCents),
    thisPeriod: fromCents(l.thisPeriodCents),
    completedToDate: fromCents(l.completedToDateCents),
    percentComplete:
      l.scheduledCents === 0
        ? 0
        : Math.round((l.completedToDateCents / l.scheduledCents) * 1000) / 10,
    balanceToFinish: fromCents(l.balanceCents),
  })),
  thisPeriod: fromCents(r.thisPeriodCents),
  grossToDate: fromCents(r.grossToDateCents),
  retainageEarned: fromCents(r.retainageEarnedCents),
  retainageReleased: fromCents(r.releaseCents),
  retainageHeld: fromCents(r.retainageHeldCents),
  currentDue: fromCents(r.currentDueCents),
  errors: r.errors,
});

async function buildOverview(q: Q, projectId: number) {
  const p = await loadProject(q, projectId);
  const sov = await loadSov(q, projectId);
  const prior = await loadPrior(q, projectId, null);
  const draft = await loadDraft(q, projectId);
  const apps = await q.query<{
    id: string;
    app_no: number;
    period_to: string;
    invoice_id: string;
    invoice_number: string | null;
    invoice_status: string;
    gross: string;
    held: string;
    due: string;
    release: string;
  }>(
    `SELECT a.id, a.app_no, to_char(a.period_to, 'YYYY-MM-DD') AS period_to, a.invoice_id, i.invoice_number::text,
            i.status AS invoice_status, a.gross_to_date::text AS gross, a.retainage_held::text AS held,
            a.current_due::text AS due, a.retainage_release::text AS release
       FROM project.pay_application a JOIN billing.invoice i ON i.id = a.invoice_id
      WHERE a.project_id = $1 AND a.status = 'billed' ORDER BY a.app_no`,
    [projectId],
  );
  const cos = await q.query<{
    id: string;
    number: number;
    title: string;
    amount: string;
    approved_on: string;
    change_request_id: string | null;
    line_no: number;
    added_line: boolean;
  }>(
    `SELECT c.id, c.number, c.title, c.amount::text, to_char(c.approved_on, 'YYYY-MM-DD') AS approved_on,
            c.change_request_id, s.line_no, c.added_line
       FROM project.change_order c JOIN project.sov_line s ON s.id = c.sov_line_id
      WHERE c.project_id = $1 ORDER BY c.number`,
    [projectId],
  );
  const netChangeCents = cos.rows.reduce((s, c) => s + toCents(c.amount), 0);
  const sovTotal = sov.reduce((s, l) => s + l.scheduledCents, 0);
  const contract = p.billing_amount === null ? null : toCents(p.billing_amount);
  const entered = new Map<number, { work: number; stored: number }>();
  for (const l of draft?.lines ?? [])
    entered.set(Number(l.sov_line_id), { work: toCents(l.work), stored: toCents(l.stored) });
  const pct = draft ? Number(draft.retainage_pct) : Number(p.retainage_pct);
  const current = figures(
    sov,
    await loadPrior(q, projectId, draft ? draft.app_no : null),
    entered,
    pct,
    draft ? toCents(draft.retainage_release) : 0,
  );
  return {
    settings: {
      aiaBilling: p.aia_billing,
      retainagePct: Number(p.retainage_pct),
      billingMethod: p.billing_method,
    },
    contractSum: contract === null ? null : fromCents(contract),
    originalContract: contract === null ? null : fromCents(contract - netChangeCents),
    netChangeOrders: fromCents(netChangeCents),
    changeOrders: cos.rows.map((c) => ({
      id: Number(c.id),
      number: c.number,
      title: c.title,
      amount: c.amount,
      approvedOn: c.approved_on,
      sovLineNo: c.line_no,
      addedLine: c.added_line,
      changeRequestId: c.change_request_id === null ? null : Number(c.change_request_id),
    })),
    sovTotal: fromCents(sovTotal),
    sovMatchesContract: contract !== null && contract === sovTotal,
    retainageHeld: fromCents(prior.heldCents),
    // Figures for the open draft, or the state of the contract if there is none.
    current: present(current),
    draft: draft
      ? {
          id: Number(draft.id),
          appNo: draft.app_no,
          periodTo: draft.period_to,
          retainageRelease: draft.retainage_release,
          notes: draft.notes,
        }
      : null,
    applications: apps.rows.map((a) => ({
      id: Number(a.id),
      appNo: a.app_no,
      periodTo: a.period_to,
      invoiceId: Number(a.invoice_id),
      invoiceNumber: a.invoice_number === null ? null : Number(a.invoice_number),
      invoiceStatus: a.invoice_status,
      grossToDate: a.gross,
      retainageReleased: a.release,
      retainageHeld: a.held,
      currentDue: a.due,
    })),
  };
}

/** AIA-style progress billing with retainage for fixed-fee projects. Mounted under /api/v1/projects. */
export const projectAiaRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "project.read" as const } };
  const write = { config: { perm: "project.write" as const } };
  const bill = { config: { perm: "billing.invoice.write" as const } };

  app.get("/:id/aia", read, async (req) => {
    const { id } = params.parse(req.params);
    return buildOverview(app.pool, id);
  });

  app.put("/:id/aia/settings", write, async (req) => {
    const { id } = params.parse(req.params);
    const b = settingsInput.parse(req.body);
    return withActor(app.pool, req.memberId as number, async (client) => {
      const p = await loadProject(client, id, true);
      if (b.aiaBilling && (p.billing_method !== "fixed_fee" || p.billing_amount === null))
        throw new HttpError(
          409,
          "Needs a fixed fee",
          "AIA progress billing needs a fixed-fee project with its fee entered.",
        );
      if (b.retainagePct !== undefined) {
        const billed = await client.query(
          "SELECT 1 FROM project.pay_application WHERE project_id = $1 AND status = 'billed'",
          [id],
        );
        if (billed.rows[0])
          throw new HttpError(
            409,
            "Already billing",
            "The retainage rate cannot change once an application has been billed.",
          );
      }
      await client.query(
        "UPDATE project.project SET aia_billing = $1, retainage_pct = $2 WHERE id = $3",
        [b.aiaBilling ?? p.aia_billing, b.retainagePct ?? p.retainage_pct, id],
      );
      return buildOverview(client, id);
    });
  });

  app.post("/:id/aia/sov", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const b = sovInput.parse(req.body);
    const out = await withActor(app.pool, req.memberId as number, async (client) => {
      requireAia(await loadProject(client, id, true));
      const next = await client.query<{ n: number }>(
        "SELECT COALESCE(max(line_no), 0) + 1 AS n FROM project.sov_line WHERE project_id = $1",
        [id],
      );
      await client.query(
        "INSERT INTO project.sov_line (project_id, line_no, description, scheduled_value) VALUES ($1,$2,$3,$4)",
        [id, next.rows[0]?.n, b.description, b.scheduledValue],
      );
      return buildOverview(client, id);
    });
    return reply.status(201).send(out);
  });

  app.patch("/:id/aia/sov/:lineId", write, async (req) => {
    const p = lineParams.parse(req.params);
    const b = sovInput.partial().parse(req.body);
    return withActor(app.pool, req.memberId as number, async (client) => {
      requireAia(await loadProject(client, p.id, true));
      const cur = await client.query<{ scheduled_value: string }>(
        "SELECT scheduled_value::text FROM project.sov_line WHERE id = $1 AND project_id = $2",
        [p.lineId, p.id],
      );
      if (!cur.rows[0])
        throw new HttpError(404, "Not Found", `Line ${p.lineId} not found in this project`);
      if (b.scheduledValue !== undefined) {
        const prior = await loadPrior(client, p.id, null);
        if (toCents(b.scheduledValue) < (prior.perLine.get(p.lineId) ?? 0))
          throw new HttpError(
            422,
            "Already billed",
            "That is less than has already been billed on this line.",
          );
      }
      await client.query(
        "UPDATE project.sov_line SET description = COALESCE($1, description), scheduled_value = COALESCE($2, scheduled_value) WHERE id = $3",
        [b.description ?? null, b.scheduledValue ?? null, p.lineId],
      );
      return buildOverview(client, p.id);
    });
  });

  app.delete("/:id/aia/sov/:lineId", write, async (req) => {
    const p = lineParams.parse(req.params);
    return withActor(app.pool, req.memberId as number, async (client) => {
      requireAia(await loadProject(client, p.id, true));
      const used = await client.query(
        "SELECT 1 FROM project.pay_application_line l JOIN project.pay_application a ON a.id = l.pay_application_id WHERE l.sov_line_id = $1 AND a.status = 'billed'",
        [p.lineId],
      );
      if (used.rows[0])
        throw new HttpError(
          409,
          "Already billed",
          "This line has been billed and cannot be removed.",
        );
      await client.query("DELETE FROM project.pay_application_line WHERE sov_line_id = $1", [
        p.lineId,
      ]);
      const r = await client.query(
        "DELETE FROM project.sov_line WHERE id = $1 AND project_id = $2",
        [p.lineId, p.id],
      );
      if (!r.rowCount)
        throw new HttpError(404, "Not Found", `Line ${p.lineId} not found in this project`);
      return buildOverview(client, p.id);
    });
  });

  // A change order raises or lowers the contract sum and the schedule of values together.
  app.post("/:id/aia/change-orders", write, async (req, reply) => {
    const { id } = params.parse(req.params);
    const b = changeOrderInput.parse(req.body);
    const out = await withActor(app.pool, req.memberId as number, async (client) => {
      const p = await loadProject(client, id, true);
      requireAia(p);
      if (p.billing_amount === null)
        throw new HttpError(409, "Needs a fixed fee", "The project has no contract sum to change.");
      if (await loadDraft(client, id))
        throw new HttpError(
          409,
          "Application open",
          "Bill or discard the open application before adding a change order.",
        );
      const cents = toCents(b.amount);
      const n = await client.query<{ n: number }>(
        "SELECT COALESCE(max(number), 0) + 1 AS n FROM project.change_order WHERE project_id = $1",
        [id],
      );
      const number = n.rows[0]?.n ?? 1;
      let lineId: number;
      let added = false;
      if (b.sovLineId !== undefined) {
        const cur = await client.query<{ scheduled_value: string }>(
          "SELECT scheduled_value::text FROM project.sov_line WHERE id = $1 AND project_id = $2",
          [b.sovLineId, id],
        );
        if (!cur.rows[0])
          throw new HttpError(404, "Not Found", `Line ${b.sovLineId} not found in this project`);
        const next = toCents(cur.rows[0].scheduled_value) + cents;
        const prior = await loadPrior(client, id, null);
        if (next <= 0 || next < (prior.perLine.get(b.sovLineId) ?? 0))
          throw new HttpError(
            422,
            "Already billed",
            "That would take the line below what has already been billed on it.",
          );
        await client.query("UPDATE project.sov_line SET scheduled_value = $1 WHERE id = $2", [
          fromCents(next),
          b.sovLineId,
        ]);
        lineId = b.sovLineId;
      } else {
        if (cents < 0)
          throw new HttpError(
            422,
            "Name the line",
            "A reduction has to say which schedule-of-values line it reduces.",
          );
        const ln = await client.query<{ n: number }>(
          "SELECT COALESCE(max(line_no), 0) + 1 AS n FROM project.sov_line WHERE project_id = $1",
          [id],
        );
        const ins = await client.query<{ id: string }>(
          "INSERT INTO project.sov_line (project_id, line_no, description, scheduled_value) VALUES ($1,$2,$3,$4) RETURNING id",
          [id, ln.rows[0]?.n, `Change order ${number}: ${b.title}`.slice(0, 300), fromCents(cents)],
        );
        lineId = Number(ins.rows[0]?.id);
        added = true;
      }
      if (b.changeRequestId !== undefined) {
        const cr = await client.query<{ status: string }>(
          "SELECT status FROM project.change_request WHERE id = $1 AND project_id = $2 FOR UPDATE",
          [b.changeRequestId, id],
        );
        if (!cr.rows[0])
          throw new HttpError(404, "Not Found", "That change request is not on this project");
        if (cr.rows[0].status !== "approved" && cr.rows[0].status !== "implemented")
          throw new HttpError(
            409,
            "Not approved",
            "Only an approved change request can become a change order.",
          );
        const used = await client.query(
          "SELECT 1 FROM project.change_order WHERE change_request_id = $1",
          [b.changeRequestId],
        );
        if (used.rows[0])
          throw new HttpError(
            409,
            "Already used",
            "That change request already has a change order.",
          );
        await client.query(
          "UPDATE project.change_request SET status = 'implemented' WHERE id = $1 AND status = 'approved'",
          [b.changeRequestId],
        );
      }
      await client.query(
        `INSERT INTO project.change_order
           (project_id, number, title, amount, sov_line_id, added_line, approved_on, change_request_id, created_by_member_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
        [
          id,
          number,
          b.title,
          fromCents(cents),
          lineId,
          added,
          b.approvedOn ?? today(),
          b.changeRequestId ?? null,
          req.memberId,
        ],
      );
      await client.query(
        "UPDATE project.project SET billing_amount = billing_amount + $1 WHERE id = $2",
        [fromCents(cents), id],
      );
      return buildOverview(client, id);
    });
    return reply.status(201).send(out);
  });
  // Saves (or replaces) the open pay application. Figures come back computed, with any problems listed.
  app.put("/:id/aia/draft", write, async (req) => {
    const { id } = params.parse(req.params);
    const b = draftInput.parse(req.body);
    return withActor(app.pool, req.memberId as number, async (client) => {
      const p = await loadProject(client, id, true);
      requireAia(p);
      const sov = await loadSov(client, id);
      const ids = new Set(sov.map((s) => s.id));
      for (const l of b.lines)
        if (!ids.has(l.sovLineId))
          throw new HttpError(
            400,
            "Bad Request",
            `Line ${l.sovLineId} is not in this project's schedule of values`,
          );
      let draft = await loadDraft(client, id);
      if (!draft) {
        const prior = await loadPrior(client, id, null);
        const maxNo = await client.query<{ n: number }>(
          "SELECT COALESCE(max(app_no), 0) + 1 AS n FROM project.pay_application WHERE project_id = $1",
          [id],
        );
        await client.query(
          "INSERT INTO project.pay_application (project_id, app_no, period_to, retainage_pct) VALUES ($1,$2,$3,$4)",
          [id, Math.max(maxNo.rows[0]?.n ?? 1, prior.lastAppNo + 1), b.periodTo, p.retainage_pct],
        );
        draft = await loadDraft(client, id);
      }
      if (!draft)
        throw new HttpError(500, "Internal Server Error", "Could not open the application");
      await client.query(
        "UPDATE project.pay_application SET period_to = $1, retainage_release = $2, notes = $3 WHERE id = $4",
        [b.periodTo, b.retainageRelease ?? 0, b.notes ?? null, draft.id],
      );
      await client.query("DELETE FROM project.pay_application_line WHERE pay_application_id = $1", [
        draft.id,
      ]);
      for (const l of b.lines)
        if (l.workThisPeriod > 0 || l.storedThisPeriod > 0)
          await client.query(
            "INSERT INTO project.pay_application_line (pay_application_id, sov_line_id, work_this_period, stored_this_period) VALUES ($1,$2,$3,$4)",
            [draft.id, l.sovLineId, l.workThisPeriod, l.storedThisPeriod],
          );
      return buildOverview(client, id);
    });
  });

  app.delete("/:id/aia/draft", write, async (req) => {
    const { id } = params.parse(req.params);
    return withActor(app.pool, req.memberId as number, async (client) => {
      await loadProject(client, id, true);
      const d = await loadDraft(client, id);
      if (!d) throw new HttpError(404, "Not Found", "There is no open application");
      await client.query("DELETE FROM project.pay_application WHERE id = $1", [d.id]);
      return buildOverview(client, id);
    });
  });

  // Turns the open application into a draft invoice. Posting it is a separate, existing step.
  app.post("/:id/aia/draft/bill", bill, async (req, reply) => {
    const { id } = params.parse(req.params);
    const out = await withActor(app.pool, req.memberId as number, async (client) => {
      const p = await loadProject(client, id, true);
      requireAia(p);
      if (p.status === "canceled")
        throw new HttpError(409, "Project canceled", "A canceled project cannot be billed");
      const draft = await loadDraft(client, id);
      if (!draft) throw new HttpError(404, "Not Found", "There is no open application to bill");
      const sov = await loadSov(client, id);
      const prior = await loadPrior(client, id, draft.app_no);
      const entered = new Map(
        draft.lines.map((l) => [
          Number(l.sov_line_id),
          { work: toCents(l.work), stored: toCents(l.stored) },
        ]),
      );
      const r = figures(
        sov,
        prior,
        entered,
        Number(draft.retainage_pct),
        toCents(draft.retainage_release),
      );
      if (r.errors.length > 0) throw new HttpError(422, "Cannot bill yet", r.errors.join("; "));
      if (r.thisPeriodCents === 0 && r.releaseCents === 0)
        throw new HttpError(
          422,
          "Nothing to bill",
          "Enter work completed or a retainage release first.",
        );
      const prof = await client.query<{
        tax_code_id: string | null;
        rate_pct: string | null;
        tax_exempt_id: string | null;
        terms_id: string | null;
        due_days: number | null;
        po_number: string | null;
      }>(
        `SELECT c.tax_code_id, tc.rate_pct::text, c.tax_exempt_id, c.billing_terms_id AS terms_id, bt.due_days,
                (SELECT po_number FROM project.project WHERE id = $2) AS po_number
           FROM crm.company c
           LEFT JOIN catalog.tax_code tc ON tc.id = c.tax_code_id
           LEFT JOIN catalog.billing_terms bt ON bt.id = c.billing_terms_id
          WHERE c.id = $1`,
        [p.company_id, id],
      );
      const c = prof.rows[0];
      const invoiceDate = today();
      type Line = {
        kind: "fee" | "adjustment";
        description: string;
        amount: string;
        fee: boolean;
        sovLine?: number;
      };
      const label = `${p.name}, application ${draft.app_no}`;
      const lines: Line[] = r.lines
        .filter((l) => l.thisPeriodCents > 0)
        .map((l) => ({
          kind: "fee" as const,
          description: `${label}: ${l.description}`,
          amount: fromCents(l.thisPeriodCents),
          fee: true,
        }));
      if (r.retainageChangeCents > 0)
        lines.push({
          kind: "adjustment",
          description: `${label}: retainage withheld (${draft.retainage_pct}%)`,
          amount: fromCents(-r.retainageChangeCents),
          fee: false,
        });
      if (r.retainageChangeCents < 0)
        lines.push({
          kind: "adjustment",
          description: `${label}: retainage released`,
          amount: fromCents(-r.retainageChangeCents),
          fee: false,
        });
      const exempt = c?.tax_exempt_id != null && c.tax_exempt_id.trim() !== "";
      const totals = invoiceTotals(
        lines.map((l) => ({ amount: l.amount, taxable: false })),
        c?.rate_pct ?? "0",
        exempt,
      );
      const inv = await client.query<{ id: string }>(
        `INSERT INTO billing.invoice
           (company_id, status, invoice_date, due_date, billing_terms_id, tax_code_id, tax_rate_pct, tax_exempt,
            subtotal, tax_total, total, po_number, notes)
         VALUES ($1,'draft',$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING id`,
        [
          p.company_id,
          invoiceDate,
          dueDate(invoiceDate, c?.due_days ?? null),
          c?.terms_id ?? null,
          c?.tax_code_id ?? null,
          c?.rate_pct ?? "0",
          exempt,
          totals.subtotal,
          totals.tax,
          totals.total,
          c?.po_number ?? null,
          `AIA application ${draft.app_no} through ${draft.period_to}`,
        ],
      );
      const invoiceId = Number(inv.rows[0]?.id);
      let n = 0;
      for (const l of lines) {
        n += 1;
        await client.query(
          `INSERT INTO billing.invoice_line
             (invoice_id, line_no, kind, description, quantity, unit_price, amount, taxable, project_id, project_fee)
           VALUES ($1,$2,$3,$4,1,$5,$5,false,$6,$7)`,
          [invoiceId, n, l.kind, l.description, l.amount, id, l.fee],
        );
      }
      await client.query(
        `UPDATE project.pay_application
            SET status = 'billed', invoice_id = $1, gross_to_date = $2, retainage_held = $3, current_due = $4, billed_at = now()
          WHERE id = $5`,
        [
          invoiceId,
          fromCents(r.grossToDateCents),
          fromCents(r.retainageHeldCents),
          fromCents(r.currentDueCents),
          draft.id,
        ],
      );
      return { invoiceId, ...(await buildOverview(client, id)) };
    });
    return reply.status(201).send(out);
  });
  app.get("/:id/aia/applications/:appId/pdf", read, async (req, reply) => {
    const { id, appId } = z.object({ id: idSchema, appId: idSchema }).parse(req.params);
    const p = await loadProject(app.pool, id);
    const a = await app.pool.query<{
      id: string;
      app_no: number;
      period_to: string;
      retainage_pct: string;
      retainage_release: string;
      notes: string | null;
      invoice_number: string | null;
    }>(
      `SELECT a.id, a.app_no, to_char(a.period_to, 'YYYY-MM-DD') AS period_to, a.retainage_pct::text,
              a.retainage_release::text, a.notes, i.invoice_number::text
         FROM project.pay_application a JOIN billing.invoice i ON i.id = a.invoice_id
        WHERE a.id = $1 AND a.project_id = $2 AND a.status = 'billed'`,
      [appId, id],
    );
    const row = a.rows[0];
    if (!row)
      throw new HttpError(404, "Not Found", "No billed application with that id on this project");
    const sov = await loadSov(app.pool, id);
    const prior = await loadPrior(app.pool, id, row.app_no);
    const ls = await app.pool.query<{ sov_line_id: string; work: string; stored: string }>(
      "SELECT sov_line_id, work_this_period::text AS work, stored_this_period::text AS stored FROM project.pay_application_line WHERE pay_application_id = $1",
      [row.id],
    );
    const entered = new Map<number, { work: number; stored: number }>();
    for (const l of ls.rows)
      entered.set(Number(l.sov_line_id), { work: toCents(l.work), stored: toCents(l.stored) });
    const r = present(
      figures(sov, prior, entered, Number(row.retainage_pct), toCents(row.retainage_release)),
    );
    const cert = await app.pool.query<{ s: string }>(
      `SELECT COALESCE(sum(a.current_due), 0)::text AS s
         FROM project.pay_application a JOIN billing.invoice i ON i.id = a.invoice_id
        WHERE a.project_id = $1 AND a.status = 'billed' AND i.status <> 'void' AND a.app_no < $2`,
      [id, row.app_no],
    );
    const co = await app.pool.query<{ name: string }>(
      "SELECT name FROM crm.company WHERE id = $1",
      [p.company_id],
    );
    const coSum = await app.pool.query<{ s: string }>(
      "SELECT COALESCE(sum(amount), 0)::text AS s FROM project.change_order WHERE project_id = $1",
      [id],
    );
    const netChange = toCents(coSum.rows[0]?.s ?? "0");
    const lineNoById = new Map(sov.map((s) => [s.id, s.lineNo]));
    const pdf = await renderAiaPdf({
      seller: sellerFromEnv(),
      customerName: co.rows[0]?.name ?? "",
      projectName: p.name,
      appNo: row.app_no,
      periodTo: row.period_to,
      invoiceNumber: row.invoice_number === null ? null : Number(row.invoice_number),
      originalContract: fromCents(toCents(p.billing_amount ?? "0") - netChange),
      netChangeOrders: fromCents(netChange),
      contractSum: fromCents(sov.reduce((s, l) => s + l.scheduledCents, 0)),
      retainagePct: row.retainage_pct,
      lines: r.lines.map((l) => ({
        lineNo: lineNoById.get(l.sovLineId) ?? 0,
        description: l.description,
        scheduledValue: l.scheduledValue,
        previouslyBilled: l.previouslyBilled,
        thisPeriod: l.work,
        stored: l.stored,
        completedToDate: l.completedToDate,
        percentComplete: l.percentComplete,
        balanceToFinish: l.balanceToFinish,
      })),
      grossToDate: r.grossToDate,
      retainageHeld: r.retainageHeld,
      retainageReleased: r.retainageReleased,
      previousCertificates: cert.rows[0]?.s ?? "0",
      currentDue: r.currentDue,
      notes: row.notes,
    });
    return reply
      .header("content-type", "application/pdf")
      .header("content-disposition", `inline; filename="aia-application-${row.app_no}.pdf"`)
      .send(pdf);
  });
};
