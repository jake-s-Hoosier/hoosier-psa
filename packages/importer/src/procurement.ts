import type pg from "pg";
import { clean, num as rawNum, sane } from "./mappings.js";

const num = (v: unknown): number => rawNum(v) ?? 0;
import type { ImportReport } from "./report.js";

type Id = number;

interface PoRow {
  id: number;
  po_number: string | null;
  po_date: string | null;
  vendor_id: number | null;
  status: string | null;
  shipping_total: string | null;
  tracking_number: string | null;
  closed_flag: boolean | null;
  date_closed: string | null;
  last_updated: string | null;
}

interface LineRow {
  id: number;
  purchase_order_id: number;
  line_number: number | null;
  product_id: number | null;
  description: string | null;
  quantity: string | null;
  unit_cost: string | null;
  received_quantity: string | null;
  canceled_flag: boolean | null;
}

export type PoStatus = "draft" | "ordered" | "partial" | "received" | "closed" | "canceled";

/**
 * ConnectWise status text plus what actually arrived, as a PSA status. "Closed" in CW does not say whether
 * the goods came in: all received is "received", otherwise "closed short". An order CW still has open stays
 * open here (ordered, or partly received), so open lists match CW.
 */
export function mapPoStatus(
  cwStatus: string | null,
  closedFlag: boolean,
  ordered: number,
  received: number,
): PoStatus {
  const s = (cwStatus ?? "").toLowerCase();
  const allIn = ordered > 0 && received >= ordered;
  if (closedFlag || s.includes("closed")) return allIn ? "received" : "closed";
  if (s.includes("cancel")) return "canceled";
  if (s === "new" || s.includes("pending")) return "draft";
  // Still open in CW stays open here, even when every line has arrived: it has not been closed out yet.
  return received > 0 ? "partial" : "ordered";
}

/**
 * Purchase orders, their lines and what has been received. Ids are preserved (ADR 0003). Vendors must already
 * be imported companies. Projects come from CW's PO-to-project mapping (highest confidence per PO), only when
 * that project was imported. Arrivals become one receipt per PO ("Imported from CW"), so received quantities
 * and open value read the same as in CW. Lines are linked to the imported catalog product.
 */
