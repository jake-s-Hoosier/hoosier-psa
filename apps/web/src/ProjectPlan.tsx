import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import { ProjectPmiPanel } from "./ProjectPmi";
import {
  type Methodology,
  type PlanTask,
  type ProjectPlan,
  createPlanDependency,
  createPlanTask,
  deletePlanDependency,
  deletePlanTask,
  getProjectPlan,
  reschedulePlan,
  setProjectPlanSettings,
  updatePlanTask,
} from "./api";
import { msg } from "./common";

const METHODS: { value: Exclude<Methodology, "simple">; label: string; help: string }[] = [
  {
    value: "waterfall",
    label: "Waterfall",
    help: "Phases run in order. Best for installs with fixed scope: rough-in, trim, commissioning, closeout.",
  },
  {
    value: "agile",
    label: "Agile",
    help: "Short pieces of work done in rounds, with scope that can change. Best for software or integration work.",
  },
  {
    value: "hybrid",
    label: "Hybrid",
    help: "Planned phases with flexible work inside each one. Good for larger jobs with a firm end date.",
  },
  {
    value: "pmi",
    label: "PMI-style",
    help: "Formal planning with a risk register and change control. For large or contract-heavy projects.",
  },
];

const DAY = 86_400_000;
const t = (iso: string) => Date.parse(`${iso}T00:00:00Z`);
const fmt = (iso: string | null) => (iso ? iso.slice(5).replace("-", "/") : "");

