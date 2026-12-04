import type pg from "pg";
import { clean, num } from "./mappings.js";
import type { ImportReport } from "./report.js";

type Id = number;

interface ItemRow {
  id: number;
  identifier: string | null;
  description: string | null;
  inactive_flag: boolean | null;
  product_class: string | null;
  serialized_flag: boolean | null;
  phase_product_flag: boolean | null;
  unit_of_measure_name: string | null;
  min_stock_level: string | null;
  reorder_level: string | null;
  price: string | null;
  cost: string | null;
  price_attribute: string | null;
  taxable_flag: boolean | null;
  drop_ship_flag: boolean | null;
  special_order_flag: boolean | null;
  customer_description: string | null;
  manufacturer_name: string | null;
  manufacturer_part_number: string | null;
  vendor_id: number | null;
  vendor_sku: string | null;
  notes: string | null;
  category_id: number | null;
  category_name: string | null;
  subcategory_id: number | null;
  subcategory_name: string | null;
}

const KINDS: Record<string, string> = {
  Inventory: "inventory",
  NonInventory: "non_inventory",
  Service: "service",
  Agreement: "agreement",
  Bundle: "bundle",
};

const PRICE_METHODS: Record<string, string> = {
  FixedFee: "fixed_fee",
  TimeAndMaterials: "time_and_materials",
  NotToExceed: "not_to_exceed",
};

/** Find or create a category (or a subcategory under `parentId`), keyed on its CW id. */
async function upsertCategory(
  db: pg.PoolClient,
  column: "legacy_cw_category_id" | "legacy_cw_subcategory_id",
  cwId: number,
  name: string,
  parentId: Id | null,
): Promise<Id> {
  // A category typed in by hand with the same name in the same place is adopted, not duplicated.
  await db.query(
    `UPDATE catalog.product_category SET ${column} = $1
      WHERE ${column} IS NULL AND name = $2 AND parent_id IS NOT DISTINCT FROM $3::bigint
        AND NOT EXISTS (SELECT 1 FROM catalog.product_category WHERE ${column} = $1)`,
    [cwId, name, parentId],
  );
  const r = await db.query<{ id: string }>(
    `INSERT INTO catalog.product_category (name, parent_id, ${column}) VALUES ($1,$2,$3)
     ON CONFLICT (${column}) DO UPDATE SET name = EXCLUDED.name, parent_id = EXCLUDED.parent_id
     RETURNING id`,
    [name, parentId, cwId],
  );
  return Number(r.rows[0]?.id);
}

/**
 * The whole CW product catalog, inactive items included (old purchase orders and agreements use them).
 * Returns CW catalog id to PSA product id, so agreement and purchase order lines can be linked.
 * Until go-live CW is the master, so a re-import overwrites these fields. The QuickBooks item name and
 * the recurring flag on non-agreement items are PSA-only and are never overwritten.
 */
