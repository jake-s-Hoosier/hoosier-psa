import { ensureMarker, migrateUp } from "@hoosier/db";
import pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildApp } from "./app.js";
import { QbwcService } from "./qbwc/service.js";

const adminUrl = process.env.TEST_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

const FILE = "C:\\QB\\Test Company.qbw";
const settings = { userName: "psa-qbwc", password: "a-long-test-password", companyFile: FILE };
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
const soap = (method: string, params: Record<string, string>) =>
  `<?xml version="1.0" encoding="utf-8"?><soap:Envelope xmlns:soap="http://schemas.xmlsoap.org/soap/envelope/"><soap:Body><${method} xmlns="http://developer.intuit.com/">${Object.entries(
    params,
  )
    .map(([k, v]) => `<${k}>${esc(v)}</${k}>`)
    .join("")}</${method}></soap:Body></soap:Envelope>`;
const rs = (name: string, id: string, code: number, inner = "") =>
  `<?xml version="1.0"?><QBXML><QBXMLMsgsRs><${name} requestID="${id}" statusCode="${code}" statusSeverity="Info" statusMessage="m">${inner}</${name}></QBXMLMsgsRs></QBXML>`;

suite("QuickBooks Web Connector test connection (integration)", () => {
  const dbName = `hoosier_qbwc_test_${process.pid}`;
  let admin: pg.Pool;
  let pool: pg.Pool;
  let app: ReturnType<typeof buildApp>;
  let boss: number;
  let acme: number;
  let invoiceId: number;
  const one = async (sql: string, params: unknown[] = []) =>
    Number((await pool.query<{ id: string }>(sql, params)).rows[0]?.id);
  const api = (method: "GET" | "POST", url: string, payload?: object) =>
    app.inject({ method, url, headers: { "x-dev-member-id": String(boss) }, payload });
  /** One Web Connector call, over the real route. */
  const wc = async (method: string, params: Record<string, string> = {}) => {
    const r = await app.inject({
      method: "POST",
      url: "/qbwc",
      headers: { "content-type": "text/xml" },
      payload: soap(method, params),
    });
    expect(r.statusCode).toBe(200);
    const m = new RegExp(`<${method}Result>([\\s\\S]*?)</${method}Result>`).exec(r.body);
    const inner = m?.[1] ?? "";
    const strings = [...inner.matchAll(/<string>([\s\S]*?)<\/string>/g)].map((x) => x[1] as string);
    const un = (x: string) => x.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&amp;/g, "&");
    return strings.length > 0 ? strings.map(un) : un(inner);
  };
  const session = async () => {
    const [ticket, file] = (await wc("authenticate", {
      strUserName: settings.userName,
      strPassword: settings.password,
    })) as string[];
    return { ticket: ticket as string, file: file as string };
  };
  const send = (ticket: string, file = FILE) =>
    wc("sendRequestXML", {
      ticket,
      strHCPResponse: "",
      strCompanyFileName: file,
      qbXMLCountry: "US",
      qbXMLMajorVers: "16",
      qbXMLMinorVers: "0",
    }) as Promise<string>;
  const reply = (ticket: string, response: string) =>
    wc("receiveResponseXML", { ticket, response, hresult: "", message: "" });

  beforeAll(async () => {
    admin = new pg.Pool({ connectionString: adminUrl, max: 1 });
    await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl as string);
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString(), max: 4 });
    await migrateUp(pool);
    await ensureMarker(pool, "test");
    boss = await one(
      "INSERT INTO iam.member (identifier, first_name, last_name, email) VALUES ('b','Bo','Boss','b@e.com') RETURNING id",
    );
    await pool.query(
      "INSERT INTO iam.member_role (member_id, role_id) SELECT $1, id FROM iam.role WHERE name = 'Administrator'",
      [boss],
    );
    const terms = await one(
      "INSERT INTO catalog.billing_terms (name, due_days, qb_terms) VALUES ('Net 30', 30, 'Net 30') RETURNING id",
    );
    const tax = await one(
      "INSERT INTO catalog.tax_code (name, rate_pct, qb_tax_code) VALUES ('IN 7%', 7, 'Indiana Sales Tax') RETURNING id",
    );
    acme = await one(
      `INSERT INTO crm.company (identifier, name, status_id, tax_code_id, billing_terms_id)
       VALUES ('ACME','Test Company',(SELECT id FROM crm.company_status WHERE name='Active'),$1,$2) RETURNING id`,
      [tax, terms],
    );
    const product = await one(
      "INSERT INTO catalog.product (identifier, description, kind, is_taxable, qb_item_full_name) VALUES ('LIC','Licence','agreement',true,'MONITORING') RETURNING id",
    );
    invoiceId = await one(
      `INSERT INTO billing.invoice (company_id, status, invoice_date, due_date, billing_terms_id, tax_code_id, tax_rate_pct, subtotal, tax_total, total, invoice_number)
       VALUES ($1,'draft','2027-01-05','2027-02-04',$2,$3,7,100,7,107,NULL) RETURNING id`,
      [acme, terms, tax],
    );
    await pool.query(
      `INSERT INTO billing.invoice_line (invoice_id, line_no, kind, product_id, description, quantity, unit_price, amount, taxable)
       VALUES ($1,1,'product',$2,'Monitoring',1,100,100,true)`,
      [invoiceId, product],
    );
    app = buildApp({
      pool,
      config: {
        AUTH_MODE: "dev",
        LOG_LEVEL: "silent",
        APP_ENV: "test",
        DB_WRITE_MODE: "read_write",
      },
      qbwc: {
        service: new QbwcService(pool, settings),
        settings,
        appUrl: "https://qb.example/qbwc",
      },
    });
  });

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  it("refuses a wrong password and says there is no work when the queue is empty", async () => {
    expect(await wc("authenticate", { strUserName: "psa-qbwc", strPassword: "nope" })).toEqual([
      "",
      "nvu",
    ]);
    const s = await session();
    expect(s.file).toBe("none");
  });

  it("sends a customer: looks it up, adds it, links the ListID", async () => {
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "customer", subjectId: acme }))
        .statusCode,
    ).toBe(201);
    // A second click while the first waits is refused.
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "customer", subjectId: acme }))
        .statusCode,
    ).toBe(409);
    const s = await session();
    expect(s.file).toBe(FILE); // always the named file, never "whatever is open"
    // QuickBooks reports a different file open: nothing is sent.
    expect(await send(s.ticket, "C:\\QB\\Real Company.qbw")).toBe("");
    const q = await send(s.ticket);
    expect(q).toContain("<CustomerQueryRq");
    expect(q).toContain("<FullName>Test Company</FullName>");
    expect(await reply(s.ticket, rs("CustomerQueryRs", "x", 500))).toBe("50"); // not there: add next
    const add = await send(s.ticket);
    expect(add).toContain("<CustomerAddRq");
    expect(add).toContain("<Name>Test Company</Name>");
    expect(
      await reply(
        s.ticket,
        rs(
          "CustomerAddRs",
          "x",
          0,
          "<CustomerRet><ListID>80000009-1</ListID><EditSequence>11</EditSequence></CustomerRet>",
        ),
      ),
    ).toBe("100");
    expect(await wc("closeConnection", { ticket: s.ticket })).toBe("OK");
    const c = await pool.query("SELECT qb_customer_list_id FROM crm.company WHERE id = $1", [acme]);
    expect(c.rows[0].qb_customer_list_id).toBe("80000009-1");
  });

  it("sends an invoice, and will not send a draft", async () => {
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "invoice", subjectId: invoiceId }))
        .statusCode,
    ).toBe(409);
    await pool.query(
      "UPDATE billing.invoice SET status='posted', invoice_number=193500, posted_at=now() WHERE id=$1",
      [invoiceId],
    );
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "invoice", subjectId: invoiceId }))
        .statusCode,
    ).toBe(201);
    const s = await session();
    const q = await send(s.ticket);
    expect(q).toContain("<InvoiceQueryRq");
    expect(q).toContain("<RefNumber>193500</RefNumber>");
    await reply(s.ticket, rs("InvoiceQueryRs", "x", 1));
    const add = await send(s.ticket);
    expect(add).toContain("<InvoiceAddRq");
    expect(add).toContain("<ListID>80000009-1</ListID>");
    expect(add).toContain("<FullName>MONITORING</FullName>");
    await reply(
      s.ticket,
      rs(
        "InvoiceAddRs",
        "x",
        0,
        "<InvoiceRet><TxnID>9A-1</TxnID><EditSequence>7</EditSequence></InvoiceRet>",
      ),
    );
    const inv = await pool.query(
      "SELECT qb_txn_id, qb_exported_at FROM billing.invoice WHERE id = $1",
      [invoiceId],
    );
    expect(inv.rows[0].qb_txn_id).toBe("9A-1");
    expect(inv.rows[0].qb_exported_at).not.toBeNull();
  });

  it("adopts an invoice QuickBooks already has instead of adding a duplicate, and records rejections", async () => {
    await pool.query("UPDATE billing.invoice SET qb_txn_id = NULL WHERE id = $1", [invoiceId]);
    const first = await pool.query(
      "SELECT id FROM accounting.export_item WHERE kind='invoice' ORDER BY id LIMIT 1",
    );
    await pool.query("UPDATE accounting.export_item SET status='done' WHERE id=$1", [
      first.rows[0].id,
    ]); // free the slot
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "invoice", subjectId: invoiceId }))
        .statusCode,
    ).toBe(201);
    const s = await session();
    await send(s.ticket);
    expect(
      await reply(
        s.ticket,
        rs(
          "InvoiceQueryRs",
          "x",
          0,
          "<InvoiceRet><TxnID>9A-1</TxnID><EditSequence>7</EditSequence></InvoiceRet>",
        ),
      ),
    ).toBe("100");
    const list = (await api("GET", "/api/v1/accounting/exports")).json().items;
    expect(list[0]).toMatchObject({
      kind: "invoice",
      status: "done",
      adopted: true,
      qbTxnId: "9A-1",
    });

    // A rejection is kept with QuickBooks' words and can be retried.
    await pool.query("UPDATE accounting.export_item SET status='done' WHERE kind='invoice'");
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "invoice", subjectId: invoiceId }))
        .statusCode,
    ).toBe(201);
    const s2 = await session();
    await send(s2.ticket);
    await reply(s2.ticket, rs("InvoiceQueryRs", "x", 1));
    await send(s2.ticket);
    await reply(s2.ticket, rs("InvoiceAddRs", "x", 3140, ""));
    const bad = (await api("GET", "/api/v1/accounting/exports")).json().items[0];
    expect(bad).toMatchObject({ status: "error", errorCode: 3140 });
    expect((await api("POST", `/api/v1/accounting/exports/${bad.id}/retry`)).statusCode).toBe(200);
  });

  it("checks QuickBooks for the names the mapping needs and reports what is missing", async () => {
    await pool.query("UPDATE accounting.export_item SET status='done' WHERE status <> 'done'");
    expect(
      (await api("POST", "/api/v1/accounting/exports", { kind: "preflight" })).statusCode,
    ).toBe(201);
    const s = await session();
    const q = await send(s.ticket);
    for (const rq of [
      "StandardTermsQueryRq",
      "SalesTaxCodeQueryRq",
      "ItemSalesTaxQueryRq",
      "AccountQueryRq",
      "TemplateQueryRq",
      "ItemQueryRq",
    ])
      expect(q).toContain(`<${rq}`);
    const ok = (n: string, id: number, inner: string) =>
      `<${n} requestID="preflight-${id}" statusCode="0" statusSeverity="Info" statusMessage="ok">${inner}</${n}>`;
    const response = `<?xml version="1.0"?><QBXML><QBXMLMsgsRs>${[
      ok("StandardTermsQueryRs", 0, "<StandardTermsRet><Name>Net 30</Name></StandardTermsRet>"),
      ok("DateDrivenTermsQueryRs", 1, ""),
      ok("SalesTaxCodeQueryRs", 2, "<SalesTaxCodeRet><Name>Tax</Name></SalesTaxCodeRet>"),
      ok(
        "ItemSalesTaxQueryRs",
        3,
        "<ItemSalesTaxRet><Name>Indiana Sales Tax</Name></ItemSalesTaxRet>",
      ),
      ok(
        "AccountQueryRs",
        4,
        "<AccountRet><FullName>Accounts Receivable (AR)</FullName></AccountRet>",
      ),
      ok("TemplateQueryRs", 5, ""),
      ok("ItemQueryRs", 6, "<ItemServiceRet><FullName>MONITORING</FullName></ItemServiceRet>"),
    ].join("")}</QBXMLMsgsRs></QBXML>`;
    await reply(s.ticket, response);
    const status = (await api("GET", "/api/v1/accounting/qb/status")).json();
    const missing = Object.fromEntries(
      status.lastCheck.result.groups.map((g: { what: string; missing: string[] }) => [
        g.what,
        g.missing,
      ]),
    );
    expect(missing["Payment terms"]).toEqual([]);
    expect(missing["Line tax codes"]).toEqual(["SRV"]);
    expect(missing["Sales tax items"]).toEqual(["Exempt"]);
    expect(missing["Invoice template"]).toEqual(["Hoosier-Invoice"]);
    expect(missing["Items on products"]).toEqual([]);
  });

  it("serves the Web Connector setup file, to people allowed to send", async () => {
    const r = await api("GET", "/api/v1/accounting/qb/qwc");
    expect(r.statusCode).toBe(200);
    expect(r.body).toContain("<AppURL>https://qb.example/qbwc</AppURL>");
    expect(r.body).toContain("<UserName>psa-qbwc</UserName>");
    expect(r.body).not.toContain(settings.password);
  });
});
