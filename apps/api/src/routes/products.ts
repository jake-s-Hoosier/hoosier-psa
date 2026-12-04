import { withActor } from "@hoosier/db";
import {
  type Product,
  type ProductKind,
  idSchema,
  productCreateSchema,
  productListQuerySchema,
  productUpdateSchema,
} from "@hoosier/shared";
import type { FastifyPluginAsync, FastifyRequest } from "fastify";
import { z } from "zod";
import { HttpError } from "../errors.js";
import { orderBy } from "../sorting.js";

interface ProductRow {
  id: string;
  identifier: string;
  description: string;
  kind: ProductKind;
  category_id: string | null;
  category: string | null;
  unit_price: string;
  unit_cost: string;
  unit_of_measure: string;
  is_taxable: boolean;
  is_recurring: boolean;
  is_active: boolean;
  is_serialized: boolean;
  is_drop_ship: boolean;
  is_special_order: boolean;
  vendor_company_id: string | null;
  vendor: string | null;
  manufacturer: string | null;
  manufacturer_part_number: string | null;
  vendor_sku: string | null;
  customer_description: string | null;
  notes: string | null;
  qb_item_full_name: string | null;
  legacy_cw_catalog_id: number | null;
  updated_at: Date;
}

const CATEGORY_NAME =
  "CASE WHEN pc.id IS NULL THEN c.name::text ELSE pc.name || ' / ' || c.name END";

const FROM = `
    FROM catalog.product p
    LEFT JOIN catalog.product_category c ON c.id = p.category_id
    LEFT JOIN catalog.product_category pc ON pc.id = c.parent_id
    LEFT JOIN crm.company v ON v.id = p.vendor_company_id`;

const SELECT_PRODUCT = `SELECT p.*, p.identifier::text AS identifier, ${CATEGORY_NAME} AS category,
  v.name::text AS vendor ${FROM}`;

export const PRODUCT_SORT = {
  identifier: "p.identifier",
  description: "lower(p.description)",
  kind: "p.kind",
  category: `lower(${CATEGORY_NAME})`,
  vendor: "lower(v.name::text)",
  manufacturer: "lower(p.manufacturer)",
  manufacturerPartNumber: "lower(p.manufacturer_part_number)",
  unitPrice: "p.unit_price",
  unitCost: "p.unit_cost",
  qbItemFullName: "lower(p.qb_item_full_name)",
  updatedAt: "p.updated_at",
};

/** Request field to column; only these can ever be written. */
const COLUMNS: Record<string, string> = {
  identifier: "identifier",
  description: "description",
  kind: "kind",
  categoryId: "category_id",
  unitPrice: "unit_price",
  unitCost: "unit_cost",
  unitOfMeasure: "unit_of_measure",
  isTaxable: "is_taxable",
  isRecurring: "is_recurring",
  isActive: "is_active",
  isSerialized: "is_serialized",
  isDropShip: "is_drop_ship",
  isSpecialOrder: "is_special_order",
  vendorCompanyId: "vendor_company_id",
  manufacturer: "manufacturer",
  manufacturerPartNumber: "manufacturer_part_number",
  vendorSku: "vendor_sku",
  customerDescription: "customer_description",
  notes: "notes",
  qbItemFullName: "qb_item_full_name",
};

const seesCost = (req: FastifyRequest) => req.permissions.has("catalog.cost.read");

function toProduct(r: ProductRow, withCost: boolean): Product {
  return {
    id: Number(r.id),
    identifier: r.identifier,
    description: r.description,
    kind: r.kind,
    categoryId: r.category_id === null ? null : Number(r.category_id),
    category: r.category,
    unitPrice: Number(r.unit_price),
    ...(withCost ? { unitCost: Number(r.unit_cost) } : {}),
    unitOfMeasure: r.unit_of_measure,
    isTaxable: r.is_taxable,
    isRecurring: r.is_recurring,
    isActive: r.is_active,
    isSerialized: r.is_serialized,
    isDropShip: r.is_drop_ship,
    isSpecialOrder: r.is_special_order,
    vendorCompanyId: r.vendor_company_id === null ? null : Number(r.vendor_company_id),
    vendor: r.vendor,
    manufacturer: r.manufacturer,
    manufacturerPartNumber: r.manufacturer_part_number,
    vendorSku: r.vendor_sku,
    customerDescription: r.customer_description,
    notes: r.notes,
    qbItemFullName: r.qb_item_full_name,
    fromConnectWise: r.legacy_cw_catalog_id !== null,
    updatedAt: r.updated_at.toISOString(),
  };
}

/** Columns and values to write, refusing a cost from someone who may not see it. */
function changes(req: FastifyRequest, body: Record<string, unknown>) {
  if (body.unitCost !== undefined && !seesCost(req))
    throw new HttpError(403, "Forbidden", "You do not have permission: catalog.cost.read");
  const entries = Object.entries(body).filter(([k, v]) => v !== undefined && k in COLUMNS);
  return { columns: entries.map(([k]) => COLUMNS[k] as string), values: entries.map(([, v]) => v) };
}

