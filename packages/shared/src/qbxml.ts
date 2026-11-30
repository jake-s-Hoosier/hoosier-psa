/**
 * QuickBooks Desktop InvoiceAdd, as QBXML (docs/06). Pure text generation: nothing here talks to QuickBooks.
 * The mapping rules were read from two years of invoices ConnectWise pushed (see docs/06, "Mapping findings"):
 *  - one AR account, the "Hoosier-Invoice" template, no class, no customer message, not printed or e-mailed;
 *  - the header sales tax item is the customer's tax code ("Indiana Sales Tax", "Exempt", ...);
 *  - a line's tax code is "Tax" when the line is taxable and the customer is not exempt, otherwise "SRV";
 *  - recurring and product lines carry the product's QuickBooks item; ticket labor lines carry no item and a
 *    description that starts "Ticket # <n>" (downstream reports classify on that text).
 */

/** The QBXML version in the request header. Confirm against the installed QuickBooks Desktop before the first send. */
export const QBXML_VERSION = "13.0";

export const QB_AR_ACCOUNT = "Accounts Receivable (AR)";
export const QB_TEMPLATE = "Hoosier-Invoice";
export const QB_TAXABLE_CODE = "Tax";
export const QB_NON_TAXABLE_CODE = "SRV";
export const QB_EXEMPT_TAX_ITEM = "Exempt";

export interface QbInvoiceLineInput {
  kind: string;
  description: string;
  quantity: string;
  unitPrice: string;
  amount: string;
  taxable: boolean;
  /** The product's QuickBooks item FullName; ticket labor has none. */
  itemFullName: string | null;
  /** Last day the line covers, shown as the line's service date. */
  serviceDate: string | null;
}

export interface QbInvoiceInput {
  requestId: string;
  refNumber: string;
  txnDate: string;
  dueDate: string;
  customerListId: string | null;
  termsName: string | null;
  /** The customer's tax code as named in QuickBooks, for the header sales tax item. */
  salesTaxItem: string | null;
  taxExempt: boolean;
  taxTotal: string;
  poNumber: string | null;
  memo: string | null;
  lines: QbInvoiceLineInput[];
}

export interface QbInvoiceResult {
  /** Null while there are problems that would make QuickBooks reject the invoice. */
  xml: string | null;
  /** Things to fix before this can be sent (missing links) or to be aware of (text cut to fit). */
  problems: string[];
  notes: string[];
}

const MAX_REF = 11;
const MAX_PO = 25;
const MAX_TEXT = 4095;

export const xmlEscape = (s: string): string =>
  s
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;")
    // control characters are not allowed in XML 1.0
    // biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, "");

const tag = (name: string, value: string | null | undefined) =>
  value === null || value === undefined || value === ""
    ? ""
    : `<${name}>${xmlEscape(value)}</${name}>`;

/** QuickBooks wants plain decimals: quantity up to 5 places, money to 2. */
const qty = (v: string) =>
  Number(v)
    .toFixed(5)
    .replace(/\.?0+$/, "") || "0";
const money = (v: string) => Number(v).toFixed(2);

