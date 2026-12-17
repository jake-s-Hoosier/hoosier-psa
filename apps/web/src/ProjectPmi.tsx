import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import {
  type ProjectChange,
  type ProjectPmi,
  type ProjectRisk,
  addProjectChange,
  addProjectRisk,
  deleteProjectRisk,
  getProjectPmi,
  projectChangeAction,
  updateProjectRisk,
} from "./api";
import { msg } from "./common";

const money = (v: string | number) =>
  Number(v).toLocaleString("en-US", { style: "currency", currency: "USD" });
const RISK_STATUS: Record<ProjectRisk["status"], string> = {
  open: "Open",
  mitigating: "Being handled",
  occurred: "Happened",
  closed: "Closed",
};
const CHANGE_STATUS: Record<ProjectChange["status"], string> = {
  draft: "Draft",
  submitted: "Waiting for a decision",
  approved: "Approved",
  rejected: "Rejected",
  implemented: "Done",
};
const ROW = { display: "flex", flexWrap: "wrap", gap: "0.5rem", alignItems: "center" } as const;
const GROW = { flex: "1 1 12rem", width: "auto" } as const;
const FIT = { width: "auto" } as const;
const level = (score: number) => (score >= 15 ? "High" : score >= 8 ? "Medium" : "Low");

/** Risk register and change control, shown on a project's Plan card when PMI extras are on. */
export function ProjectPmiPanel({ projectId, canWrite }: { projectId: number; canWrite: boolean }) {
  const [pmi, setPmi] = useState<ProjectPmi | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [rTitle, setRTitle] = useState("");
  const [rProb, setRProb] = useState("3");
  const [rImpact, setRImpact] = useState("3");
  const [rMit, setRMit] = useState("");
  const [cTitle, setCTitle] = useState("");
  const [cReason, setCReason] = useState("");
  const [cCost, setCCost] = useState("");
  const [cDays, setCDays] = useState("");

  const load = useCallback(() => {
    getProjectPmi(projectId)
      .then(setPmi)
      .catch((e) => setError(msg(e)));
  }, [projectId]);
  useEffect(() => {
    load();
  }, [load]);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(msg(e));
    }
  }

  if (!pmi) return error ? <div className="state error">{error}</div> : null;
  const s = pmi.summary;

  return (
    <div className="card card-pad form-stack">
      <b>PMI extras: risks and change control</b>
      <HowTo id="pmi" title="How risks and change requests work">
        <p>
          <b>Risks:</b> list what could go wrong, rate the chance and the damage from 1 to 5, and
          the score (chance times damage) ranks them. 15 and up is high. Note what you will do about
          each one and mark it when it is being handled, has happened or is closed.
        </p>
        <p>
          <b>Change requests:</b> when the customer or the job changes the scope, write it down with
          its cost and schedule effect, submit it, then record the decision. An approved change is a
          record only: it does not edit the fee or the plan, so make those changes yourself and mark
          the request done.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}
      <div className="muted small">
        {s.openRisks} open {s.openRisks === 1 ? "risk" : "risks"} ({s.highRisks} high) ·{" "}
        {s.pendingChanges} {s.pendingChanges === 1 ? "change" : "changes"} waiting · approved
        changes add {money(s.approvedCostImpact)} and {s.approvedScheduleDays} days
      </div>

      <b>Risk register</b>
      {pmi.risks.length === 0 ? (
        <div className="state muted">No risks recorded yet.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th>Risk</th>
              <th className="num">Chance</th>
              <th className="num">Damage</th>
              <th>Level</th>
              <th>Status</th>
              <th>What we will do</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pmi.risks.map((r) => (
              <tr key={r.id}>
                <td>{r.title}</td>
                <td className="num">{r.probability}</td>
                <td className="num">{r.impact}</td>
                <td>
                  {level(r.score)} ({r.score})
                </td>
                <td>
                  {canWrite ? (
                    <select
                      className="input"
                      aria-label={`Status of ${r.title}`}
                      value={r.status}
                      onChange={(e) =>
                        run(() => updateProjectRisk(projectId, r.id, { status: e.target.value }))
                      }
                    >
                      {Object.entries(RISK_STATUS).map(([k, v]) => (
                        <option key={k} value={k}>
                          {v}
                        </option>
                      ))}
                    </select>
                  ) : (
                    RISK_STATUS[r.status]
                  )}
                </td>
                <td className="small">{r.mitigation ?? ""}</td>
                <td>
                  {canWrite && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => run(() => deleteProjectRisk(projectId, r.id))}
                    >
                      Delete
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <div className="field-row" style={ROW}>
          <input
            className="input"
            style={GROW}
            placeholder="New risk"
            value={rTitle}
            onChange={(e) => setRTitle(e.target.value)}
          />
          <select
            className="input"
            aria-label="Chance 1 to 5"
            value={rProb}
            onChange={(e) => setRProb(e.target.value)}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                Chance {n}
              </option>
            ))}
          </select>
          <select
            className="input"
            aria-label="Damage 1 to 5"
            value={rImpact}
            onChange={(e) => setRImpact(e.target.value)}
          >
            {[1, 2, 3, 4, 5].map((n) => (
              <option key={n} value={n}>
                Damage {n}
              </option>
            ))}
          </select>
          <input
            className="input"
            style={GROW}
            placeholder="What we will do (optional)"
            value={rMit}
            onChange={(e) => setRMit(e.target.value)}
          />
          <button
            type="button"
            className="btn small"
            disabled={!rTitle.trim()}
            onClick={() =>
              run(async () => {
                await addProjectRisk(projectId, {
                  title: rTitle.trim(),
                  probability: Number(rProb),
                  impact: Number(rImpact),
                  mitigation: rMit.trim() || null,
                });
                setRTitle("");
                setRMit("");
              })
            }
          >
            Add risk
          </button>
        </div>
      )}

      <b>Change requests</b>
      {pmi.changes.length === 0 ? (
        <div className="state muted">No change requests yet.</div>
      ) : (
        <table className="table">
          <thead>
            <tr>
              <th className="num">#</th>
              <th>Change</th>
              <th className="num">Cost</th>
              <th className="num">Days</th>
              <th>Status</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {pmi.changes.map((c) => (
              <tr key={c.id}>
                <td className="num">{c.number}</td>
                <td>
                  {c.title}
                  {c.reason && <div className="muted small">{c.reason}</div>}
                  {c.decidedBy && (
                    <div className="muted small">
                      Decided by {c.decidedBy}
                      {c.decisionNote ? `: ${c.decisionNote}` : ""}
                    </div>
                  )}
                </td>
                <td className="num">{money(c.costImpact)}</td>
                <td className="num">{c.scheduleImpactDays}</td>
                <td>{CHANGE_STATUS[c.status]}</td>
                <td>
                  {canWrite && c.status === "draft" && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => run(() => projectChangeAction(projectId, c.id, "submit"))}
                    >
                      Submit
                    </button>
                  )}
                  {canWrite && c.status === "submitted" && (
                    <>
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          run(() =>
                            projectChangeAction(projectId, c.id, "decide", {
                              decision: "approved",
                            }),
                          )
                        }
                      >
                        Approve
                      </button>{" "}
                      <button
                        type="button"
                        className="btn small"
                        onClick={() =>
                          run(() =>
                            projectChangeAction(projectId, c.id, "decide", {
                              decision: "rejected",
                            }),
                          )
                        }
                      >
                        Reject
                      </button>
                    </>
                  )}
                  {canWrite && c.status === "approved" && (
                    <button
                      type="button"
                      className="btn small"
                      onClick={() => run(() => projectChangeAction(projectId, c.id, "implement"))}
                    >
                      Mark done
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {canWrite && (
        <div className="field-row" style={ROW}>
          <input
            className="input"
            style={GROW}
            placeholder="New change request"
            value={cTitle}
            onChange={(e) => setCTitle(e.target.value)}
          />
          <input
            className="input"
            style={GROW}
            placeholder="Why (optional)"
            value={cReason}
            onChange={(e) => setCReason(e.target.value)}
          />
          <input
            className="input"
            style={{ width: 110 }}
            inputMode="decimal"
            placeholder="Cost $"
            value={cCost}
            onChange={(e) => setCCost(e.target.value)}
          />
          <input
            className="input"
            style={{ width: 90 }}
            inputMode="numeric"
            placeholder="Days"
            value={cDays}
            onChange={(e) => setCDays(e.target.value)}
          />
          <button
            type="button"
            className="btn small"
            disabled={!cTitle.trim()}
            onClick={() =>
              run(async () => {
                await addProjectChange(projectId, {
                  title: cTitle.trim(),
                  reason: cReason.trim() || null,
                  costImpact: cCost ? Number(cCost) : 0,
                  scheduleImpactDays: cDays ? Number(cDays) : 0,
                  submit: true,
                });
                setCTitle("");
                setCReason("");
                setCCost("");
                setCDays("");
              })
            }
          >
            Submit change
          </button>
        </div>
      )}
    </div>
  );
}
