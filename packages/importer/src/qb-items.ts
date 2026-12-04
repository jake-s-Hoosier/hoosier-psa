import type pg from "pg";
import { clean } from "./mappings.js";
import type { ImportReport } from "./report.js";

/** QuickBooks item types that can sit on an invoice line (not groups, subtotals or sales tax). */
const LINE_ITEM_TYPES = ["ItemService", "ItemNonInventory", "ItemInventory", "ItemOtherCharge"];

/** One CSV record to fields; handles quoted fields with commas, doubled quotes and line breaks. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  const s = text.replace(/^﻿/, "");
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quoted) {
      if (ch === '"' && s[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n") {
      row.push(field.replace(/\r$/, ""));
      rows.push(row);
      row = [];
      field = "";
    } else field += ch;
  }
  if (field !== "" || row.length > 0) {
    row.push(field.replace(/\r$/, ""));
    rows.push(row);
  }
  return rows;
}

/**
 * The hand-reviewed mapping file: a CSV with "CW id" and "QuickBooks item" columns (other columns are
 * ignored). Rows with an empty item are not decisions yet and are left out.
 */
export function parseQbItemMap(text: string): Map<number, string> {
  const [header, ...rows] = parseCsv(text);
  const col = (name: string) =>
    (header ?? []).findIndex((h) => h.trim().toLowerCase() === name.toLowerCase());
  const idCol = col("CW id");
  const itemCol = col("QuickBooks item");
  if (idCol < 0 || itemCol < 0)
    throw new Error('The QuickBooks item map needs "CW id" and "QuickBooks item" columns');
  const map = new Map<number, string>();
  for (const r of rows) {
    const item = clean(r[itemCol]);
    const id = Number(r[idCol]);
    if (item && Number.isInteger(id) && id > 0) map.set(id, item);
  }
  return map;
}

/**
 * Give each product its QuickBooks item name, which invoice export needs.
 * 1. A product with no name yet takes the active QuickBooks item whose full name equals its identifier
 *    (ignoring case). This is how ConnectWise's invoices name their items.
 * 2. Hand decisions from the reviewed mapping file then replace whatever is there. They only apply when
 *    the named item is active in QuickBooks; otherwise they are reported.
 */
export async function matchQuickBooksItems(
  src: pg.Pool,
  db: pg.PoolClient,
  report: ImportReport,
  overrides: Map<number, string> = new Map(),
): Promise<void> {
  const { rows } = await src.query<{ full_name: string }>(
    `SELECT "FullName" AS full_name FROM production.qb_items
      WHERE "IsActive" AND "Type" = ANY($1::text[]) AND "FullName" IS NOT NULL`,
    [LINE_ITEM_TYPES],
  );
  const items = new Map(rows.map((r) => [r.full_name.trim().toLowerCase(), r.full_name]));

  await db.query(
    `UPDATE catalog.product p SET qb_item_full_name = q.name
       FROM unnest($1::text[]) AS q(name)
      WHERE p.qb_item_full_name IS NULL AND p.legacy_cw_catalog_id IS NOT NULL
        AND p.identifier = btrim(q.name)::citext`,
    [[...items.values()]],
  );

  for (const [cwId, wanted] of overrides) {
    const name = items.get(wanted.toLowerCase());
    if (!name) {
      report.except(
        "QuickBooks items",
        cwId,
        "mapping file names an item not active in QuickBooks",
      );
      continue;
    }
    const r = await db.query(
      "UPDATE catalog.product SET qb_item_full_name = $2 WHERE legacy_cw_catalog_id = $1",
      [cwId, name],
    );
    if (r.rowCount === 0)
      report.except("QuickBooks items", cwId, "mapping file names an unknown CW catalog id");
  }

  const c = report.count("QuickBooks item names (active products)");
  const t = await db.query<{ total: number; named: number }>(
    `SELECT count(*)::int AS total, count(qb_item_full_name)::int AS named
       FROM catalog.product WHERE is_active AND legacy_cw_catalog_id IS NOT NULL`,
  );
  c.read = t.rows[0]?.total ?? 0;
  c.written = t.rows[0]?.named ?? 0;
  c.skipped = c.read - c.written;
}