export function qbInvoiceAdd(input: QbInvoiceInput): QbInvoiceResult {
  const problems: string[] = [];
  const notes: string[] = [];
  if (!input.customerListId)
    problems.push("The customer is not linked to a QuickBooks customer (qb_customer_list_id)");
  if (!input.termsName) problems.push("The invoice's terms have no QuickBooks terms name");
  if (Number(input.taxTotal) > 0 && !input.taxExempt && !input.salesTaxItem)
    problems.push("The invoice charges tax but its tax code has no QuickBooks sales tax name");
  if (input.refNumber.length > MAX_REF)
    problems.push(
      `Invoice number ${input.refNumber} is longer than QuickBooks allows (${MAX_REF})`,
    );
  if (input.lines.length === 0) problems.push("The invoice has no lines");
  for (const l of input.lines) {
    if (l.kind === "agreement" && !l.itemFullName)
      problems.push(`Line "${l.description.slice(0, 40)}" has no QuickBooks item`);
  }
  const cut = (s: string, max: number, what: string) => {
    if (s.length <= max) return s;
    notes.push(`${what} was cut to ${max} characters`);
    return s.slice(0, max);
  };

  if (problems.length > 0) return { xml: null, problems, notes };

  const lines = input.lines
    .map((l) => {
      const code = l.taxable && !input.taxExempt ? QB_TAXABLE_CODE : QB_NON_TAXABLE_CODE;
      return [
        "<InvoiceLineAdd>",
        l.itemFullName ? `<ItemRef>${tag("FullName", l.itemFullName)}</ItemRef>` : "",
        tag("Desc", cut(l.description, MAX_TEXT, "A line description")),
        tag("Quantity", qty(l.quantity)),
        tag("Rate", money(l.unitPrice)),
        tag("Amount", money(l.amount)),
        tag("ServiceDate", l.serviceDate),
        `<SalesTaxCodeRef>${tag("FullName", code)}</SalesTaxCodeRef>`,
        "</InvoiceLineAdd>",
      ].join("");
    })
    .join("");

  const header = [
    `<CustomerRef>${tag("ListID", input.customerListId)}</CustomerRef>`,
    `<ARAccountRef>${tag("FullName", QB_AR_ACCOUNT)}</ARAccountRef>`,
    `<TemplateRef>${tag("FullName", QB_TEMPLATE)}</TemplateRef>`,
    tag("TxnDate", input.txnDate),
    tag("RefNumber", input.refNumber),
    tag("PONumber", input.poNumber ? cut(input.poNumber, MAX_PO, "The PO number") : null),
    `<TermsRef>${tag("FullName", input.termsName)}</TermsRef>`,
    tag("DueDate", input.dueDate),
    input.taxExempt || input.salesTaxItem
      ? `<ItemSalesTaxRef>${tag("FullName", input.taxExempt ? QB_EXEMPT_TAX_ITEM : input.salesTaxItem)}</ItemSalesTaxRef>`
      : "",
    tag("Memo", input.memo ? cut(input.memo, MAX_TEXT, "The memo") : null),
    "<IsToBePrinted>false</IsToBePrinted>",
  ].join("");

  const xml =
    `<?xml version="1.0" encoding="utf-8"?>\n<?qbxml version="${QBXML_VERSION}"?>\n` +
    `<QBXML><QBXMLMsgsRq onError="stopOnError"><InvoiceAddRq requestID="${xmlEscape(input.requestId)}">` +
    `<InvoiceAdd>${header}${lines}</InvoiceAdd></InvoiceAddRq></QBXMLMsgsRq></QBXML>`;
  return { xml, problems, notes };
}

// ---- Requests used by the Web Connector queue (docs/06) ----

const envelope = (body: string): string =>
  `<?xml version="1.0" encoding="utf-8"?>\n<?qbxml version="${QBXML_VERSION}"?>\n<QBXML><QBXMLMsgsRq onError="stopOnError">${body}</QBXMLMsgsRq></QBXML>`;

/** QuickBooks customer names are at most 41 characters and cannot contain a colon (that marks a sub-customer). */
export const qbCustomerName = (name: string): string =>
  name.replace(/:/g, "-").trim().slice(0, 41).trim();

export interface QbCustomerInput {
  requestId: string;
  name: string;
  companyName: string | null;
  phone: string | null;
  email: string | null;
  address: {
    line1: string | null;
    line2: string | null;
    city: string | null;
    state: string | null;
    postalCode: string | null;
  };
  termsName: string | null;
}

export function qbCustomerQuery(requestId: string, fullName: string): string {
  return envelope(
    `<CustomerQueryRq requestID="${xmlEscape(requestId)}"><FullName>${xmlEscape(fullName)}</FullName><IncludeRetElement>ListID</IncludeRetElement><IncludeRetElement>EditSequence</IncludeRetElement><IncludeRetElement>FullName</IncludeRetElement></CustomerQueryRq>`,
  );
}

export function qbCustomerAdd(input: QbCustomerInput): string {
  const a = input.address;
  const addr = [
    tag("Addr1", a.line1),
    tag("Addr2", a.line2),
    tag("City", a.city),
    tag("State", a.state),
    tag("PostalCode", a.postalCode),
  ].join("");
  return envelope(
    `<CustomerAddRq requestID="${xmlEscape(input.requestId)}"><CustomerAdd>${tag("Name", qbCustomerName(input.name))}${tag("CompanyName", input.companyName ? input.companyName.slice(0, 41) : null)}${addr ? `<BillAddress>${addr}</BillAddress>` : ""}${tag("Phone", input.phone ? input.phone.slice(0, 21) : null)}${tag("Email", input.email)}${input.termsName ? `<TermsRef>${tag("FullName", input.termsName)}</TermsRef>` : ""}</CustomerAdd></CustomerAddRq>`,
  );
}

