import { withActor } from "@hoosier/db";
import { idSchema } from "@hoosier/shared";
import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";
import { HttpError } from "../errors.js";
import type { QbwcService, QbwcSettings } from "../qbwc/service.js";
import { qwcFile } from "../qbwc/soap.js";

export interface QbwcRuntime {
  service: QbwcService;
  settings: QbwcSettings;
  appUrl: string | undefined;
}

/** The Web Connector's own door. Not under /api/v1: it signs in with its own credential, not a person's session. */
export const qbwcEndpoint =
  (rt: QbwcRuntime | null): FastifyPluginAsync =>
  async (app) => {
    if (!rt) return;
    app.addContentTypeParser(
      ["text/xml", "application/soap+xml", "application/xml"],
      { parseAs: "string", bodyLimit: 20 * 1024 * 1024 },
      (_req, body, done) => done(null, body),
    );
    app.post("/qbwc", async (req, reply) => {
      const out = await rt.service.handle(typeof req.body === "string" ? req.body : "");
      return reply.type("text/xml; charset=utf-8").send(out);
    });
  };

// Stable identifiers so the Web Connector sees the same application each time the file is loaded.
const OWNER_ID = "6f5b5a3e-2c1d-4d8e-9a0b-7a1d3c9e4f10";
const FILE_ID = "b2c8d4e1-5f3a-4b7c-8d9e-0a1b2c3d4e5f";

const enqueueSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("preflight") }),
  z.object({ kind: z.literal("customer"), subjectId: idSchema }),
  z.object({ kind: z.literal("invoice"), subjectId: idSchema }),
]);

export const accountingRoutes =
  (rt: QbwcRuntime | null): FastifyPluginAsync =>
  async (app) => {
    const perm = { config: { perm: "accounting.export" } } as const;

    app.get("/qb/status", perm, async () => {
      const counts = await app.pool.query<{ status: string; n: string }>(
        "SELECT status, count(*) AS n FROM accounting.export_item GROUP BY status",
      );
      const last = await app.pool.query(
        `SELECT id, result, finished_at AS "finishedAt" FROM accounting.export_item
          WHERE kind = 'preflight' AND status = 'done' ORDER BY id DESC LIMIT 1`,
      );
      return {
        enabled: rt !== null,
        companyFile: rt?.settings.companyFile ?? null,
        userName: rt?.settings.userName ?? null,
        appUrl: rt?.appUrl ?? null,
        counts: Object.fromEntries(counts.rows.map((r) => [r.status, Number(r.n)])),
        lastCheck: last.rows[0] ?? null,
      };
    });

    /** The file to load into the QuickBooks Web Connector. The password is typed there, never stored in the file. */
    app.get("/qb/qwc", perm, async (_req, reply) => {
      if (!rt)
        throw new HttpError(
          409,
          "Not enabled",
          "The QuickBooks connection is not enabled in this environment",
        );
      if (!rt.appUrl)
        throw new HttpError(
          409,
          "No address",
          "Set QBWC_APP_URL first (the address the Web Connector calls)",
        );
      return reply
        .type("application/octet-stream")
        .header("content-disposition", 'attachment; filename="Hoosier-PSA-TEST.qwc"')
        .send(
          qwcFile({
            appName: "Hoosier PSA (TEST)",
            appUrl: rt.appUrl,
            userName: rt.settings.userName,
            ownerId: OWNER_ID,
            fileId: FILE_ID,
            everyMinutes: 5,
            description:
              "Sends test invoices from Hoosier PSA to the QuickBooks test company file.",
          }),
        );
    });

    app.get("/exports", perm, async () => {
      const r = await app.pool.query(
        `SELECT e.id, e.kind, e.subject_id AS "subjectId", e.status, e.step, e.adopted,
                e.qb_list_id AS "qbListId", e.qb_txn_id AS "qbTxnId",
                e.error_code AS "errorCode", e.error_message AS "errorMessage", e.attempts,
                e.created_at AS "createdAt", e.finished_at AS "finishedAt",
                CASE e.kind WHEN 'customer' THEN c.name
                            WHEN 'invoice' THEN 'Invoice ' || coalesce(i.invoice_number::text, '(draft)') || ' - ' || ic.name
                            ELSE 'QuickBooks check' END AS label
           FROM accounting.export_item e
           LEFT JOIN crm.company c ON e.kind = 'customer' AND c.id = e.subject_id
           LEFT JOIN billing.invoice i ON e.kind = 'invoice' AND i.id = e.subject_id
           LEFT JOIN crm.company ic ON ic.id = i.company_id
          ORDER BY e.id DESC LIMIT 100`,
      );
      return { items: r.rows };
    });

    app.post("/exports", perm, async (req, reply) => {
      if (!rt)
        throw new HttpError(
          409,
          "Not enabled",
          "The QuickBooks connection is not enabled in this environment",
        );
      const body = enqueueSchema.parse(req.body);
      const id = await withActor(app.pool, req.memberId as number, async (client) => {
        if (body.kind === "invoice") {
          const inv = await client.query<{ status: string; list_id: string | null }>(
            `SELECT i.status, c.qb_customer_list_id AS list_id FROM billing.invoice i
               JOIN crm.company c ON c.id = i.company_id WHERE i.id = $1`,
            [body.subjectId],
          );
          const row = inv.rows[0];
          if (!row) throw new HttpError(404, "Not found", "No such invoice");
          if (row.status === "draft")
            throw new HttpError(
              409,
              "Draft invoice",
              "Post the invoice before sending it to QuickBooks",
            );
          if (!row.list_id)
            throw new HttpError(
              409,
              "Customer not in QuickBooks",
              "Send the customer to QuickBooks first",
            );
        }
        if (body.kind === "customer") {
          const c = await client.query("SELECT 1 FROM crm.company WHERE id = $1", [body.subjectId]);
          if (c.rowCount === 0) throw new HttpError(404, "Not found", "No such company");
        }
        const subject = body.kind === "preflight" ? null : body.subjectId;
        const ins = await client.query<{ id: string }>(
          `INSERT INTO accounting.export_item (kind, subject_id, created_by) VALUES ($1, $2, $3)
             ON CONFLICT DO NOTHING RETURNING id::text`,
          [body.kind, subject, req.memberId],
        );
        if (!ins.rows[0])
          throw new HttpError(409, "Already queued", "That is already waiting to be sent");
        return Number(ins.rows[0].id);
      });
      return reply.status(201).send({ id });
    });

    app.post("/exports/:id/retry", perm, async (req) => {
      const { id } = z.object({ id: idSchema }).parse(req.params);
      const r = await app.pool.query(
        `UPDATE accounting.export_item SET status = 'pending', step = 'query', error_code = NULL,
                error_message = NULL, finished_at = NULL WHERE id = $1 AND status = 'error'`,
        [id],
      );
      if (r.rowCount === 0)
        throw new HttpError(409, "Cannot retry", "Only an item that failed can be retried");
      return { id };
    });
  };