/** Turns the database's duplicate-identifier error into words a person can act on. */
const named = (e: unknown): never => {
  if ((e as { code?: string }).code === "23505")
    throw new HttpError(409, "Conflict", "Another product already uses that identifier");
  throw e;
};

export const productRoutes: FastifyPluginAsync = async (app) => {
  const read = { config: { perm: "catalog.product.read" } } as const;
  const manage = { config: { perm: "catalog.manage" } } as const;

  async function find(req: FastifyRequest, id: number): Promise<Product> {
    const { rows } = await app.pool.query<ProductRow>(`${SELECT_PRODUCT} WHERE p.id = $1`, [id]);
    const row = rows[0];
    if (!row) throw new HttpError(404, "Not Found", `Product ${id} not found`);
    return toProduct(row, seesCost(req));
  }

  app.get("/", read, async (req) => {
    const q = productListQuerySchema.parse(req.query);
    const where: string[] = [];
    const params: unknown[] = [];
    if (q.q) {
      const n = params.push(`%${q.q.replace(/[\\%_]/g, "\\$&")}%`);
      where.push(
        `(p.identifier ILIKE $${n} OR p.description ILIKE $${n} OR p.manufacturer_part_number ILIKE $${n}
          OR p.manufacturer ILIKE $${n} OR p.vendor_sku ILIKE $${n})`,
      );
    }
    if (q.kind) where.push(`p.kind = $${params.push(q.kind)}`);
    if (q.categoryId) {
      const n = params.push(q.categoryId);
      where.push(`(c.id = $${n} OR c.parent_id = $${n})`);
    }
    if (q.status !== "all") where.push(q.status === "active" ? "p.is_active" : "NOT p.is_active");
    if (q.missingQbItem === "true") where.push("p.qb_item_full_name IS NULL");
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";

    // Without the permission, cost must not leak through the sort order either.
    const { unitCost, ...withoutCost } = PRODUCT_SORT;
    const sortable = seesCost(req) ? PRODUCT_SORT : withoutCost;

    const total = await app.pool.query<{ n: string }>(
      `SELECT count(*) AS n ${FROM} ${whereSql}`,
      params,
    );
    const rows = await app.pool.query<ProductRow>(
      `${SELECT_PRODUCT} ${whereSql} ${orderBy(sortable, q.sort, q.dir, "p.identifier, p.id", "p.id")}
       LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, q.limit, q.offset],
    );
    return {
      items: rows.rows.map((r) => toProduct(r, seesCost(req))),
      total: Number(total.rows[0]?.n ?? 0),
      limit: q.limit,
      offset: q.offset,
    };
  });

  /** Choices for the filters and the edit form. */
  app.get("/options", read, async () => {
    const [categories, vendors] = await Promise.all([
      app.pool.query<{ id: string; name: string }>(
        `SELECT c.id, ${CATEGORY_NAME} AS name FROM catalog.product_category c
           LEFT JOIN catalog.product_category pc ON pc.id = c.parent_id ORDER BY 2`,
      ),
      app.pool.query<{ id: string; name: string }>(
        `SELECT id, name::text FROM crm.company v
          WHERE v.deleted_at IS NULL
            AND (v.is_vendor OR EXISTS (SELECT 1 FROM catalog.product p WHERE p.vendor_company_id = v.id))
          ORDER BY lower(name::text)`,
      ),
    ]);
    const choice = (r: { id: string; name: string }) => ({ id: Number(r.id), name: r.name });
    return { categories: categories.rows.map(choice), vendors: vendors.rows.map(choice) };
  });

  app.get("/:id", read, async (req) => {
    const { id } = z.object({ id: idSchema }).parse(req.params);
    return find(req, id);
  });

  app.post("/", manage, async (req, reply) => {
    const body = productCreateSchema.parse(req.body);
    const { columns, values } = changes(req, body);
    const id = await withActor(app.pool, req.memberId, async (client) => {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO catalog.product (${columns.join(", ")})
         VALUES (${columns.map((_, i) => `$${i + 1}`).join(", ")}) RETURNING id`,
        values,
      );
      return Number(rows[0]?.id);
    }).catch(named);
    return reply
      .status(201)
      .header("location", `/api/v1/products/${id}`)
      .send(await find(req, id));
  });

  app.patch("/:id", manage, async (req) => {
    const { id } = z.object({ id: idSchema }).parse(req.params);
    const body = productUpdateSchema.parse(req.body);
    const { columns, values } = changes(req, body);
    await withActor(app.pool, req.memberId, async (client) => {
      const r = await client.query(
        `UPDATE catalog.product SET ${columns.map((c, i) => `${c} = $${i + 2}`).join(", ")} WHERE id = $1`,
        [id, ...values],
      );
      if (r.rowCount === 0) throw new HttpError(404, "Not Found", `Product ${id} not found`);
    }).catch(named);
    return find(req, id);
  });
};
