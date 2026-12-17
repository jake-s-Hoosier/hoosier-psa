import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import {
  type AiaOverview,
  addChangeOrder,
  addSovLine,
  billAiaDraft,
  deleteSovLine,
  discardAiaDraft,
  getAia,
  openAiaPdf,
  saveAiaDraft,
  setAiaSettings,
} from "./api";
import { msg } from "./common";
import { Link } from "./router";

const usd = (s: string | number) =>
  Number(s).toLocaleString("en-US", { style: "currency", currency: "USD" });

interface Entry {
  work: string;
  stored: string;
}

/** AIA-style progress billing with retainage: schedule of values, pay applications, retainage held and released. */
export function ProjectAiaPanel(props: { projectId: number; canWrite: boolean; canBill: boolean }) {
  const { projectId, canWrite, canBill } = props;
  const [o, setO] = useState<AiaOverview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pct, setPct] = useState("10");
  const [desc, setDesc] = useState("");
  const [value, setValue] = useState("");
  const [periodTo, setPeriodTo] = useState(new Date().toISOString().slice(0, 10));
  const [release, setRelease] = useState("0");
  const [entries, setEntries] = useState<Record<number, Entry>>({});
  const [coTitle, setCoTitle] = useState("");
  const [coAmount, setCoAmount] = useState("");
  const [coLine, setCoLine] = useState("0");

  const apply = useCallback((next: AiaOverview) => {
    setO(next);
    setPct(String(next.settings.retainagePct));
    if (next.draft) {
      setPeriodTo(next.draft.periodTo);
      setRelease(String(Number(next.draft.retainageRelease)));
    }
    const e: Record<number, Entry> = {};
    for (const l of next.current.lines)
      e[l.sovLineId] = {
        work: Number(l.work) ? String(Number(l.work)) : "",
        stored: Number(l.stored) ? String(Number(l.stored)) : "",
      };
    setEntries(e);
  }, []);

  const load = useCallback(() => {
    getAia(projectId)
      .then(apply)
      .catch((e) => setError(msg(e)));
  }, [projectId, apply]);
  useEffect(() => {
    load();
  }, [load]);

  const run = async (fn: () => Promise<AiaOverview>, done?: string) => {
    setError(null);
    setNotice(null);
    try {
      apply(await fn());
      if (done) setNotice(done);
    } catch (e) {
      setError(msg(e));
    }
  };

  if (!o) return <div className="state">{error ?? "Loading..."}</div>;
  const on = o.settings.aiaBilling;
  const saveDraft = () =>
    saveAiaDraft(projectId, {
      periodTo,
      retainageRelease: Number(release) || 0,
      lines: o.current.lines.map((l) => ({
        sovLineId: l.sovLineId,
        workThisPeriod: Number(entries[l.sovLineId]?.work) || 0,
        storedThisPeriod: Number(entries[l.sovLineId]?.stored) || 0,
      })),
    });

  return (
    <div className="form-stack">
      <HowTo id="project-aia" title="How AIA progress billing works">
        <p>
          For a fixed-fee project the project manager can bill like a construction contract. Split
          the fee into a schedule of values (equipment, labor, programming). Each month, enter the
          work completed on each line and any materials stored. The system holds back the retainage
          percentage and bills the rest. When the customer agrees, release the retainage on a later
          application.
        </p>
        <p>
          A billed application becomes a draft invoice you review and post like any other. Work on
          the project is still tracked on tickets and time as usual.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}
      {notice && <div className="state">{notice}</div>}

      {!on && (
        <div className="card card-pad form-stack">
          <strong>AIA progress billing is off for this project</strong>
          {o.settings.billingMethod !== "fixed_fee" ? (
            <p className="muted small">
              It needs a fixed-fee project. Change the billing method above first.
            </p>
          ) : canWrite ? (
            <div className="field-row">
              <label>
                Retainage held back (%)
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={100}
                  step="0.5"
                  style={{ width: "6rem" }}
                  value={pct}
                  onChange={(e) => setPct(e.target.value)}
                />
              </label>
              <button
                type="button"
                className="btn primary"
                onClick={() =>
                  run(
                    () =>
                      setAiaSettings(projectId, {
                        aiaBilling: true,
                        retainagePct: Number(pct) || 0,
                      }),
                    "AIA billing is on. Add the schedule of values.",
                  )
                }
              >
                Turn on AIA billing
              </button>
            </div>
          ) : (
            <p className="muted small">A project manager can turn this on.</p>
          )}
        </div>
      )}

      {on && (
        <>
          <div className="card card-pad form-stack">
            <div className="field-row">
              <strong>Contract {o.contractSum ? usd(o.contractSum) : "(no fee entered)"}</strong>
              <span>Retainage rate {o.settings.retainagePct}%</span>
              <span>Retainage held now {usd(o.retainageHeld)}</span>
              <span>Schedule of values {usd(o.sovTotal)}</span>
            </div>
            {!o.sovMatchesContract && (
              <div className="state error">
                The schedule of values ({usd(o.sovTotal)}) does not equal the contract (
                {o.contractSum ? usd(o.contractSum) : "none"}). Adjust the lines so they add up.
              </div>
            )}
            {canWrite && !o.applications.length && (
              <div className="field-row">
                <label>
                  Retainage (%)
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={100}
                    step="0.5"
                    style={{ width: "6rem" }}
                    value={pct}
                    onChange={(e) => setPct(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn small"
                  onClick={() =>
                    run(
                      () => setAiaSettings(projectId, { retainagePct: Number(pct) || 0 }),
                      "Retainage rate saved.",
                    )
                  }
                >
                  Save rate
                </button>
              </div>
            )}
          </div>

          <div className="card card-pad form-stack">
            <strong>
              {o.draft ? `Application ${o.draft.appNo}: work completed` : "Schedule of values"}
            </strong>
            {o.current.lines.length === 0 && (
              <div className="state">No lines yet. Add the first below.</div>
            )}
            {o.current.lines.length > 0 && (
              <table className="table">
                <thead>
                  <tr>
                    <th>Item</th>
                    <th className="num">Scheduled value</th>
                    <th className="num">Previously billed</th>
                    {canWrite && <th>Work this period</th>}
                    {canWrite && <th>Stored materials</th>}
                    <th className="num">Completed to date</th>
                    <th className="num">%</th>
                    <th className="num">Balance</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {o.current.lines.map((l) => (
                    <tr key={l.sovLineId}>
                      <td>{l.description}</td>
                      <td className="num">{usd(l.scheduledValue)}</td>
                      <td className="num">{usd(l.previouslyBilled)}</td>
                      {canWrite && (
                        <td>
                          <input
                            className="input"
                            type="number"
                            min={0}
                            style={{ width: "8rem" }}
                            value={entries[l.sovLineId]?.work ?? ""}
                            onChange={(e) =>
                              setEntries({
                                ...entries,
                                [l.sovLineId]: {
                                  work: e.target.value,
                                  stored: entries[l.sovLineId]?.stored ?? "",
                                },
                              })
                            }
                          />
                        </td>
                      )}
                      {canWrite && (
                        <td>
                          <input
                            className="input"
                            type="number"
                            min={0}
                            style={{ width: "8rem" }}
                            value={entries[l.sovLineId]?.stored ?? ""}
                            onChange={(e) =>
                              setEntries({
                                ...entries,
                                [l.sovLineId]: {
                                  work: entries[l.sovLineId]?.work ?? "",
                                  stored: e.target.value,
                                },
                              })
                            }
                          />
                        </td>
                      )}
                      <td className="num">{usd(l.completedToDate)}</td>
                      <td className="num">{l.percentComplete}%</td>
                      <td className="num">{usd(l.balanceToFinish)}</td>
                      <td className="num">
                        {canWrite && !o.applications.length && (
                          <button
                            type="button"
                            className="btn small"
                            onClick={() => run(() => deleteSovLine(projectId, l.sovLineId))}
                          >
                            Remove
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}

            {canWrite && o.current.lines.length > 0 && (
              <>
                <div className="field-row">
                  <label>
                    Billed through
                    <input
                      className="input"
                      type="date"
                      value={periodTo}
                      onChange={(e) => setPeriodTo(e.target.value)}
                    />
                  </label>
                  <label>
                    Release retainage now
                    <input
                      className="input"
                      type="number"
                      min={0}
                      style={{ width: "8rem" }}
                      value={release}
                      onChange={(e) => setRelease(e.target.value)}
                    />
                  </label>
                  <button
                    type="button"
                    className="btn"
                    onClick={() => run(saveDraft, "Figures updated.")}
                  >
                    {o.draft ? "Recalculate" : "Start an application"}
                  </button>
                  {o.draft && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() =>
                        run(() => discardAiaDraft(projectId), "Application discarded.")
                      }
                    >
                      Discard
                    </button>
                  )}
                </div>
                {o.draft && (
                  <div className="card card-pad form-stack">
                    <strong>Summary for application {o.draft.appNo}</strong>
                    <table className="table">
                      <tbody>
                        <tr>
                          <td>Billed this period</td>
                          <td className="num">{usd(o.current.thisPeriod)}</td>
                        </tr>
                        <tr>
                          <td>Total completed and stored to date</td>
                          <td className="num">{usd(o.current.grossToDate)}</td>
                        </tr>
                        <tr>
                          <td>Retainage earned to date ({o.settings.retainagePct}%)</td>
                          <td className="num">{usd(o.current.retainageEarned)}</td>
                        </tr>
                        <tr>
                          <td>Retainage released</td>
                          <td className="num">{usd(o.current.retainageReleased)}</td>
                        </tr>
                        <tr>
                          <td>Retainage held after this application</td>
                          <td className="num">{usd(o.current.retainageHeld)}</td>
                        </tr>
                        <tr>
                          <td>
                            <strong>Current payment due</strong>
                          </td>
                          <td className="num">
                            <strong>{usd(o.current.currentDue)}</strong>
                          </td>
                        </tr>
                      </tbody>
                    </table>
                    {o.current.errors.map((er) => (
                      <div key={er} className="state error">
                        {er}
                      </div>
                    ))}
                    {canBill && (
                      <div>
                        <button
                          type="button"
                          className="btn primary"
                          disabled={o.current.errors.length > 0}
                          onClick={() =>
                            run(async () => {
                              const r = await billAiaDraft(projectId);
                              return r;
                            }, "Draft invoice created. Review and post it on the Billing page.")
                          }
                        >
                          Create draft invoice
                        </button>
                        <span className="muted small">
                          {" "}
                          Save with "Recalculate" first if you changed any numbers.
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}
          </div>

          {canWrite && !o.applications.length && !o.draft && (
            <div className="card card-pad form-stack">
              <strong>Add a line to the schedule of values</strong>
              <div className="field-row">
                <label>
                  Description
                  <input className="input" value={desc} onChange={(e) => setDesc(e.target.value)} />
                </label>
                <label>
                  Scheduled value
                  <input
                    className="input"
                    type="number"
                    min={0}
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                  />
                </label>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!desc.trim() || !(Number(value) > 0)}
                  onClick={() =>
                    run(async () => {
                      const r = await addSovLine(projectId, {
                        description: desc.trim(),
                        scheduledValue: Number(value),
                      });
                      setDesc("");
                      setValue("");
                      return r;
                    })
                  }
                >
                  Add line
                </button>
              </div>
            </div>
          )}

          <div className="card card-pad form-stack">
            <strong>Change orders</strong>
            <p className="muted small">
              An agreed change to the contract. It changes the contract sum and the schedule of
              values together: added work becomes a new line, a reduction comes off the line you
              pick. Bills already made are never rewritten.
            </p>
            {o.changeOrders.length > 0 && (
              <table className="table">
                <thead>
                  <tr>
                    <th className="num">#</th>
                    <th>Change</th>
                    <th>Date</th>
                    <th>Line</th>
                    <th className="num">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {o.changeOrders.map((c) => (
                    <tr key={c.id}>
                      <td className="num">{c.number}</td>
                      <td>{c.title}</td>
                      <td>{c.approvedOn}</td>
                      <td>
                        {c.sovLineNo}
                        {c.addedLine ? " (new)" : ""}
                      </td>
                      <td className="num">{usd(c.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            {o.changeOrders.length > 0 && (
              <div className="muted small">
                Original contract {o.originalContract ? usd(o.originalContract) : ""} plus change
                orders {usd(o.netChangeOrders)} = {o.contractSum ? usd(o.contractSum) : ""}
              </div>
            )}
            {canWrite && !o.draft && (
              <div className="field-row">
                <input
                  className="input"
                  placeholder="What changed"
                  value={coTitle}
                  onChange={(e) => setCoTitle(e.target.value)}
                />
                <input
                  className="input"
                  style={{ width: "9rem" }}
                  type="number"
                  placeholder="Amount (+ or -)"
                  value={coAmount}
                  onChange={(e) => setCoAmount(e.target.value)}
                />
                <select
                  className="input"
                  aria-label="Line"
                  value={coLine}
                  onChange={(e) => setCoLine(e.target.value)}
                >
                  <option value="0">Add as a new line</option>
                  {o.current.lines.map((l) => (
                    <option key={l.sovLineId} value={l.sovLineId}>
                      Change {l.description}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className="btn small"
                  disabled={!coTitle.trim() || !Number(coAmount)}
                  onClick={() =>
                    run(async () => {
                      const r = await addChangeOrder(projectId, {
                        title: coTitle.trim(),
                        amount: Number(coAmount),
                        ...(Number(coLine) ? { sovLineId: Number(coLine) } : {}),
                      });
                      setCoTitle("");
                      setCoAmount("");
                      return r;
                    }, "Change order added. The contract sum and schedule of values moved together.")
                  }
                >
                  Add change order
                </button>
              </div>
            )}
            {o.draft && (
              <p className="muted small">
                Bill or discard the open application before adding a change order.
              </p>
            )}
          </div>
          {o.applications.length > 0 && (
            <div className="card card-pad form-stack">
              <strong>Applications billed</strong>
              <table className="table">
                <thead>
                  <tr>
                    <th>No.</th>
                    <th>Through</th>
                    <th className="num">Completed to date</th>
                    <th className="num">Retainage held</th>
                    <th className="num">Payment due</th>
                    <th>Invoice</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {o.applications.map((a) => (
                    <tr key={a.id}>
                      <td>{a.appNo}</td>
                      <td>{a.periodTo}</td>
                      <td className="num">{usd(a.grossToDate)}</td>
                      <td className="num">{usd(a.retainageHeld)}</td>
                      <td className="num">{usd(a.currentDue)}</td>
                      <td>
                        <Link to={`/billing/${a.invoiceId}`}>
                          {a.invoiceNumber ?? "Draft invoice"}
                        </Link>
                        {a.invoiceNumber === null && a.invoiceStatus === "draft"
                          ? ""
                          : ` (${a.invoiceStatus})`}
                      </td>
                      <td>
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => openAiaPdf(projectId, a.id).catch((e) => setError(msg(e)))}
                        >
                          Print PDF
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}
    </div>
  );
}