export async function importProducts(
  src: pg.Pool,
  db: pg.PoolClient,
  report: ImportReport,
  ctx: { companies: Map<number, Id> },
): Promise<Map<number, Id>> {
  const { rows } = await src.query<ItemRow>(
    `SELECT id, identifier, description, inactive_flag, product_class, serialized_flag, phase_product_flag,
            unit_of_measure_name, min_stock_level::text, reorder_level::text, price::text, cost::text,
            price_attribute, taxable_flag, drop_ship_flag, special_order_flag, customer_description,
            manufacturer_name, manufacturer_part_number, vendor_id, vendor_sku, notes,
            category_id, category_name, subcategory_id, subcategory_name
       FROM production.catalog_items ORDER BY id`,
  );
  const c = report.count("products");
  const products = new Map<number, Id>();
  const categories = new Map<number, Id>();
  const subcategories = new Map<number, Id>();
  const seen = new Set<string>();

  for (const p of rows) {
    c.read += 1;
    let identifier = clean(p.identifier) ?? `CW-${p.id}`;
    if (!clean(p.identifier)) report.tally("products", "no identifier; CW id used");
    if (seen.has(identifier.toLowerCase())) {
      report.tally("products", "duplicate identifier; CW id added to tell them apart");
      identifier = `${identifier} (CW ${p.id})`;
    }
    seen.add(identifier.toLowerCase());

    let categoryId: Id | null = null;
    const categoryName = clean(p.category_name);
    if (p.category_id !== null && categoryName) {
      let parent = categories.get(p.category_id);
      if (parent === undefined) {
        parent = await upsertCategory(
          db,
          "legacy_cw_category_id",
          p.category_id,
          categoryName,
          null,
        );
        categories.set(p.category_id, parent);
      }
      categoryId = parent;
      const subName = clean(p.subcategory_name);
      if (p.subcategory_id !== null && subName) {
        let sub = subcategories.get(p.subcategory_id);
        if (sub === undefined) {
          sub = await upsertCategory(
            db,
            "legacy_cw_subcategory_id",
            p.subcategory_id,
            subName,
            parent,
          );
          subcategories.set(p.subcategory_id, sub);
        }
        categoryId = sub;
      }
    }

    let kind = KINDS[p.product_class ?? ""];
    if (!kind) {
      kind = "non_inventory";
      report.tally("products", "unrecognised product class; treated as non-inventory");
    }
    const vendorId = p.vendor_id === null ? null : (ctx.companies.get(p.vendor_id) ?? null);
    if (p.vendor_id !== null && vendorId === null)
      report.tally("products", "vendor company not imported; vendor left empty");
    let price = num(p.price) ?? 0;
    let cost = num(p.cost) ?? 0;
    if (price < 0 || cost < 0) {
      price = Math.max(0, price);
      cost = Math.max(0, cost);
      report.tally("products", "negative price or cost; set to zero");
    }
    const stock = (v: string | null) => {
      const n = num(v);
      return n === null || n < 0 ? null : n;
    };

    // A product typed in by hand with the same identifier is adopted, not duplicated.
    await db.query(
      `UPDATE catalog.product SET legacy_cw_catalog_id = $1
        WHERE legacy_cw_catalog_id IS NULL AND identifier = $2
          AND NOT EXISTS (SELECT 1 FROM catalog.product WHERE legacy_cw_catalog_id = $1)`,
      [p.id, identifier],
    );
    const r = await db.query<{ id: string }>(
      `INSERT INTO catalog.product
         (identifier, description, category_id, kind, unit_price, unit_cost, unit_of_measure, is_taxable,
          is_recurring, is_active, vendor_company_id, manufacturer_part_number, manufacturer, vendor_sku,
          customer_description, notes, is_serialized, is_drop_ship, is_special_order, is_phase_product,
          min_stock_level, reorder_level, price_method, legacy_cw_catalog_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24)
       ON CONFLICT (legacy_cw_catalog_id) DO UPDATE SET
          identifier = EXCLUDED.identifier, description = EXCLUDED.description,
          category_id = EXCLUDED.category_id, kind = EXCLUDED.kind, unit_price = EXCLUDED.unit_price,
          unit_cost = EXCLUDED.unit_cost, unit_of_measure = EXCLUDED.unit_of_measure,
          is_taxable = EXCLUDED.is_taxable, is_active = EXCLUDED.is_active,
          vendor_company_id = EXCLUDED.vendor_company_id,
          manufacturer_part_number = EXCLUDED.manufacturer_part_number,
          manufacturer = EXCLUDED.manufacturer, vendor_sku = EXCLUDED.vendor_sku,
          customer_description = EXCLUDED.customer_description, notes = EXCLUDED.notes,
          is_serialized = EXCLUDED.is_serialized, is_drop_ship = EXCLUDED.is_drop_ship,
          is_special_order = EXCLUDED.is_special_order, is_phase_product = EXCLUDED.is_phase_product,
          min_stock_level = EXCLUDED.min_stock_level, reorder_level = EXCLUDED.reorder_level,
          price_method = EXCLUDED.price_method
       RETURNING id`,
      [
        identifier,
        clean(p.description) ?? identifier,
        categoryId,
        kind,
        price,
        cost,
        clean(p.unit_of_measure_name) ?? "Each",
        p.taxable_flag === true,
        kind === "agreement",
        p.inactive_flag !== true,
        vendorId,
        clean(p.manufacturer_part_number),
        clean(p.manufacturer_name),
        clean(p.vendor_sku),
        clean(p.customer_description),
        clean(p.notes),
        p.serialized_flag === true,
        p.drop_ship_flag === true,
        p.special_order_flag === true,
        p.phase_product_flag === true,
        stock(p.min_stock_level),
        stock(p.reorder_level),
        PRICE_METHODS[p.price_attribute ?? ""] ?? null,
        p.id,
      ],
    );
    products.set(p.id, Number(r.rows[0]?.id));
    c.written += 1;
  }
  return products;
}
