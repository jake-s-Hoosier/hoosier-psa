import type { FastifyPluginAsync } from "fastify";
import { z } from "zod";

/**
 * Audit history of one record and the things that belong to it. The database already records every insert,
 * update and delete of these tables (sys.audit_log); this only reads it back. `children` are the tables whose
 * rows belong to the record, linked by the named column.
 */
interface Entity {
  table: string;
  children: Array<{ table: string; fk: string; label: string }>;
}

export const AUDIT_ENTITIES: Record<string, Entity> = {
  product: { table: "catalog.product", children: [] },
  company: {
    table: "crm.company",
    children: [
      { table: "crm.site", fk: "company_id", label: "Site" },
      { table: "crm.contact", fk: "company_id", label: "Contact" },
      { table: "crm.company_note", fk: "company_id", label: "Note" },
      { table: "billing.agreement", fk: "company_id", label: "Agreement" },
    ],
  },
  ticket: {
    table: "service.ticket",
    children: [
      { table: "service.ticket_note", fk: "ticket_id", label: "Note" },
      { table: "service.ticket_charge", fk: "ticket_id", label: "Charge" },
      { table: "service.ticket_attachment", fk: "ticket_id", label: "Attachment" },
      { table: "timekeeping.time_entry", fk: "ticket_id", label: "Time entry" },
      { table: "dispatch.schedule_entry", fk: "ticket_id", label: "Schedule entry" },
    ],
  },
  project: {
    table: "project.project",
    children: [{ table: "project.phase", fk: "project_id", label: "Phase" }],
  },
  opportunity: {
    table: "sales.opportunity",
    children: [
      { table: "sales.activity", fk: "opportunity_id", label: "Activity" },
      { table: "sales.sales_order", fk: "opportunity_id", label: "Order" },
    ],
  },
  order: {
    table: "sales.sales_order",
    children: [{ table: "sales.sales_order_line", fk: "order_id", label: "Order line" }],
  },
  purchaseOrder: {
    table: "procurement.purchase_order",
    children: [
      { table: "procurement.purchase_order_line", fk: "po_id", label: "PO line" },
      { table: "procurement.receipt", fk: "po_id", label: "Receipt" },
    ],
  },
  agreement: {
    table: "billing.agreement",
    children: [{ table: "billing.agreement_addition", fk: "agreement_id", label: "Addition" }],
  },
  invoice: {
    table: "billing.invoice",
    children: [{ table: "billing.invoice_line", fk: "invoice_id", label: "Line" }],
  },
};

/** Columns that say what a row is, in the order worth showing. */
const LABEL_KEYS = [
  "name",
  "summary",
  "description",
  "subject",
  "first_name",
  "identifier",
  "po_number",
];

interface AuditRow {
  id: string;
  occurred_at: Date;
  member: string | null;
  table_name: string;
  row_pk: string;
  action: "INSERT" | "UPDATE" | "DELETE";
  old_row: Record<string, unknown> | null;
  new_row: Record<string, unknown> | null;
  changed: string[] | null;
}

const show = (v: unknown): string | null =>
  v === null || v === undefined ? null : typeof v === "object" ? JSON.stringify(v) : String(v);

const labelOf = (row: Record<string, unknown> | null): string | null => {
  if (!row) return null;
  for (const k of LABEL_KEYS) {
    const v = row[k];
    if (typeof v === "string" && v.trim()) return v.length > 80 ? `${v.slice(0, 80)}…` : v;
  }
  return null;
};

export const auditRoutes: FastifyPluginAsync = async (app) => {
  app.get<{ Params: { entity: string; id: string } }>(
    "/:entity/:id",
    { config: { perm: "system.audit.read" } },
    async (req, reply) => {
      const entity = AUDIT_ENTITIES[req.params.entity];
      if (!entity) return reply.code(404).send({ title: "Unknown record type" });
      const id = z.coerce.number().int().positive().parse(req.params.id);
      const { limit, offset } = z
        .object({
          limit: z.coerce.number().int().min(1).max(500).default(200),
          offset: z.coerce.number().int().min(0).default(0),
        })
        .parse(req.query);

      // Children that exist now, plus ones since deleted (found through the copy kept in the audit row).
      const parts: string[] = ["(a.table_name = $1 AND a.row_pk = $2::bigint::text)"];
      const params: unknown[] = [entity.table, String(id)];
      for (const c of entity.children) {
        const t = params.push(c.table);
        parts.push(
          `(a.table_name = $${t} AND (a.row_pk IN (SELECT id::text FROM ${c.table} WHERE ${c.fk} = $2::bigint)
              OR (a.action = 'DELETE' AND a.old_row ->> '${c.fk}' = $2::bigint::text)))`,
        );
      }
      const lim = params.push(limit);
      const off = params.push(offset);
      const { rows } = await app.pool.query<AuditRow>(
        `SELECT a.id, a.occurred_at, a.table_name, a.row_pk, a.action, a.old_row, a.new_row, a.changed,
                NULLIF(trim(concat(m.first_name, ' ', m.last_name)), '') AS member
           FROM sys.audit_log a
           LEFT JOIN iam.member m ON m.id = a.member_id
          WHERE ${parts.join(" OR ")}
          ORDER BY a.occurred_at DESC, a.id DESC
          LIMIT $${lim} OFFSET $${off}`,
        params,
      );

      // Cost stays hidden in history too.
      const hidden = req.permissions.has("catalog.cost.read") ? null : "unit_cost";
      const labels = new Map(entity.children.map((c) => [c.table, c.label]));
      return {
        items: rows.map((r) => ({
          id: Number(r.id),
          at: r.occurred_at.toISOString(),
          by: r.member,
          what: labels.get(r.table_name) ?? "Record",
          rowId: r.row_pk,
          action: r.action,
          label: labelOf(r.new_row ?? r.old_row),
          changes:
            r.action === "UPDATE"
              ? (r.changed ?? [])
                  .filter((col) => !(r.table_name === "catalog.product" && col === hidden))
                  .map((col) => ({
                    field: col,
                    from: show(r.old_row?.[col]),
                    to: show(r.new_row?.[col]),
                  }))
              : [],
        })),
      };
    },
  );
};
