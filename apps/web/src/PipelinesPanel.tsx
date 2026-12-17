import type { SalesStage } from "@hoosier/shared";
import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import {
  type SalesPipeline,
  addPipelineStage,
  createSalesPipeline,
  listSalesPipelines,
  listSalesStages,
  updateSalesPipeline,
  updateSalesStage,
} from "./api";
import { msg } from "./common";

const usd = (v: string | number) =>
  Number(v).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    maximumFractionDigits: 0,
  });

/** Parses "Name, 40" lines into stages. The percent is the chance of winning at that stage (default 10). */
function parseStages(text: string): Array<{ name: string; probability: number }> {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const m = l.match(/^(.*?)[,:]\s*(\d{1,3})\s*%?$/);
      return m
        ? { name: (m[1] ?? "").trim(), probability: Math.min(100, Number(m[2])) }
        : { name: l, probability: 10 };
    });
}

/** Add and tune sales pipelines. Each pipeline gets its own Won and Lost stage automatically. */
export function PipelinesPanel({ onClose }: { onClose: () => void }) {
  const [pipelines, setPipelines] = useState<SalesPipeline[]>([]);
  const [stages, setStages] = useState<SalesStage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [stageText, setStageText] = useState("Qualify, 10\nProposal sent, 50\nNegotiation, 75");
  const [newStage, setNewStage] = useState<Record<number, { name: string; p: string }>>({});

  const load = useCallback(() => {
    Promise.all([listSalesPipelines(), listSalesStages()])
      .then(([p, s]) => {
        setPipelines(p.items);
        setStages(s.items);
      })
      .catch((e) => setError(msg(e)));
  }, []);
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

  return (
    <dialog
      open
      className="dialog"
      aria-label="Sales pipelines"
      style={{ maxWidth: 760, width: "92vw" }}
    >
      <div className="field-row">
        <h3>Sales pipelines</h3>
        <button type="button" className="btn" onClick={onClose}>
          Close
        </button>
      </div>
      <HowTo id="pipelines" title="How pipelines work">
        <p>
          A pipeline is a path a deal follows from first contact to won or lost. Use one per kind of
          selling, for example commercial jobs, grant-funded work and renewals. Each has its own
          stages and win chances (the percent counts toward the weighted pipeline total). Every
          pipeline automatically gets its own Won and Lost stage. A stage or pipeline cannot be
          switched off while opportunities are in it.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}

      {pipelines.map((p) => {
        const mine = stages.filter((s) => s.pipelineId === p.id);
        const ns = newStage[p.id] ?? { name: "", p: "20" };
        return (
          <div className="card card-pad" key={p.id} style={{ opacity: p.isActive ? 1 : 0.6 }}>
            <div className="field-row">
              <b>
                {p.name}
                {p.isDefault ? " (default)" : ""}
                {p.isActive ? "" : " (off)"}
              </b>
              <span className="muted small">
                {p.openCount} open, {usd(p.openAmount)}
              </span>
              {!p.isDefault && (
                <button
                  type="button"
                  className="btn small"
                  onClick={() => run(() => updateSalesPipeline(p.id, { isActive: !p.isActive }))}
                >
                  {p.isActive ? "Switch off" : "Switch on"}
                </button>
              )}
            </div>
            <table className="table">
              <thead>
                <tr>
                  <th>Stage</th>
                  <th className="num">Win chance %</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {mine.map((s) => (
                  <tr key={s.id}>
                    <td>{s.name}</td>
                    <td className="num">
                      {s.isWon || s.isLost ? (
                        s.probability
                      ) : (
                        <input
                          className="input"
                          style={{ width: 70 }}
                          defaultValue={s.probability}
                          inputMode="numeric"
                          aria-label={`Win chance for ${s.name}`}
                          onBlur={(e) => {
                            const v = Number(e.target.value);
                            if (Number.isInteger(v) && v >= 0 && v <= 100 && v !== s.probability)
                              run(() => updateSalesStage(s.id, { probability: v }));
                          }}
                        />
                      )}
                    </td>
                    <td>
                      {!s.isWon && !s.isLost && (
                        <button
                          type="button"
                          className="btn small"
                          onClick={() => run(() => updateSalesStage(s.id, { isActive: false }))}
                        >
                          Remove
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            <div className="field-row">
              <input
                className="input"
                placeholder="New stage name"
                value={ns.name}
                onChange={(e) =>
                  setNewStage({ ...newStage, [p.id]: { ...ns, name: e.target.value } })
                }
              />
              <input
                className="input"
                style={{ width: 70 }}
                inputMode="numeric"
                value={ns.p}
                aria-label="Win chance percent"
                onChange={(e) => setNewStage({ ...newStage, [p.id]: { ...ns, p: e.target.value } })}
              />
              <button
                type="button"
                className="btn small"
                disabled={!ns.name.trim()}
                onClick={() =>
                  run(async () => {
                    await addPipelineStage(p.id, {
                      name: ns.name.trim(),
                      probability: Number(ns.p) || 0,
                    });
                    setNewStage({ ...newStage, [p.id]: { name: "", p: "20" } });
                  })
                }
              >
                Add stage
              </button>
            </div>
          </div>
        );
      })}

      <div className="card card-pad form-stack">
        <b>New pipeline</b>
        <label className="field-row">
          Name
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
        </label>
        <label>
          Stages, one per line, with the win chance after a comma
          <textarea
            className="input"
            rows={5}
            value={stageText}
            onChange={(e) => setStageText(e.target.value)}
          />
        </label>
        <div className="muted small">Won and Lost are added for you.</div>
        <button
          type="button"
          className="btn primary"
          disabled={!name.trim() || parseStages(stageText).length === 0}
          onClick={() =>
            run(async () => {
              await createSalesPipeline({ name: name.trim(), stages: parseStages(stageText) });
              setName("");
            })
          }
        >
          Create pipeline
        </button>
      </div>
    </dialog>
  );
}