export async function importPurchaseOrders(
  src: pg.Pool,
  db: pg.PoolClient,
  report: ImportReport,
  ctx: { companies: Map<number, Id>; products: Map<number, Id> },
): Promise<void> {
  const projectIds = new Set(
    (await db.query<{ id: string }>("SELECT id FROM project.project")).rows.map((r) =>
      Number(r.id),
    ),
  );
  const mapping = new Map<number, number>();
  const m = await src.query<{ po_id: number; project_id: number }>(
    `SELECT DISTINCT ON (po_id) po_id, project_id FROM production.po_project_mapping
      WHERE project_id IS NOT NULL ORDER BY po_id, confidence_score DESC NULLS LAST, id`,
  );
  for (const r of m.rows) mapping.set(r.po_id, r.project_id);

  const lines = await src.query<LineRow>(
    `SELECT id, purchase_order_id, line_number, product_id, description, quantity::text, unit_cost::text,
            received_quantity::text, canceled_flag
       FROM production.purchase_order_line_items ORDER BY purchase_order_id, line_number NULLS LAST, id`,
  );
  const byPo = new Map<number, LineRow[]>();
  for (const l of lines.rows) {
    const list = byPo.get(l.purchase_order_id);
    if (list) list.push(l);
    else byPo.set(l.purchase_order_id, [l]);
  }

  const pos = await src.query<PoRow>(
    `SELECT id, po_number, po_date::text, vendor_id, status, shipping_total::text, tracking_number,
            closed_flag, date_closed::text, last_updated::date::text AS last_updated
       FROM production.purchase_orders ORDER BY id`,
  );
  const c = report.count("purchase orders");
  const cl = report.count("purchase order lines");
  const seenNumbers = new Set<string>();

  for (const p of pos.rows) {
    c.read += 1;
    const vendorId = p.vendor_id === null ? undefined : ctx.companies.get(p.vendor_id);
    if (!vendorId) {
      c.skipped += 1;
      report.except("purchase orders", p.id, "skipped: vendor company not imported");
      continue;
    }
    const poLines = (byPo.get(p.id) ?? []).filter((l) => {
      cl.read += 1;
      if (l.canceled_flag) {
        report.tally("purchase order lines", "canceled line left out");
        cl.skipped += 1;
        return false;
      }
      if (!(num(l.quantity) > 0)) {
        report.tally("purchase order lines", "no quantity; left out");
        cl.skipped += 1;
        return false;
      }
      return true;
    });
    const ordered = poLines.reduce((s, l) => s + num(l.quantity), 0);
    const received = poLines.reduce(
      (s, l) => s + Math.min(num(l.received_quantity), num(l.quantity)),
      0,
    );
    const status = mapPoStatus(p.status, p.closed_flag === true, ordered, received);
    const orderedOn = sane(p.po_date) ?? sane(p.last_updated);
    if (status !== "draft" && status !== "canceled" && !orderedOn) {
      c.skipped += 1;
      report.except("purchase orders", p.id, "skipped: no order date");
      continue;
    }
    if (!sane(p.po_date) && orderedOn)
      report.tally("purchase orders", "no order date; last update date used");

    let number = (clean(p.po_number) ?? `CW-${p.id}`).slice(0, 60);
    if (seenNumbers.has(number)) {
      report.tally("purchase orders", "duplicate PO number; CW id added to tell them apart");
      number = `${number} (CW ${p.id})`;
    }
    seenNumbers.add(number);

    const projectId = mapping.get(p.id);
    const useProject = projectId !== undefined && projectIds.has(projectId) ? projectId : null;
    if (projectId !== undefined && useProject === null)
      report.tally("purchase orders", "linked project was not imported; project link left empty");
    const tracking = clean(p.tracking_number);

    await db.query(
      `INSERT INTO procurement.purchase_order
         (id, po_number, vendor_company_id, status, project_id, vendor_reference, ordered_at,
          shipping_cost, notes)
       OVERRIDING SYSTEM VALUE
       VALUES ($1::int,$2,$3,$4,$5,NULL,
               CASE WHEN $4 IN ('draft','canceled') THEN NULL
                    ELSE ($6::date)::timestamp AT TIME ZONE 'America/Indiana/Indianapolis' END,
               $7,$8)
       ON CONFLICT (id) DO UPDATE
         SET po_number = EXCLUDED.po_number, vendor_company_id = EXCLUDED.vendor_company_id,
             status = EXCLUDED.status, project_id = EXCLUDED.project_id,
             ordered_at = EXCLUDED.ordered_at, shipping_cost = EXCLUDED.shipping_cost,
             notes = EXCLUDED.notes`,
      [
        p.id,
        number,
        vendorId,
        status,
        useProject,
        orderedOn,
        Math.max(0, num(p.shipping_total)),
        tracking ? `Tracking: ${tracking}` : null,
      ],
    );
    c.written += 1;

    // Lines, then one receipt covering what CW says arrived.
    await db.query(
      "DELETE FROM procurement.receipt WHERE po_id = $1 AND reference = 'Imported from CW'",
      [p.id],
    );
    const arrived: Array<{ lineId: number; qty: number }> = [];
    let n = 0;
    for (const l of poLines) {
      n += 1;
      const qty = num(l.quantity);
      const got = num(l.received_quantity);
      if (got > qty)
        report.tally(
          "purchase order lines",
          "received more than ordered; capped at the ordered quantity",
        );
      const productId = l.product_id === null ? null : (ctx.products.get(l.product_id) ?? null);
      if (productId === null)
        report.tally("purchase order lines", "no matching catalog product; left unlinked");
      await db.query(
        `INSERT INTO procurement.purchase_order_line
           (id, po_id, description, quantity, unit_cost, sort_order, product_id)
         OVERRIDING SYSTEM VALUE
         VALUES ($1::int,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (id) DO UPDATE
           SET description = EXCLUDED.description, quantity = EXCLUDED.quantity,
               unit_cost = EXCLUDED.unit_cost, sort_order = EXCLUDED.sort_order,
               product_id = COALESCE(EXCLUDED.product_id, procurement.purchase_order_line.product_id)`,
        [
          l.id,
          p.id,
          (clean(l.description) ?? "(no description)").slice(0, 500),
          qty,
          Math.max(0, num(l.unit_cost)),
          l.line_number ?? n,
          productId,
        ],
      );
      cl.written += 1;
      if (got > 0) arrived.push({ lineId: l.id, qty: Math.min(got, qty) });
    }
    if (arrived.length > 0) {
      const when = sane(p.date_closed) ?? orderedOn ?? sane(p.last_updated) ?? "2000-01-01";
      const r = await db.query<{ id: string }>(
        `INSERT INTO procurement.receipt (po_id, received_on, reference)
         VALUES ($1,$2::date,'Imported from CW') RETURNING id`,
        [p.id, when],
      );
      for (const a of arrived) {
        await db.query(
          "INSERT INTO procurement.receipt_line (receipt_id, po_line_id, quantity) VALUES ($1,$2,$3)",
          [Number(r.rows[0]?.id), a.lineId, a.qty],
        );
      }
    }
  }
}
