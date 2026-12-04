import {
  PRODUCT_KINDS,
  PRODUCT_KIND_LABEL,
  type Product,
  type ProductCreate,
  type ProductKind,
  type ProductOptions,
} from "@hoosier/shared";
import { useEffect, useState } from "react";
import { type Column, ColumnPicker, DataTable, useTableView } from "./DataTable";
import { HistoryPanel } from "./HistoryPanel";
import { createProduct, getProduct, getProductOptions, listProducts, updateProduct } from "./api";
import { msg, usd } from "./common";
import { Link, navigate } from "./router";

const PAGE = 100;

export function CatalogPage(props: { can: (key: string) => boolean; routeId: number | null }) {
  return props.routeId === null ? (
    <ProductList can={props.can} />
  ) : (
    <ProductDetail key={props.routeId} id={props.routeId} can={props.can} />
  );
}

function useOptions(): ProductOptions {
  const [options, setOptions] = useState<ProductOptions>({ categories: [], vendors: [] });
  useEffect(() => {
    getProductOptions()
      .then(setOptions)
      .catch(() => {});
  }, []);
  return options;
}

// ---- List ----

const muted = (key: keyof Product & string, label: string, shown = true): Column<Product> => ({
  key,
  label,
  sortKey: key,
  defaultVisible: shown,
  className: "muted",
  render: (p) => (p[key] as string | null) ?? "—",
});

function columnsFor(withCost: boolean): Column<Product>[] {
  return [
    {
      key: "identifier",
      label: "Identifier",
      sortKey: "identifier",
      required: true,
      className: "mono",
      render: (p) => <Link to={`/catalog/${p.id}`}>{p.identifier}</Link>,
    },
    {
      key: "description",
      label: "Description",
      sortKey: "description",
      render: (p) => p.description,
    },
    {
      key: "kind",
      label: "Type",
      sortKey: "kind",
      className: "muted",
      render: (p) => PRODUCT_KIND_LABEL[p.kind],
    },
    {
      key: "unitPrice",
      label: "Price",
      sortKey: "unitPrice",
      className: "num",
      render: (p) => usd(p.unitPrice),
    },
    ...(withCost
      ? [
          {
            key: "unitCost",
            label: "Cost",
            sortKey: "unitCost",
            className: "num",
            render: (p: Product) => usd(p.unitCost ?? 0),
          },
        ]
      : []),
    muted("vendor", "Vendor"),
    muted("category", "Category", false),
    muted("manufacturer", "Manufacturer", false),
    muted("manufacturerPartNumber", "Part number", false),
    muted("qbItemFullName", "QuickBooks item", false),
  ];
}

type Load =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; items: Product[]; total: number };