/** Looks an invoice up by number, so a retry adopts the existing one instead of adding a duplicate. */
export function qbInvoiceQuery(requestId: string, refNumber: string): string {
  return envelope(
    `<InvoiceQueryRq requestID="${xmlEscape(requestId)}"><RefNumberFilter><MatchCriterion>Equal</MatchCriterion><RefNumber>${xmlEscape(refNumber)}</RefNumber></RefNumberFilter><IncludeRetElement>TxnID</IncludeRetElement><IncludeRetElement>EditSequence</IncludeRetElement><IncludeRetElement>RefNumber</IncludeRetElement></InvoiceQueryRq>`,
  );
}

/** What the "QuickBooks check" asks: only reads, and only the names. */
export const QB_PREFLIGHT_LISTS = [
  { rq: "StandardTermsQueryRq", key: "terms", field: "Name" },
  { rq: "DateDrivenTermsQueryRq", key: "terms", field: "Name" },
  { rq: "SalesTaxCodeQueryRq", key: "taxCodes", field: "Name" },
  { rq: "ItemSalesTaxQueryRq", key: "taxItems", field: "Name" },
  { rq: "AccountQueryRq", key: "accounts", field: "FullName" },
  { rq: "TemplateQueryRq", key: "templates", field: "Name" },
  { rq: "ItemQueryRq", key: "items", field: "FullName" },
] as const;
export type QbPreflightKey = (typeof QB_PREFLIGHT_LISTS)[number]["key"];

export function qbPreflightRequest(): string {
  return envelope(
    QB_PREFLIGHT_LISTS.map(
      (l, i) =>
        `<${l.rq} requestID="preflight-${i}"><ActiveStatus>All</ActiveStatus><IncludeRetElement>${l.field}</IncludeRetElement></${l.rq}>`,
    )
      // Account and template queries do not take ActiveStatus the same way on every version; keep them plain.
      .join("")
      .replace(
        /(<(?:AccountQueryRq|TemplateQueryRq) requestID="[^"]+">)<ActiveStatus>All<\/ActiveStatus>/g,
        "$1",
      ),
  );
}

const unxml = (s: string): string =>
  s
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&");

/** Every value of an element in a response, in order. Responses are simple and flat enough for this. */
export function xmlValues(xml: string, name: string): string[] {
  const out: string[] = [];
  const re = new RegExp(`<${name}>([\\s\\S]*?)</${name}>`, "g");
  for (const m of xml.matchAll(re)) out.push(unxml(m[1] ?? ""));
  return out;
}

export interface QbResponseStatus {
  requestId: string;
  code: number;
  message: string;
}

/** The status of each request in a QBXML response (statusCode 0 is success; 1 is "nothing matched"). */
export function qbStatuses(xml: string): QbResponseStatus[] {
  const out: QbResponseStatus[] = [];
  const re = /<(\w+Rs)\b([^>]*)>/g;
  for (const m of xml.matchAll(re)) {
    const attrs = m[2] ?? "";
    const code = /statusCode="(-?\d+)"/.exec(attrs)?.[1];
    if (code === undefined) continue;
    out.push({
      requestId: unxml(/requestID="([^"]*)"/.exec(attrs)?.[1] ?? ""),
      code: Number(code),
      message: unxml(/statusMessage="([^"]*)"/.exec(attrs)?.[1] ?? ""),
    });
  }
  return out;
}

/** Splits a multi-request response into its response elements, by request id. */
export function qbResponsesById(xml: string): Map<string, string> {
  const out = new Map<string, string>();
  const re = /<(\w+Rs)\b[^>]*requestID="([^"]*)"[^>]*?(?:\/>|>([\s\S]*?)<\/\1>)/g;
  for (const m of xml.matchAll(re)) out.set(unxml(m[2] ?? ""), m[3] ?? "");
  return out;
}
