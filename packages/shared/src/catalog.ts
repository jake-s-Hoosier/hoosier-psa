import { z } from "zod";
import { idSchema, paginationSchema } from "./schemas.js";

/** Product catalog contracts. Unit cost is only sent to people with `catalog.cost.read`. */

export const PRODUCT_KINDS = [
  "inventory",
  "non_inventory",
  "service",
  "agreement",
  "bundle",
  "other_charge",
] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const PRODUCT_KIND_LABEL: Record<ProductKind, string> = {
  inventory: "Inventory",
  non_inventory: "Non-inventory",
  service: "Service",
  agreement: "Agreement",
  bundle: "Bundle",
  other_charge: "Other charge",
};

export const productListQuerySchema = paginationSchema.extend({
  q: z.string().trim().max(100).optional(),
  kind: z.enum(PRODUCT_KINDS).optional(),
  categoryId: idSchema.optional(),
  status: z.enum(["active", "inactive", "all"]).default("active"),
  /** Only products with no QuickBooks item name (invoice export needs one). */
  missingQbItem: z.enum(["true", "false"]).optional(),
});

const money = z.coerce.number().min(0).max(9_999_999_999);
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullable()
    .transform((v) => v || null);

const fields = {
  identifier: z.string().trim().min(1, "Required").max(100),
  description: z.string().trim().min(1, "Required").max(2000),
  kind: z.enum(PRODUCT_KINDS),
  categoryId: idSchema.nullable(),
  unitPrice: money,
  unitCost: money,
  unitOfMeasure: z.string().trim().min(1, "Required").max(40),
  isTaxable: z.boolean(),
  isRecurring: z.boolean(),
  isActive: z.boolean(),
  isSerialized: z.boolean(),
  isDropShip: z.boolean(),
  isSpecialOrder: z.boolean(),
  vendorCompanyId: idSchema.nullable(),
  manufacturer: text(200),
  manufacturerPartNumber: text(200),
  vendorSku: text(200),
  customerDescription: text(4000),
  notes: text(4000),
  qbItemFullName: text(200),
};

export const productCreateSchema = z
  .object(fields)
  .partial()
  .required({ identifier: true, description: true, kind: true });
export type ProductCreate = z.input<typeof productCreateSchema>;

export const productUpdateSchema = z
  .object(fields)
  .partial()
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field to change");
export type ProductUpdate = z.input<typeof productUpdateSchema>;

export interface Product {
  id: number;
  identifier: string;
  description: string;
  kind: ProductKind;
  categoryId: number | null;
  category: string | null;
  unitPrice: number;
  /** Absent unless the viewer may see cost. */
  unitCost?: number;
  unitOfMeasure: string;
  isTaxable: boolean;
  isRecurring: boolean;
  isActive: boolean;
  isSerialized: boolean;
  isDropShip: boolean;
  isSpecialOrder: boolean;
  vendorCompanyId: number | null;
  vendor: string | null;
  manufacturer: string | null;
  manufacturerPartNumber: string | null;
  vendorSku: string | null;
  customerDescription: string | null;
  notes: string | null;
  qbItemFullName: string | null;
  /** Came from ConnectWise: until go-live an import refreshes it. */
  fromConnectWise: boolean;
  updatedAt: string;
}

export interface ProductOptions {
  categories: Array<{ id: number; name: string }>;
  vendors: Array<{ id: number; name: string }>;
}