function ProductList({ can }: { can: (key: string) => boolean }) {
  const [query, setQuery] = useState("");
  const [kind, setKind] = useState("");
  const [categoryId, setCategoryId] = useState("");
  const [status, setStatus] = useState("active");
  const [missingQb, setMissingQb] = useState(false);
  const [offset, setOffset] = useState(0);
  const [load, setLoad] = useState<Load>({ state: "loading" });
  const [creating, setCreating] = useState(false);
  const options = useOptions();
  const columns = columnsFor(can("catalog.cost.read"));
  const view = useTableView("catalog", columns);
  const { sort, dir } = view.sort;

  useEffect(() => {
    const controller = new AbortController();
    setLoad({ state: "loading" });
    // Debounce typing so we do not query on every keystroke.
    const timer = setTimeout(() => {
      const params = new URLSearchParams({ limit: String(PAGE), offset: String(offset), status });
      if (query.trim()) params.set("q", query.trim());
      if (kind) params.set("kind", kind);
      if (categoryId) params.set("categoryId", categoryId);
      if (missingQb) params.set("missingQbItem", "true");
      if (sort) {
        params.set("sort", sort);
        params.set("dir", dir ?? "asc");
      }
      listProducts(params, controller.signal)
        .then((r) => setLoad({ state: "ready", items: r.items, total: r.total }))
        .catch((err: unknown) => {
          if (!controller.signal.aborted) setLoad({ state: "error", message: msg(err) });
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [query, kind, categoryId, status, missingQb, offset, sort, dir]);

  /** Any change of filter goes back to the first page. */
  const filter =
    <T,>(set: (v: T) => void) =>
    (v: T) => {
      set(v);
      setOffset(0);
    };

  return (
    <>
      <div className="page-header">
        <h2>Products</h2>
        {load.state === "ready" && <span className="muted">{load.total} total</span>}
        {can("catalog.manage") && (
          <button type="button" className="btn primary" onClick={() => setCreating(true)}>
            New product
          </button>
        )}
      </div>
      <div className="card">
        <div className="toolbar">
          <input
            className="input"
            type="search"
            placeholder="Search identifier, description, part number"
            aria-label="Search products"
            value={query}
            onChange={(e) => filter(setQuery)(e.target.value)}
          />
          <select
            className="input"
            aria-label="Type"
            style={{ minWidth: 0 }}
            value={kind}
            onChange={(e) => filter(setKind)(e.target.value)}
          >
            <option value="">All types</option>
            {PRODUCT_KINDS.map((k) => (
              <option key={k} value={k}>
                {PRODUCT_KIND_LABEL[k]}
              </option>
            ))}
          </select>
          <select
            className="input"
            aria-label="Category"
            style={{ minWidth: 0 }}
            value={categoryId}
            onChange={(e) => filter(setCategoryId)(e.target.value)}
          >
            <option value="">All categories</option>
            {options.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            className="input"
            aria-label="Status"
            style={{ minWidth: 0 }}
            value={status}
            onChange={(e) => filter(setStatus)(e.target.value)}
          >
            <option value="active">Active</option>
            <option value="inactive">Inactive</option>
            <option value="all">Active and inactive</option>
          </select>
          <label className="check-row">
            <input
              type="checkbox"
              checked={missingQb}
              onChange={(e) => filter(setMissingQb)(e.target.checked)}
            />
            No QuickBooks item
          </label>
          <ColumnPicker columns={columns} view={view} />
        </div>
        {load.state === "loading" && <div className="state">Loading…</div>}
        {load.state === "error" && (
          <div className="state error">Could not load products: {load.message}</div>
        )}
        {load.state === "ready" && load.items.length === 0 && (
          <div className="state">No products match.</div>
        )}
        {load.state === "ready" && load.items.length > 0 && (
          <>
            <DataTable
              columns={columns}
              view={view}
              rows={load.items}
              rowKey={(p) => p.id}
              rowClass={(p) => (p.isActive ? undefined : "inactive")}
            />
            {load.total > PAGE && (
              <div className="field-row end card-pad">
                <span className="muted">
                  {offset + 1} to {offset + load.items.length} of {load.total}
                </span>
                <button
                  type="button"
                  className="btn"
                  disabled={offset === 0}
                  onClick={() => setOffset(Math.max(0, offset - PAGE))}
                >
                  Previous
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={offset + PAGE >= load.total}
                  onClick={() => setOffset(offset + PAGE)}
                >
                  Next
                </button>
              </div>
            )}
          </>
        )}
      </div>
      {creating && (
        <ProductDialog
          options={options}
          withCost={can("catalog.cost.read")}
          onClose={() => setCreating(false)}
          onSaved={(p) => navigate(`/catalog/${p.id}`)}
        />
      )}
    </>
  );
}

// ---- Detail ----

const yesNo = (v: boolean) => (v ? "Yes" : "No");

function ProductDetail({ id, can }: { id: number; can: (key: string) => boolean }) {
  const [product, setProduct] = useState<Product | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  /** Bumped on save so the history reloads. */
  const [version, setVersion] = useState(0);
  const options = useOptions();
  const withCost = can("catalog.cost.read");

  useEffect(() => {
    const controller = new AbortController();
    getProduct(id, controller.signal)
      .then(setProduct)
      .catch((e) => {
        if (!controller.signal.aborted) setError(msg(e));
      });
    return () => controller.abort();
  }, [id]);

  if (error) return <div className="state error">{error}</div>;
  if (!product) return <div className="state">Loading…</div>;

  const rows: Array<[string, string | null]> = [
    ["Type", PRODUCT_KIND_LABEL[product.kind]],
    ["Status", product.isActive ? "Active" : "Inactive"],
    ["Category", product.category],
    ["Price", usd(product.unitPrice)],
    ...(withCost ? ([["Cost", usd(product.unitCost ?? 0)]] as Array<[string, string]>) : []),
    ["Unit of measure", product.unitOfMeasure],
    ["Taxable", yesNo(product.isTaxable)],
    ["Recurring", yesNo(product.isRecurring)],
    ["Vendor", product.vendor],
    ["Vendor SKU", product.vendorSku],
    ["Manufacturer", product.manufacturer],
    ["Manufacturer part number", product.manufacturerPartNumber],
    ["QuickBooks item", product.qbItemFullName],
    ["Serialized", yesNo(product.isSerialized)],
    ["Drop ship", yesNo(product.isDropShip)],
    ["Special order", yesNo(product.isSpecialOrder)],
    ["Customer description", product.customerDescription],
    ["Notes", product.notes],
  ];

  return (
    <>
      <Link to="/catalog">← Products</Link>
      <div className="page-header">
        <h2 className="mono">{product.identifier}</h2>
        {can("catalog.manage") && (
          <button type="button" className="btn primary" onClick={() => setEditing(true)}>
            Edit
          </button>
        )}
      </div>
      <p>{product.description}</p>
      {!product.qbItemFullName && (
        <p className="muted">
          No QuickBooks item. An invoice with this product on it cannot be sent to QuickBooks.
        </p>
      )}
      {product.fromConnectWise && (
        <p className="muted">
          Imported from ConnectWise. Until go-live, the next import replaces most changes made here.
        </p>
      )}
      <div className="card card-pad">
        <dl className="field-grid">
          {rows.map(([label, value]) => (
            <div key={label}>
              <dt className="muted small">{label}</dt>
              <dd style={{ margin: 0, whiteSpace: "pre-wrap" }}>{value || "—"}</dd>
            </div>
          ))}
        </dl>
      </div>
      {can("system.audit.read") && <HistoryPanel key={version} entity="product" id={product.id} />}
      {editing && (
        <ProductDialog
          product={product}
          options={options}
          withCost={withCost}
          onClose={() => setEditing(false)}
          onSaved={(p) => {
            setProduct(p);
            setVersion((v) => v + 1);
            setEditing(false);
          }}
        />
      )}
    </>
  );
}

// ---- New / edit ----

const TEXT_FIELDS = [
  ["vendorSku", "Vendor SKU"],
  ["manufacturer", "Manufacturer"],
  ["manufacturerPartNumber", "Manufacturer part number"],
  ["qbItemFullName", "QuickBooks item (exact full name)"],
] as const;

const CHECKS = [
  ["isActive", "Active"],
  ["isTaxable", "Taxable"],
  ["isRecurring", "Recurring"],
  ["isSerialized", "Serialized"],
  ["isDropShip", "Drop ship"],
  ["isSpecialOrder", "Special order"],
] as const;

function ProductDialog(props: {
  product?: Product;
  options: ProductOptions;
  withCost: boolean;
  onClose: () => void;
  onSaved: (p: Product) => void;
}) {
  const p = props.product;
  const [text, setText] = useState({
    identifier: p?.identifier ?? "",
    description: p?.description ?? "",
    unitPrice: String(p?.unitPrice ?? 0),
    unitCost: String(p?.unitCost ?? 0),
    unitOfMeasure: p?.unitOfMeasure ?? "Each",
    vendorSku: p?.vendorSku ?? "",
    manufacturer: p?.manufacturer ?? "",
    manufacturerPartNumber: p?.manufacturerPartNumber ?? "",
    qbItemFullName: p?.qbItemFullName ?? "",
    customerDescription: p?.customerDescription ?? "",
    notes: p?.notes ?? "",
  });
  const [kind, setKind] = useState<ProductKind>(p?.kind ?? "inventory");
  const [categoryId, setCategoryId] = useState(p?.categoryId ?? null);
  const [vendorId, setVendorId] = useState(p?.vendorCompanyId ?? null);
  const [flags, setFlags] = useState({
    isActive: p?.isActive ?? true,
    isTaxable: p?.isTaxable ?? true,
    isRecurring: p?.isRecurring ?? false,
    isSerialized: p?.isSerialized ?? false,
    isDropShip: p?.isDropShip ?? false,
    isSpecialOrder: p?.isSpecialOrder ?? false,
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const input = (key: keyof typeof text, label: string, type = "text") => (
    <label>
      {label}
      <input
        className="input"
        type={type}
        min={type === "number" ? 0 : undefined}
        step={type === "number" ? "any" : undefined}
        value={text[key]}
        onChange={(e) => setText({ ...text, [key]: e.target.value })}
      />
    </label>
  );

  const submit = async () => {
    setBusy(true);
    setError(null);
    const { unitPrice, unitCost, ...rest } = text;
    const body: ProductCreate = {
      ...rest,
      ...flags,
      kind,
      categoryId,
      vendorCompanyId: vendorId,
      unitPrice: Number(unitPrice) || 0,
      ...(props.withCost ? { unitCost: Number(unitCost) || 0 } : {}),
    };
    try {
      props.onSaved(await (p ? updateProduct(p.id, body) : createProduct(body)));
    } catch (e) {
      setError(msg(e));
      setBusy(false);
    }
  };

  const title = p ? "Edit product" : "New product";
  return (
    <dialog
      open
      className="dialog wide"
      aria-label={title}
      style={{ maxHeight: "80vh", overflow: "auto" }}
    >
      <h3>{title}</h3>
      {error && <div className="state error">{error}</div>}
      {input("identifier", "Identifier")}
      <label>
        Description
        <textarea
          className="input"
          rows={2}
          value={text.description}
          onChange={(e) => setText({ ...text, description: e.target.value })}
        />
      </label>
      <div className="field-grid">
        <label>
          Type
          <select
            className="input"
            value={kind}
            onChange={(e) => setKind(e.target.value as ProductKind)}
          >
            {PRODUCT_KINDS.map((k) => (
              <option key={k} value={k}>
                {PRODUCT_KIND_LABEL[k]}
              </option>
            ))}
          </select>
        </label>
        <label>
          Category
          <select
            className="input"
            value={categoryId ?? ""}
            onChange={(e) => setCategoryId(Number(e.target.value) || null)}
          >
            <option value="">None</option>
            {props.options.categories.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </label>
        {input("unitPrice", "Price", "number")}
        {props.withCost && input("unitCost", "Cost", "number")}
        {input("unitOfMeasure", "Unit of measure")}
        <label>
          Vendor
          <select
            className="input"
            value={vendorId ?? ""}
            onChange={(e) => setVendorId(Number(e.target.value) || null)}
          >
            <option value="">None</option>
            {props.options.vendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
        </label>
        {TEXT_FIELDS.map(([key, label]) => (
          <div key={key} style={{ display: "contents" }}>
            {input(key, label)}
          </div>
        ))}
      </div>
      <div className="field-row">
        {CHECKS.map(([key, label]) => (
          <label key={key} className="radio">
            <input
              type="checkbox"
              checked={flags[key]}
              onChange={(e) => setFlags({ ...flags, [key]: e.target.checked })}
            />{" "}
            {label}
          </label>
        ))}
      </div>
      {(["customerDescription", "notes"] as const).map((key) => (
        <label key={key}>
          {key === "notes" ? "Notes" : "Customer description"}
          <textarea
            className="input"
            rows={2}
            value={text[key]}
            onChange={(e) => setText({ ...text, [key]: e.target.value })}
          />
        </label>
      ))}
      <div className="field-row end">
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy || !text.identifier.trim() || !text.description.trim()}
          onClick={submit}
        >
          {p ? "Save" : "Create product"}
        </button>
      </div>
    </dialog>
  );
}