/** Bars on a shared time axis. Each task is a bar from start to end; milestones are diamonds. */
function Gantt({ tasks }: { tasks: PlanTask[] }) {
  const dated = tasks.filter((x) => x.startDate);
  if (dated.length === 0)
    return <div className="state">Give tasks a start date to see them on the chart.</div>;
  const starts = dated.map((x) => t(x.startDate as string));
  const ends = dated.map((x) => t((x.endDate ?? x.startDate) as string));
  const min = Math.min(...starts);
  const max = Math.max(...ends);
  const span = Math.max(1, (max - min) / DAY + 1);
  const ticks: number[] = [];
  const step = span > 120 ? 28 : span > 40 ? 14 : 7;
  for (let d = 0; d <= span; d += step) ticks.push(d);
  const pct = (days: number) => `${(days / span) * 100}%`;
  return (
    <div className="gantt">
      <div className="gantt-row gantt-head">
        <div className="gantt-label" />
        <div className="gantt-track">
          {ticks.map((d) => (
            <span key={d} className="gantt-tick" style={{ left: pct(d) }}>
              {fmt(new Date(min + d * DAY).toISOString().slice(0, 10))}
            </span>
          ))}
        </div>
      </div>
      {tasks.map((x) => {
        const s = x.startDate ? (t(x.startDate) - min) / DAY : null;
        const len = x.startDate
          ? (t((x.endDate ?? x.startDate) as string) - t(x.startDate)) / DAY + 1
          : 0;
        return (
          <div className="gantt-row" key={x.id}>
            <div className="gantt-label" title={x.name}>
              {x.name}
            </div>
            <div className="gantt-track">
              {ticks.map((d) => (
                <span key={d} className="gantt-grid" style={{ left: pct(d) }} />
              ))}
              {s !== null &&
                (x.isMilestone ? (
                  <span
                    className="gantt-milestone"
                    style={{ left: pct(s) }}
                    title={`${x.name}: ${x.startDate}`}
                  />
                ) : (
                  <span
                    className="gantt-bar"
                    style={{ left: pct(s), width: pct(len) }}
                    title={`${x.name}: ${x.startDate} to ${x.endDate ?? x.startDate} (${x.percentComplete}%)`}
                  >
                    <span className="gantt-done" style={{ width: `${x.percentComplete}%` }} />
                  </span>
                ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

export function ProjectPlanPanel(props: {
  projectId: number;
  canWrite: boolean;
  phases: { id: number; name: string }[];
}) {
  const { projectId, canWrite } = props;
  const [plan, setPlan] = useState<ProjectPlan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [method, setMethod] = useState<Exclude<Methodology, "simple">>("waterfall");
  const [pmi, setPmi] = useState(false);
  const [name, setName] = useState("");
  const [phaseId, setPhaseId] = useState("");
  const [start, setStart] = useState("");
  const [end, setEnd] = useState("");
  const [milestone, setMilestone] = useState(false);
  const [depTask, setDepTask] = useState("");
  const [depOn, setDepOn] = useState("");
  const [lag, setLag] = useState("0");

  const load = useCallback(() => {
    getProjectPlan(projectId)
      .then((p) => {
        setPlan(p);
        if (p.settings.planEnabled && p.settings.methodology !== "simple")
          setMethod(p.settings.methodology);
        setPmi(p.settings.pmiTools);
      })
      .catch((e) => setError(msg(e)));
  }, [projectId]);
  useEffect(() => {
    load();
  }, [load]);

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

  if (!plan) return <div className="state">{error ?? "Loading plan..."}</div>;
  const on = plan.settings.planEnabled;
  const nameOf = (id: number) => plan.tasks.find((x) => x.id === id)?.name ?? `#${id}`;

  return (
    <div className="form-stack">
      <HowTo id="project-plan" title="How project planning works">
        <p>
          Planning is optional and set per project. When the project manager turns it on they pick a
          method, which is a label for how the team works. Then add tasks with dates, say which
          tasks must finish before others can start, and the chart shows the schedule. "Move
          dependent tasks" pushes any task that is scheduled too early, but never pulls one earlier.
        </p>
        <p>
          Nothing here changes billing, time entry or tickets. It is a plan you can see and adjust.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}
      {notice && <div className="state">{notice}</div>}

      {!on && (
        <div className="card card-pad form-stack">
          <strong>Planning is off for this project</strong>
          {canWrite ? (
            <>
              <label>
                How will this project be run?
                <select
                  className="input"
                  value={method}
                  onChange={(e) => setMethod(e.target.value as Exclude<Methodology, "simple">)}
                >
                  {METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </select>
              </label>
              <p className="muted small">{METHODS.find((m) => m.value === method)?.help}</p>
              <label>
                <input type="checkbox" checked={pmi} onChange={(e) => setPmi(e.target.checked)} />{" "}
                Include PMI extras (risk register and change control)
              </label>
              <div>
                <button
                  type="button"
                  className="btn primary"
                  onClick={() =>
                    run(
                      () =>
                        setProjectPlanSettings(projectId, {
                          planEnabled: true,
                          methodology: method,
                          pmiTools: pmi,
                        }),
                      "Planning is on.",
                    )
                  }
                >
                  Turn on planning
                </button>
              </div>
            </>
          ) : (
            <p className="muted small">A project manager can turn planning on.</p>
          )}
        </div>
      )}

      {on && (
        <>
          <div className="card card-pad form-stack">
            <div className="field-row">
              <strong>
                Method:{" "}
                {METHODS.find((m) => m.value === plan.settings.methodology)?.label ??
                  plan.settings.methodology}
                {plan.settings.pmiTools ? " + PMI extras" : ""}
              </strong>
              {canWrite && (
                <>
                  <select
                    className="input"
                    value={method}
                    onChange={(e) => {
                      const m = e.target.value as Exclude<Methodology, "simple">;
                      setMethod(m);
                      run(() => setProjectPlanSettings(projectId, { methodology: m }));
                    }}
                  >
                    {METHODS.map((m) => (
                      <option key={m.value} value={m.value}>
                        {m.label}
                      </option>
                    ))}
                  </select>
                  <label>
                    <input
                      type="checkbox"
                      checked={pmi}
                      onChange={(e) => {
                        setPmi(e.target.checked);
                        run(() =>
                          setProjectPlanSettings(projectId, { pmiTools: e.target.checked }),
                        );
                      }}
                    />{" "}
                    PMI extras
                  </label>
                  <button
                    type="button"
                    className="btn small"
                    onClick={() =>
                      run(
                        () => setProjectPlanSettings(projectId, { planEnabled: false }),
                        "Planning is off. Your tasks are kept.",
                      )
                    }
                  >
                    Turn planning off
                  </button>
                </>
              )}
            </div>
            <p className="muted small">
              {METHODS.find((m) => m.value === plan.settings.methodology)?.help}
            </p>
          </div>

          <div className="card card-pad">
            <div className="field-row">
              <strong>Schedule</strong>
              {canWrite && plan.dependencies.length > 0 && (
                <button
                  type="button"
                  className="btn small"
                  onClick={async () => {
                    setError(null);
                    try {
                      const r = await reschedulePlan(projectId);
                      setNotice(
                        r.moved === 0
                          ? "Everything already fits the dependencies."
                          : `Moved ${r.moved} task(s) later.`,
                      );
                      load();
                    } catch (e) {
                      setError(msg(e));
                    }
                  }}
                >
                  Move dependent tasks
                </button>
              )}
            </div>
            <Gantt tasks={plan.tasks} />
          </div>

          <div className="card card-pad form-stack">
            <strong>Tasks</strong>
            {plan.tasks.length === 0 && (
              <div className="state">No tasks yet. Add the first one below.</div>
            )}
            {plan.tasks.length > 0 && (
              <table className="table">
                <thead>
                  <tr>
                    <th>Task</th>
                    <th>Start</th>
                    <th>End</th>
                    <th>Done %</th>
                    <th>Waits for</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {plan.tasks.map((x) => {
                    const waits = plan.dependencies.filter((d) => d.taskId === x.id);
                    return (
                      <tr key={x.id}>
                        <td>
                          {x.isMilestone ? "\u25C6 " : ""}
                          {x.name}
                          {x.phaseId !== null && (
                            <span className="muted small">
                              {" "}
                              ({props.phases.find((p) => p.id === x.phaseId)?.name})
                            </span>
                          )}
                        </td>
                        <td>
                          <input
                            className="input"
                            type="date"
                            disabled={!canWrite}
                            value={x.startDate ?? ""}
                            onChange={(e) =>
                              run(() =>
                                updatePlanTask(projectId, x.id, {
                                  startDate: e.target.value || null,
                                }),
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="date"
                            disabled={!canWrite || x.isMilestone}
                            value={x.endDate ?? ""}
                            onChange={(e) =>
                              run(() =>
                                updatePlanTask(projectId, x.id, {
                                  endDate: e.target.value || null,
                                }),
                              )
                            }
                          />
                        </td>
                        <td>
                          <input
                            className="input"
                            type="number"
                            min={0}
                            max={100}
                            style={{ width: "5rem" }}
                            disabled={!canWrite}
                            value={x.percentComplete}
                            onChange={(e) =>
                              run(() =>
                                updatePlanTask(projectId, x.id, {
                                  percentComplete: Math.min(
                                    100,
                                    Math.max(0, Math.round(Number(e.target.value)) || 0),
                                  ),
                                }),
                              )
                            }
                          />
                        </td>
                        <td className="small">
                          {waits.map((d) => (
                            <div key={d.id}>
                              {nameOf(d.dependsOnTaskId)}
                              {d.lagDays ? ` (+${d.lagDays}d)` : ""}{" "}
                              {canWrite && (
                                <button
                                  type="button"
                                  className="btn small"
                                  onClick={() => run(() => deletePlanDependency(projectId, d.id))}
                                >
                                  x
                                </button>
                              )}
                            </div>
                          ))}
                        </td>
                        <td className="num">
                          {canWrite && (
                            <button
                              type="button"
                              className="btn small"
                              onClick={() => run(() => deletePlanTask(projectId, x.id))}
                            >
                              Remove
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            )}
          </div>

          {canWrite && (
            <div className="card card-pad form-stack">
              <strong>Add a task</strong>
              <div className="field-row">
                <label>
                  Task name
                  <input className="input" value={name} onChange={(e) => setName(e.target.value)} />
                </label>
                <label>
                  Phase (optional)
                  <select
                    className="input"
                    value={phaseId}
                    onChange={(e) => setPhaseId(e.target.value)}
                  >
                    <option value="">None</option>
                    {props.phases.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Start
                  <input
                    className="input"
                    type="date"
                    value={start}
                    onChange={(e) => setStart(e.target.value)}
                  />
                </label>
                <label>
                  End
                  <input
                    className="input"
                    type="date"
                    disabled={milestone}
                    value={end}
                    onChange={(e) => setEnd(e.target.value)}
                  />
                </label>
                <label>
                  <input
                    type="checkbox"
                    checked={milestone}
                    onChange={(e) => setMilestone(e.target.checked)}
                  />{" "}
                  Milestone
                </label>
                <button
                  type="button"
                  className="btn primary"
                  disabled={!name.trim()}
                  onClick={() =>
                    run(async () => {
                      await createPlanTask(projectId, {
                        name: name.trim(),
                        phaseId: phaseId ? Number(phaseId) : null,
                        startDate: start || null,
                        endDate: milestone ? null : end || null,
                        isMilestone: milestone,
                      });
                      setName("");
                      setStart("");
                      setEnd("");
                      setMilestone(false);
                    })
                  }
                >
                  Add task
                </button>
              </div>

              {plan.tasks.length >= 2 && (
                <>
                  <strong>Make one task wait for another</strong>
                  <div className="field-row">
                    <label>
                      This task
                      <select
                        className="input"
                        value={depTask}
                        onChange={(e) => setDepTask(e.target.value)}
                      >
                        <option value="">Choose...</option>
                        {plan.tasks.map((x) => (
                          <option key={x.id} value={x.id}>
                            {x.name}
                          </option>
                        ))}
                      </select>
                    </label>
                    <label>
                      cannot start until this one finishes
                      <select
                        className="input"
                        value={depOn}
                        onChange={(e) => setDepOn(e.target.value)}
                      >
                        <option value="">Choose...</option>
                        {plan.tasks
                          .filter((x) => String(x.id) !== depTask)
                          .map((x) => (
                            <option key={x.id} value={x.id}>
                              {x.name}
                            </option>
                          ))}
                      </select>
                    </label>
                    <label>
                      Extra days after
                      <input
                        className="input"
                        type="number"
                        min={-365}
                        max={365}
                        style={{ width: "5rem" }}
                        value={lag}
                        onChange={(e) => setLag(e.target.value)}
                      />
                    </label>
                    <button
                      type="button"
                      className="btn"
                      disabled={!depTask || !depOn}
                      onClick={() =>
                        run(async () => {
                          await createPlanDependency(projectId, {
                            taskId: Number(depTask),
                            dependsOnTaskId: Number(depOn),
                            lagDays: Math.round(Number(lag)) || 0,
                          });
                          setDepTask("");
                          setDepOn("");
                          setLag("0");
                        })
                      }
                    >
                      Add dependency
                    </button>
                  </div>
                </>
              )}
            </div>
          )}
        </>
      )}
      {plan?.settings.pmiTools && <ProjectPmiPanel projectId={projectId} canWrite={canWrite} />}
    </div>
  );
}
