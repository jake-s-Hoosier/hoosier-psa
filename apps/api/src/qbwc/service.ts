import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import {
  QB_AR_ACCOUNT,
  QB_EXEMPT_TAX_ITEM,
  QB_NON_TAXABLE_CODE,
  QB_PREFLIGHT_LISTS,
  QB_TAXABLE_CODE,
  QB_TEMPLATE,
  type QbPreflightKey,
  qbCustomerAdd,
  qbCustomerName,
  qbCustomerQuery,
  qbInvoiceQuery,
  qbPreflightRequest,
  qbResponsesById,
  qbStatuses,
  xmlValues,
} from "@hoosier/shared";
import type pg from "pg";
import { buildQbInvoice } from "../routes/billing.js";
import { esc, parseSoap, soapResponse } from "./soap.js";

export interface QbwcSettings {
  userName: string;
  password: string;
  /** The one company file this app will talk to. */
  companyFile: string;
}

interface Session {
  ticket: string;
  itemId: number | null;
  lastError: string;
  created: number;
}

const SESSION_MS = 30 * 60_000;
const same = (a: string, b: string): boolean => {
  const x = createHash("sha256").update(a).digest();
  const y = createHash("sha256").update(b).digest();
  return timingSafeEqual(x, y);
};
const norm = (p: string) => p.replace(/\//g, "\\").trim().toLowerCase();

interface ItemRow {
  id: string;
  kind: "preflight" | "customer" | "invoice";
  subject_id: string | null;
  step: "query" | "add";
}

/** What the Web Connector asks us, one SOAP call at a time. Every database change goes through the queue rows. */
export class QbwcService {
  private sessions = new Map<string, Session>();

  constructor(
    private pool: pg.Pool,
    private settings: QbwcSettings,
  ) {}

  /** Handles one SOAP request body and returns the SOAP response body. */
  async handle(xml: string): Promise<string> {
    const call = parseSoap(xml);
    if (!call) return soapResponse("error", "Unreadable request");
    const p = call.params;
    switch (call.method) {
      case "serverVersion":
        return soapResponse("serverVersion", "Hoosier PSA QuickBooks test connection 1");
      case "clientVersion":
        return soapResponse("clientVersion", ""); // empty: any Web Connector version is fine
      case "authenticate":
        return soapResponse(
          "authenticate",
          await this.authenticate(p.strUserName ?? "", p.strPassword ?? ""),
        );
      case "sendRequestXML":
        return soapResponse(
          "sendRequestXML",
          await this.sendRequest(p.ticket ?? "", p.strCompanyFileName ?? ""),
        );
      case "receiveResponseXML":
        return soapResponse(
          "receiveResponseXML",
          await this.receiveResponse(
            p.ticket ?? "",
            p.response ?? "",
            p.hresult ?? "",
            p.message ?? "",
          ),
        );
      case "connectionError":
        return soapResponse(
          "connectionError",
          await this.connectionError(p.ticket ?? "", p.hresult ?? "", p.message ?? ""),
        );
      case "getLastError":
        return soapResponse("getLastError", this.sessions.get(p.ticket ?? "")?.lastError ?? "");
      case "closeConnection":
        this.sessions.delete(p.ticket ?? "");
        return soapResponse("closeConnection", "OK");
      default:
        return soapResponse(call.method, "");
    }
  }

  private async pendingCount(): Promise<number> {
    const r = await this.pool.query<{ n: string }>(
      "SELECT count(*) AS n FROM accounting.export_item WHERE status IN ('pending','in_progress')",
    );
    return Number(r.rows[0]?.n ?? 0);
  }

  private async authenticate(user: string, pass: string): Promise<string[]> {
    // Two separate checks, both run, so timing does not reveal which one failed.
    const okUser = same(user, this.settings.userName);
    const okPass = same(pass, this.settings.password);
    if (!(okUser && okPass)) return ["", "nvu"];
    // Forget old sessions.
    const now = Date.now();
    for (const [k, s] of this.sessions) if (now - s.created > SESSION_MS) this.sessions.delete(k);
    // A session that died half-way leaves its item in progress: start it over from the lookup, so a lost reply
    // can never lead to adding the same thing twice.
    await this.pool.query(
      "UPDATE accounting.export_item SET status = 'pending', step = 'query' WHERE status = 'in_progress'",
    );
    const ticket = randomBytes(24).toString("hex");
    this.sessions.set(ticket, { ticket, itemId: null, lastError: "", created: now });
    // Nothing waiting: tell the Web Connector there is no work and not to open QuickBooks at all.
    if ((await this.pendingCount()) === 0) return [ticket, "none"];
    // Always the one named file, never "" (which would mean whatever happens to be open).
    return [ticket, this.settings.companyFile];
  }

  private async sendRequest(ticket: string, companyFileName: string): Promise<string> {
    const s = this.sessions.get(ticket);
    if (!s) return "";
    // Belt and braces: the Web Connector reports which file it actually has open. Anything else stops here.
    if (norm(companyFileName) !== norm(this.settings.companyFile)) {
      s.lastError = `QuickBooks has "${companyFileName}" open, not the test file. Nothing was sent.`;
      return "";
    }
    const item = await this.claimNext();
    if (!item) return "";
    s.itemId = Number(item.id);
    try {
      return await this.requestFor(item);
    } catch (e) {
      await this.fail(Number(item.id), null, e instanceof Error ? e.message : String(e));
      s.itemId = null;
      return await this.sendRequest(ticket, companyFileName);
    }
  }

  private async claimNext(): Promise<ItemRow | null> {
    const r = await this.pool.query<ItemRow>(
      `UPDATE accounting.export_item SET status = 'in_progress', attempts = attempts + 1
        WHERE id = (SELECT id FROM accounting.export_item WHERE status IN ('pending','in_progress')
                     ORDER BY CASE kind WHEN 'preflight' THEN 0 WHEN 'customer' THEN 1 ELSE 2 END, id
                     LIMIT 1 FOR UPDATE SKIP LOCKED)
        RETURNING id::text, kind, subject_id::text, step`,
    );
    return r.rows[0] ?? null;
  }

  /** The request for the item's current step. */
  private async requestFor(item: ItemRow): Promise<string> {
    const rid = `item-${item.id}-${item.step}`;
    if (item.kind === "preflight") return qbPreflightRequest();
    if (item.kind === "customer") {
      const c = await this.pool.query(
        `SELECT c.name, c.phone, c.invoice_email AS email, c.qb_customer_full_name, bt.qb_terms,
                a.address_line1 AS line1, a.address_line2 AS line2, a.city, a.state, a.postal_code
           FROM crm.company c
           LEFT JOIN catalog.billing_terms bt ON bt.id = c.billing_terms_id
           LEFT JOIN LATERAL (SELECT * FROM crm.site s WHERE s.company_id = c.id AND s.deleted_at IS NULL
                          ORDER BY s.is_billing DESC, s.is_default_service DESC, s.id LIMIT 1) a ON true
          WHERE c.id = $1`,
        [item.subject_id],
      );
      const row = c.rows[0];
      if (!row) throw new Error("The company no longer exists");
      const name = qbCustomerName(row.qb_customer_full_name ?? row.name);
      if (item.step === "query") return qbCustomerQuery(rid, name);
      return qbCustomerAdd({
        requestId: rid,
        name,
        companyName: row.name,
        phone: row.phone,
        email: row.email,
        address: {
          line1: row.line1,
          line2: row.line2,
          city: row.city,
          state: row.state,
          postalCode: row.postal_code,
        },
        termsName: row.qb_terms,
      });
    }
    // invoice
    const id = Number(item.subject_id);
    const inv = await this.pool.query<{ invoice_number: string | null; status: string }>(
      "SELECT invoice_number::text, status FROM billing.invoice WHERE id = $1",
      [id],
    );
    const row = inv.rows[0];
    if (!row) throw new Error("The invoice no longer exists");
    if (row.status === "draft" || row.invoice_number === null)
      throw new Error("Only posted invoices can be sent to QuickBooks");
    if (item.step === "query") return qbInvoiceQuery(rid, row.invoice_number);
    const built = await buildQbInvoice(this.pool, id);
    if (!built.xml) throw new Error(`Cannot send yet: ${built.problems.join("; ")}`);
    return built.xml.replace(/requestID="[^"]*"/, `requestID="${esc(rid)}"`);
  }

  private async receiveResponse(
    ticket: string,
    response: string,
    hresult: string,
    message: string,
  ): Promise<number> {
    const s = this.sessions.get(ticket);
    if (!s) return -1;
    const id = s.itemId;
    s.itemId = null;
    if (id === null) return 100;
    if (hresult) {
      s.lastError = message || hresult;
      await this.fail(id, null, `QuickBooks could not process the request: ${message || hresult}`);
      return -1;
    }
    try {
      await this.apply(id, response);
    } catch (e) {
      await this.fail(id, null, e instanceof Error ? e.message : String(e));
    }
    // Less than 100 tells the Web Connector to call sendRequestXML again for the next item.
    return (await this.pendingCount()) > 0 ? 50 : 100;
  }

  private async connectionError(ticket: string, hresult: string, message: string): Promise<string> {
    const s = this.sessions.get(ticket);
    if (s) s.lastError = message || hresult;
    if (s?.itemId != null) {
      await this.fail(s.itemId, null, `Connection problem: ${message || hresult}`);
      s.itemId = null;
    }
    return "done"; // stop; the next scheduled run tries again
  }

  private async fail(id: number, code: number | null, message: string): Promise<void> {
    await this.pool.query(
      `UPDATE accounting.export_item SET status = 'error', error_code = $2, error_message = $3, finished_at = now() WHERE id = $1`,
      [id, code, message.slice(0, 2000)],
    );
  }

  private async apply(id: number, response: string): Promise<void> {
    const r = await this.pool.query<ItemRow & { subject_id: string | null }>(
      "SELECT id::text, kind, subject_id::text, step FROM accounting.export_item WHERE id = $1",
      [id],
    );
    const item = r.rows[0];
    if (!item) return;
    const statuses = qbStatuses(response);

    if (item.kind === "preflight") {
      const bad = statuses.filter((x) => x.code !== 0 && x.code !== 1 && x.code !== 500);
      const report = await this.preflightReport(response);
      await this.pool.query(
        `UPDATE accounting.export_item SET status = 'done', result = $2, finished_at = now(),
                error_message = $3 WHERE id = $1`,
        [
          id,
          JSON.stringify(report),
          bad.length ? bad.map((b) => `${b.requestId}: ${b.message}`).join("; ") : null,
        ],
      );
      return;
    }

    const st = statuses[0];
    if (!st) throw new Error("QuickBooks sent back nothing we could read");

    if (item.step === "query") {
      const found =
        st.code === 0 &&
        (xmlValues(response, "ListID").length > 0 || xmlValues(response, "TxnID").length > 0);
      if (found) {
        // Already there (an earlier attempt, or it was entered by hand): link to it instead of adding a duplicate.
        await this.finish(item, {
          listId: xmlValues(response, "ListID")[0] ?? null,
          txnId: xmlValues(response, "TxnID")[0] ?? null,
          editSeq: xmlValues(response, "EditSequence")[0] ?? null,
          adopted: true,
        });
        return;
      }
      if (st.code === 0 || st.code === 1 || st.code === 500) {
        // Not in QuickBooks yet: add it on the next pass.
        await this.pool.query(
          "UPDATE accounting.export_item SET step = 'add', status = 'pending' WHERE id = $1",
          [id],
        );
        return;
      }
      await this.fail(id, st.code, st.message);
      return;
    }

    // add
    if (st.code !== 0) {
      await this.fail(id, st.code, st.message);
      return;
    }
    await this.finish(item, {
      listId: xmlValues(response, "ListID")[0] ?? null,
      txnId: xmlValues(response, "TxnID")[0] ?? null,
      editSeq: xmlValues(response, "EditSequence")[0] ?? null,
      adopted: false,
    });
  }

  private async finish(
    item: ItemRow,
    f: { listId: string | null; txnId: string | null; editSeq: string | null; adopted: boolean },
  ): Promise<void> {
    await this.pool.query(
      `UPDATE accounting.export_item SET status = 'done', qb_list_id = $2, qb_txn_id = $3, qb_edit_sequence = $4,
              adopted = $5, error_code = NULL, error_message = NULL, finished_at = now() WHERE id = $1`,
      [item.id, f.listId, f.txnId, f.editSeq, f.adopted],
    );
    if (item.kind === "customer" && f.listId) {
      await this.pool.query(
        `UPDATE crm.company SET qb_customer_list_id = $2,
                qb_customer_full_name = COALESCE(qb_customer_full_name, (SELECT left(name, 41) FROM crm.company WHERE id = $1))
          WHERE id = $1`,
        [item.subject_id, f.listId],
      );
    }
    if (item.kind === "invoice" && f.txnId) {
      await this.pool.query(
        "UPDATE billing.invoice SET qb_txn_id = $2, qb_edit_sequence = $3, qb_exported_at = now() WHERE id = $1",
        [item.subject_id, f.txnId, f.editSeq],
      );
    }
  }

  /** Compares what QuickBooks has with what the PSA's mapping needs. */
  private async preflightReport(response: string) {
    const byId = qbResponsesById(response);
    const have: Record<QbPreflightKey, Set<string>> = {
      terms: new Set(),
      taxCodes: new Set(),
      taxItems: new Set(),
      accounts: new Set(),
      templates: new Set(),
      items: new Set(),
    };
    QB_PREFLIGHT_LISTS.forEach((l, i) => {
      for (const v of xmlValues(byId.get(`preflight-${i}`) ?? "", l.field))
        have[l.key].add(v.toLowerCase());
    });
    const col = async (sql: string): Promise<string[]> =>
      (await this.pool.query<{ v: string }>(sql)).rows.map((x) => x.v);
    const need: Array<{ what: string; key: QbPreflightKey; names: string[] }> = [
      {
        what: "Payment terms",
        key: "terms",
        names: await col(
          "SELECT DISTINCT qb_terms AS v FROM catalog.billing_terms WHERE qb_terms IS NOT NULL ORDER BY 1",
        ),
      },
      { what: "Line tax codes", key: "taxCodes", names: [QB_TAXABLE_CODE, QB_NON_TAXABLE_CODE] },
      {
        what: "Sales tax items",
        key: "taxItems",
        names: [
          ...new Set([
            QB_EXEMPT_TAX_ITEM,
            ...(await col(
              "SELECT DISTINCT qb_tax_code AS v FROM catalog.tax_code WHERE qb_tax_code IS NOT NULL ORDER BY 1",
            )),
          ]),
        ],
      },
      { what: "Receivables account", key: "accounts", names: [QB_AR_ACCOUNT] },
      { what: "Invoice template", key: "templates", names: [QB_TEMPLATE] },
      {
        what: "Items on products",
        key: "items",
        names: await col(
          "SELECT DISTINCT qb_item_full_name AS v FROM catalog.product WHERE qb_item_full_name IS NOT NULL ORDER BY 1",
        ),
      },
    ];
    return {
      checkedAt: new Date().toISOString(),
      groups: need.map((n) => ({
        what: n.what,
        found: n.names.filter((x) => have[n.key].has(x.toLowerCase())),
        missing: n.names.filter((x) => !have[n.key].has(x.toLowerCase())),
      })),
      inQuickBooks: Object.fromEntries(
        (Object.keys(have) as QbPreflightKey[]).map((k) => [k, have[k].size]),
      ),
    };
  }
}
