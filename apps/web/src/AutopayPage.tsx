import type { Company } from "@hoosier/shared";
import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import {
  type AutopayCharge,
  type AutopayEnrolment,
  type AutopayMethod,
  createAutopayEnrolment,
  createAutopayMethod,
  listAutopayCharges,
  listAutopayEnrolments,
  listAutopayMethods,
  listCompanies,
  planAutopay,
  updateAutopayEnrolment,
} from "./api";
import { msg } from "./common";

const TIMING: Record<string, string> = {
  on_posting: "When the invoice is posted",
  on_due_date: "On the due date",
  days_before_due: "Days before the due date",
};
const CHARGE_STATUS: Record<string, string> = {
  scheduled: "Scheduled",
  processing: "In progress",
  succeeded: "Paid",
  failed: "Failed (will retry)",
  held: "Held for a person",
  canceled: "Canceled",
};
const money = (n: number) => n.toLocaleString("en-US", { style: "currency", currency: "USD" });

export function AutopayPage({ canManage }: { canManage: boolean }) {
  const [methods, setMethods] = useState<AutopayMethod[]>([]);
  const [enrolments, setEnrolments] = useState<AutopayEnrolment[]>([]);
  const [charges, setCharges] = useState<AutopayCharge[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  // new payment method
  const [search, setSearch] = useState("");
  const [found, setFound] = useState<Company[]>([]);
  const [companyId, setCompanyId] = useState("");
  const [kind, setKind] = useState<"card" | "ach">("card");
  const [provider, setProvider] = useState("wisepay");
  const [token, setToken] = useState("");
  const [brand, setBrand] = useState("");
  const [lastFour, setLastFour] = useState("");
  const [expMonth, setExpMonth] = useState("");
  const [expYear, setExpYear] = useState("");

  // new enrolment
  const [methodId, setMethodId] = useState("");
  const [timing, setTiming] = useState("on_due_date");
  const [daysBefore, setDaysBefore] = useState("3");
  const [maxAmount, setMaxAmount] = useState("");
  const [who, setWho] = useState("");
  const [source, setSource] = useState("paper");
  const [note, setNote] = useState("");

  const load = useCallback(() => {
    Promise.all([listAutopayMethods(), listAutopayEnrolments(), listAutopayCharges()])
      .then(([m, e, c]) => {
        setMethods(m.items);
        setEnrolments(e.items);
        setCharges(c.items);
      })
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    if (search.trim().length < 2) {
      setFound([]);
      return;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => {
      listCompanies(search, ctl.signal)
        .then((r) => setFound(r.items))
        .catch(() => setFound([]));
    }, 250);
    return () => {
      clearTimeout(timer);
      ctl.abort();
    };
  }, [search]);

  const run = async (fn: () => Promise<unknown>, done?: string) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
      load();
    } catch (e) {
      setError(msg(e));
    }
  };

  const usable = methods.filter((m) => m.status === "active");
  const enrolled = new Set(
    enrolments.filter((e) => e.status !== "canceled").map((e) => e.companyId),
  );

  return (
    <div className="form-stack">
      <div className="page-header">
        <h2>Autopay</h2>
        {canManage && (
          <button
            type="button"
            className="btn"
            onClick={() =>
              run(async () => {
                const r = await planAutopay();
                setNotice(
                  `Planned ${r.scheduled} charge(s), held ${r.held} for a person, canceled ${r.canceled} that no longer apply.`,
                );
              })
            }
          >
            Plan charges for open invoices
          </button>
        )}
      </div>
      <HowTo id="autopay" title="How autopay works">
        <p>
          A customer gives permission to be charged. You record who agreed, how (paper, phone,
          email, portal) and when, and which saved payment method to use. Only the provider's token
          is kept: never a card or bank number.
        </p>
        <p>
          "Plan charges" looks at open invoices for enrolled customers and schedules a charge for
          each, on the day the customer's timing says. An invoice bigger than the customer's maximum
          is held for a person. If a charge fails it is tried again 3 days later and 7 days after
          that, then autopay pauses for that customer so someone can follow up.
        </p>
        <p>
          <strong>No payment provider is connected yet</strong> (WisePay for cards and Global
          Payments for ACH come later), so nothing is actually charged. Charges stay scheduled.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}
      {notice && <div className="state">{notice}</div>}

      <div className="card card-pad form-stack">
        <h3>Customers on autopay</h3>
        {enrolments.length === 0 && <div className="state">No one is enrolled yet.</div>}
        {enrolments.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Method</th>
                <th>When charged</th>
                <th>Maximum</th>
                <th>Permission</th>
                <th>Status</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {enrolments.map((e) => (
                <tr key={e.id}>
                  <td>{e.company}</td>
                  <td>
                    {e.kind === "card" ? "Card" : "Bank (ACH)"} {e.brand ?? ""}{" "}
                    {e.lastFour ? `ending ${e.lastFour}` : ""}
                  </td>
                  <td>
                    {e.timing === "days_before_due"
                      ? `${e.daysBefore} days before due`
                      : TIMING[e.timing]}
                  </td>
                  <td>{e.maxAmount === null ? "None" : money(e.maxAmount)}</td>
                  <td className="small">
                    {e.authorizedByName}, {e.authorizationSource}, {e.authorizedAt.slice(0, 10)}
                  </td>
                  <td>
                    {e.status === "active"
                      ? "Active"
                      : e.status === "paused"
                        ? "Paused"
                        : "Canceled"}
                    {e.pausedReason && <div className="muted small">{e.pausedReason}</div>}
                  </td>
                  <td className="num">
                    {canManage && e.status === "active" && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          run(() => updateAutopayEnrolment(e.id, { status: "paused" }))
                        }
                      >
                        Pause
                      </button>
                    )}
                    {canManage && e.status === "paused" && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          run(() => updateAutopayEnrolment(e.id, { status: "active" }))
                        }
                      >
                        Resume
                      </button>
                    )}{" "}
                    {canManage && e.status !== "canceled" && (
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          run(() => updateAutopayEnrolment(e.id, { status: "canceled" }))
                        }
                      >
                        Cancel
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card card-pad form-stack">
        <h3>Charges</h3>
        {charges.length === 0 && (
          <div className="state">
            Nothing scheduled. Use "Plan charges for open invoices" once customers are enrolled.
          </div>
        )}
        {charges.length > 0 && (
          <table className="table">
            <thead>
              <tr>
                <th>Customer</th>
                <th>Invoice</th>
                <th>Date</th>
                <th>Try</th>
                <th className="num">Amount</th>
                <th>Status</th>
              </tr>
            </thead>
            <tbody>
              {charges.map((c) => (
                <tr key={c.id}>
                  <td>{c.company}</td>
                  <td>{c.invoiceNumber ?? c.invoiceId}</td>
                  <td>{c.scheduledFor}</td>
                  <td>{c.attempt}</td>
                  <td className="num">{money(c.amount)}</td>
                  <td>
                    {CHARGE_STATUS[c.status] ?? c.status}
                    {c.failureMessage && <div className="muted small">{c.failureMessage}</div>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {canManage && (
        <>
          <div className="card card-pad form-stack">
            <h3>Step 1: save a payment method</h3>
            <p className="muted small">
              Paste the provider's token for the customer's card or bank account. Never type a full
              card or bank number here: only the last four digits.
            </p>
            <div className="field-row">
              <label>
                Find the customer
                <input
                  className="input"
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                />
              </label>
              <label>
                Customer
                <select
                  className="input"
                  value={companyId}
                  onChange={(e) => setCompanyId(e.target.value)}
                >
                  <option value="">Choose...</option>
                  {found.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Type
                <select
                  className="input"
                  value={kind}
                  onChange={(e) => setKind(e.target.value as "card" | "ach")}
                >
                  <option value="card">Card</option>
                  <option value="ach">Bank account (ACH)</option>
                </select>
              </label>
              <label>
                Provider
                <select
                  className="input"
                  value={provider}
                  onChange={(e) => setProvider(e.target.value)}
                >
                  <option value="wisepay">WisePay</option>
                  <option value="global_payments">Global Payments</option>
                  <option value="stripe">Stripe</option>
                </select>
              </label>
            </div>
            <div className="field-row">
              <label>
                Provider token
                <input className="input" value={token} onChange={(e) => setToken(e.target.value)} />
              </label>
              <label>
                Brand or bank
                <input className="input" value={brand} onChange={(e) => setBrand(e.target.value)} />
              </label>
              <label>
                Last four
                <input
                  className="input"
                  maxLength={4}
                  style={{ width: "5rem" }}
                  value={lastFour}
                  onChange={(e) => setLastFour(e.target.value.replace(/\D/g, ""))}
                />
              </label>
              {kind === "card" && (
                <>
                  <label>
                    Expires (month)
                    <input
                      className="input"
                      type="number"
                      min={1}
                      max={12}
                      style={{ width: "5rem" }}
                      value={expMonth}
                      onChange={(e) => setExpMonth(e.target.value)}
                    />
                  </label>
                  <label>
                    (year)
                    <input
                      className="input"
                      type="number"
                      min={2024}
                      max={2100}
                      style={{ width: "6rem" }}
                      value={expYear}
                      onChange={(e) => setExpYear(e.target.value)}
                    />
                  </label>
                </>
              )}
              <button
                type="button"
                className="btn primary"
                disabled={!companyId || !token.trim()}
                onClick={() =>
                  run(async () => {
                    await createAutopayMethod({
                      companyId: Number(companyId),
                      provider,
                      kind,
                      providerToken: token.trim(),
                      brand: brand || null,
                      lastFour: lastFour || null,
                      expMonth: kind === "card" && expMonth ? Number(expMonth) : null,
                      expYear: kind === "card" && expYear ? Number(expYear) : null,
                      isDefault: true,
                    });
                    setToken("");
                    setBrand("");
                    setLastFour("");
                    setExpMonth("");
                    setExpYear("");
                  }, "Payment method saved. Now enrol the customer in step 2.")
                }
              >
                Save method
              </button>
            </div>
          </div>

          <div className="card card-pad form-stack">
            <h3>Step 2: record the customer's permission and enrol</h3>
            <div className="field-row">
              <label>
                Saved method
                <select
                  className="input"
                  value={methodId}
                  onChange={(e) => setMethodId(e.target.value)}
                >
                  <option value="">Choose...</option>
                  {usable
                    .filter((m) => !enrolled.has(m.companyId))
                    .map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.company}: {m.kind === "card" ? "Card" : "ACH"} {m.brand ?? ""}{" "}
                        {m.lastFour ?? ""}
                      </option>
                    ))}
                </select>
              </label>
              <label>
                Charge
                <select
                  className="input"
                  value={timing}
                  onChange={(e) => setTiming(e.target.value)}
                >
                  {Object.entries(TIMING).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </label>
              {timing === "days_before_due" && (
                <label>
                  Days before
                  <input
                    className="input"
                    type="number"
                    min={1}
                    max={60}
                    style={{ width: "5rem" }}
                    value={daysBefore}
                    onChange={(e) => setDaysBefore(e.target.value)}
                  />
                </label>
              )}
              <label>
                Maximum per invoice (optional)
                <input
                  className="input"
                  type="number"
                  min={0}
                  value={maxAmount}
                  onChange={(e) => setMaxAmount(e.target.value)}
                />
              </label>
            </div>
            <div className="field-row">
              <label>
                Who gave permission
                <input className="input" value={who} onChange={(e) => setWho(e.target.value)} />
              </label>
              <label>
                How
                <select
                  className="input"
                  value={source}
                  onChange={(e) => setSource(e.target.value)}
                >
                  <option value="paper">Signed form</option>
                  <option value="phone">Phone</option>
                  <option value="email">Email</option>
                  <option value="portal">Customer portal</option>
                  <option value="carried_over">Carried over from ConnectWise</option>
                </select>
              </label>
              <label>
                Reference (form, call or email)
                <input className="input" value={note} onChange={(e) => setNote(e.target.value)} />
              </label>
              <button
                type="button"
                className="btn primary"
                disabled={!methodId || !who.trim()}
                onClick={() =>
                  run(async () => {
                    const m = usable.find((x) => x.id === Number(methodId));
                    if (!m) return;
                    await createAutopayEnrolment({
                      companyId: m.companyId,
                      paymentMethodId: m.id,
                      timing,
                      daysBefore: timing === "days_before_due" ? Number(daysBefore) : null,
                      maxAmount: maxAmount ? Number(maxAmount) : null,
                      authorizedByName: who.trim(),
                      authorizationSource: source,
                      authorizationNote: note || null,
                    });
                    setMethodId("");
                    setWho("");
                    setNote("");
                    setMaxAmount("");
                  }, "Customer enrolled.")
                }
              >
                Enrol customer
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
