import { useCallback, useEffect, useState } from "react";
import { ActionsEditor } from "./ActionsEditor";
import { HowTo } from "./HowTo";
import { Pill } from "./Pill";
import { SortTable } from "./SortTable";
import {
  type AutomationCatalog,
  type AutomationCondition,
  type AutomationRun,
  type AutomationRunDetail,
  type AutomationStatus,
  type AutomationTest,
  type AutomationWorkflow,
  createAutomationWorkflow,
  getAutomationCatalog,
  getAutomationRun,
  getAutomationStatus,
  listAutomationRuns,
  listAutomationWorkflows,
  setAutomationCapture,
  setAutomationPaused,
  testAutomationWorkflow,
  tickAutomation,
  updateAutomationWorkflow,
} from "./api";
import { msg } from "./common";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");

/** Starting points for the actions box: one example of each action the prototype understands. */
const ACTION_TEMPLATES: Record<string, Record<string, unknown>> = {
  create_task: {
    type: "create_task",
    subject: "Follow up with {{name}}",
    dueInDays: 2,
    assignToOwner: true,
  },
  add_note: { type: "add_note", subject: "Note", body: "Stage was {{previousStage}} before." },
  set_lifecycle_stage: { type: "set_lifecycle_stage", stage: "Customer" },
  adjust_lead_score: { type: "adjust_lead_score", delta: 10 },
  send_email: { type: "send_email", subject: "Hello", body: "Hello {{name}}" },
  webhook: { type: "webhook", url: "https://example.com/hook" },
};

interface Draft {
  id: number | null;
  name: string;
  description: string;
  triggerEvent: string;
  conditions: AutomationCondition[];
  actionsText: string;
  maxRunsPerDay: string;
}

const blankDraft = (trigger: string): Draft => ({
  id: null,
  name: "",
  description: "",
  triggerEvent: trigger,
  conditions: [],
  actionsText: JSON.stringify([ACTION_TEMPLATES.create_task], null, 2),
  maxRunsPerDay: "",
});

const parseValue = (raw: string): unknown => {
  const t = raw.trim();
  if (t === "") return undefined;
  try {
    return JSON.parse(t);
  } catch {
    return t;
  }
};

/** Automation prototype: switch capture on, build workflows, dry-run them, and read what they did. */
export function AutomationPage({ canManage }: { canManage: boolean }) {
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [catalog, setCatalog] = useState<AutomationCatalog | null>(null);
  const [workflows, setWorkflows] = useState<AutomationWorkflow[] | null>(null);
  const [runs, setRuns] = useState<AutomationRun[] | null>(null);
  const [detail, setDetail] = useState<AutomationRunDetail | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [payloadText, setPayloadText] = useState("{}");
  const [testResult, setTestResult] = useState<AutomationTest | null>(null);
  const [tickResult, setTickResult] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getAutomationStatus()
      .then(setStatus)
      .catch((e) => setError(msg(e)));
    listAutomationWorkflows()
      .then((r) => setWorkflows(r.items))
      .catch((e) => setError(msg(e)));
    listAutomationRuns()
      .then((r) => setRuns(r.items))
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
    getAutomationCatalog()
      .then(setCatalog)
      .catch((e) => setError(msg(e)));
  }, [load]);

  const act = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const edit = (w: AutomationWorkflow) => {
    setTestResult(null);
    setDraft({
      id: w.id,
      name: w.name,
      description: w.description ?? "",
      triggerEvent: w.triggerEvent,
      conditions: w.conditions,
      actionsText: JSON.stringify(w.actions, null, 2),
      maxRunsPerDay: w.maxRunsPerDay === null ? "" : String(w.maxRunsPerDay),
    });
  };

  const eventInfo = catalog?.events.find((e) => e.type === draft?.triggerEvent);

  const readActions = (): Record<string, unknown>[] | null => {
    if (!draft) return null;
    try {
      const parsed: unknown = JSON.parse(draft.actionsText);
      if (!Array.isArray(parsed)) throw new Error("Actions must be a list");
      return parsed as Record<string, unknown>[];
    } catch (e) {
      setError(`Actions: ${msg(e)}`);
      return null;
    }
  };

  const save = () =>
    act(async () => {
      if (!draft) return;
      const actions = readActions();
      if (!actions) return;
      const body = {
        name: draft.name,
        description: draft.description || null,
        triggerEvent: draft.triggerEvent,
        conditions: draft.conditions,
        maxRunsPerDay: draft.maxRunsPerDay.trim() === "" ? null : Number(draft.maxRunsPerDay),
        actions,
      };
      if (draft.id === null) await createAutomationWorkflow(body);
      else await updateAutomationWorkflow(draft.id, body);
      setDraft(null);
    });

  const runTest = () =>
    act(async () => {
      if (!draft || draft.id === null) return;
      let payload: Record<string, unknown>;
      try {
        payload = JSON.parse(payloadText) as Record<string, unknown>;
      } catch {
        setError("The sample event is not valid JSON");
        return;
      }
      setTestResult(await testAutomationWorkflow(draft.id, payload));
    });

  const setLive = (w: AutomationWorkflow) => {
    if (
      w.mode === "dry_run" &&
      !window.confirm(
        `Switch "${w.name}" to LIVE? It will really create tasks and notes and change lifecycle stage and score. Email and webhook steps stay blocked.`,
      )
    )
      return;
    void act(() =>
      updateAutomationWorkflow(w.id, { mode: w.mode === "live" ? "dry_run" : "live" }),
    );
  };

  return (
    <>
      <div className="page-header">
        <h2>Automation rules</h2>
        <span className="muted">Let the system do routine follow-up when something happens.</span>
      </div>
      <HowTo id="automation" title="How automation rules work">
        <p>
          A rule says: <strong>when</strong> something happens (a deal moves to "Proposal sent"),
          and <strong>if</strong> it matches your conditions, <strong>then</strong> do something
          (create a task, add a note, change the lifecycle stage).
        </p>
        <ol>
          <li>
            Press Start recording events below. Until then the system records nothing, which is the
            safe default.
          </li>
          <li>Press New workflow, pick the "when", add conditions, and choose the actions.</li>
          <li>Use the test box with a sample to see what it would do. This changes nothing.</li>
          <li>
            Turn the rule on (Enable). New rules start in <strong>dry run</strong>: they only write
            down what they would have done, so you can check the Recent runs list. Choose Go live
            when you trust it.
          </li>
          <li>
            Press Run the engine now to process waiting events, or let the scheduled worker do it.
          </li>
        </ol>
        <p>
          Pause all automation is the emergency stop. Emails and webhooks never run from here, in
          any mode.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}

      <div className="card card-pad">
        {!status && !error && <div className="state">Loading…</div>}
        {status && (
          <>
            <p>
              <strong>Event capture:</strong>{" "}
              <Pill
                label={status.captureEvents ? "On" : "Off"}
                tone={status.captureEvents ? "ok" : "neutral"}
              />{" "}
              <span className="muted">
                {status.workflows} workflows ({status.enabledWorkflows} enabled),{" "}
                {status.pendingEvents} events waiting, {status.pendingSteps} steps waiting.
              </span>
            </p>
            {status.paused && (
              <p className="state error">
                Automation is paused: nothing is planned or run, and everything is waiting.
              </p>
            )}
            {canManage && (
              <div className="field-row">
                <button
                  type="button"
                  className={status.paused ? "btn primary" : "btn"}
                  disabled={busy}
                  onClick={() => act(() => setAutomationPaused(!status.paused))}
                >
                  {status.paused ? "Resume automation" : "Pause all automation"}
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => act(() => setAutomationCapture(!status.captureEvents))}
                >
                  {status.captureEvents ? "Stop recording events" : "Start recording events"}
                </button>
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() =>
                    act(async () => {
                      const r = await tickAutomation();
                      setTickResult(
                        `Planned ${r.planned.runsCreated ?? 0} runs from ${r.planned.events ?? 0} events; ran steps: ${JSON.stringify(r.executed)}`,
                      );
                    })
                  }
                >
                  Run the engine now
                </button>
              </div>
            )}
            {tickResult && <p className="muted small">{tickResult}</p>}
          </>
        )}
      </div>

      <div className="card">
        <div className="page-header pad">
          <h3>Workflows</h3>
          {canManage && catalog && (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setTestResult(null);
                setDraft(blankDraft(catalog.events[0]?.type ?? ""));
              }}
            >
              New workflow
            </button>
          )}
        </div>
        {workflows && workflows.length === 0 && <div className="state">No workflows yet.</div>}
        {workflows && workflows.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>Name</th>
                <th>When</th>
                <th>Mode</th>
                <th>Enabled</th>
                <th>Runs</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {workflows.map((w) => (
                <tr key={w.id}>
                  <td>{w.name}</td>
                  <td className="small">{w.triggerEvent}</td>
                  <td>
                    <Pill
                      label={w.mode === "live" ? "Live" : "Dry run"}
                      tone={w.mode === "live" ? "warn" : "neutral"}
                    />
                  </td>
                  <td>{w.isEnabled ? "Yes" : "No"}</td>
                  <td>{w.runCount ?? 0}</td>
                  <td>
                    {canManage && (
                      <>
                        <button type="button" className="btn" onClick={() => edit(w)}>
                          Edit
                        </button>{" "}
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() =>
                            act(() => updateAutomationWorkflow(w.id, { isEnabled: !w.isEnabled }))
                          }
                        >
                          {w.isEnabled ? "Disable" : "Enable"}
                        </button>{" "}
                        <button
                          type="button"
                          className="btn"
                          disabled={busy}
                          onClick={() => setLive(w)}
                        >
                          {w.mode === "live" ? "Back to dry run" : "Go live"}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </SortTable>
        )}
      </div>

      {draft && catalog && (
        <div className="card card-pad">
          <h3>{draft.id === null ? "New workflow" : `Edit: ${draft.name}`}</h3>
          <div className="field-row">
            <label>
              Name
              <input
                className="input"
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
              />
            </label>
            <label>
              When this happens
              <select
                className="input"
                value={draft.triggerEvent}
                onChange={(e) => setDraft({ ...draft, triggerEvent: e.target.value })}
              >
                {catalog.events.map((ev) => (
                  <option key={ev.type} value={ev.type}>
                    {ev.description}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <label>
            Description
            <input
              className="input"
              value={draft.description}
              onChange={(e) => setDraft({ ...draft, description: e.target.value })}
            />
          </label>
          <label>
            Most runs per day (blank for no limit)
            <input
              className="input"
              type="number"
              min={1}
              value={draft.maxRunsPerDay}
              onChange={(e) => setDraft({ ...draft, maxRunsPerDay: e.target.value })}
            />
          </label>
          {eventInfo && (
            <p className="muted small">Fields you can use: {eventInfo.fields.join(", ")}</p>
          )}

          <h4>Only if</h4>
          {draft.conditions.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place and have no id
            <div className="field-row" key={i}>
              <input
                className="input"
                list="auto-fields"
                placeholder="field"
                value={c.field}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    conditions: draft.conditions.map((x, j) =>
                      j === i ? { ...x, field: e.target.value } : x,
                    ),
                  })
                }
              />
              <select
                className="input"
                value={c.op}
                onChange={(e) =>
                  setDraft({
                    ...draft,
                    conditions: draft.conditions.map((x, j) =>
                      j === i ? { ...x, op: e.target.value } : x,
                    ),
                  })
                }
              >
                {catalog.conditionOps.map((op) => (
                  <option key={op} value={op}>
                    {op}
                  </option>
                ))}
              </select>
              <input
                className="input"
                placeholder="value (true, 5, text, or a JSON list)"
                defaultValue={
                  c.value === undefined
                    ? ""
                    : typeof c.value === "string"
                      ? c.value
                      : JSON.stringify(c.value)
                }
                onBlur={(e) =>
                  setDraft({
                    ...draft,
                    conditions: draft.conditions.map((x, j) =>
                      j === i ? { ...x, value: parseValue(e.target.value) } : x,
                    ),
                  })
                }
              />
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setDraft({ ...draft, conditions: draft.conditions.filter((_, j) => j !== i) })
                }
              >
                Remove
              </button>
            </div>
          ))}
          <datalist id="auto-fields">
            {(eventInfo?.fields ?? []).map((f) => (
              <option key={f} value={f} />
            ))}
          </datalist>
          <button
            type="button"
            className="btn"
            onClick={() =>
              setDraft({
                ...draft,
                conditions: [...draft.conditions, { field: eventInfo?.fields[0] ?? "", op: "eq" }],
              })
            }
          >
            Add a condition
          </button>

          <h4>Then do</h4>
          {catalog && (
            <ActionsEditor
              value={draft.actionsText}
              onChange={(actionsText) => setDraft({ ...draft, actionsText })}
              types={catalog.actions}
              fields={eventInfo?.fields ?? []}
            />
          )}

          <div className="field-row">
            <button
              type="button"
              className="btn primary"
              disabled={busy || !draft.name}
              onClick={save}
            >
              Save
            </button>
            <button type="button" className="btn" onClick={() => setDraft(null)}>
              Close
            </button>
          </div>

          {draft.id !== null && (
            <>
              <h4>Try it on a sample event (changes nothing)</h4>
              <textarea
                className="mono"
                rows={5}
                value={payloadText}
                onChange={(e) => setPayloadText(e.target.value)}
              />
              <button type="button" className="btn" disabled={busy} onClick={runTest}>
                Show what it would do
              </button>
              {testResult && (
                <pre className="mono small">
                  {testResult.matched ? "Conditions match." : "Conditions do not match."}
                  {"\n"}
                  {JSON.stringify(testResult.steps, null, 2)}
                </pre>
              )}
            </>
          )}
        </div>
      )}

      <div className="card">
        <h3 className="pad">Recent runs</h3>
        {runs && runs.length === 0 && <div className="state">Nothing has run yet.</div>}
        {runs && runs.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>When</th>
                <th>Workflow</th>
                <th>Event</th>
                <th>Mode</th>
                <th>Status</th>
                <th>Steps</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {runs.map((r) => (
                <tr key={r.id}>
                  <td className="small">{when(r.createdAt)}</td>
                  <td>{r.workflow}</td>
                  <td className="small">{r.eventType}</td>
                  <td>{r.mode === "live" ? "Live" : "Dry run"}</td>
                  <td>
                    <Pill
                      label={r.status}
                      tone={
                        r.status === "failed" ? "bad" : r.status === "completed" ? "ok" : "neutral"
                      }
                    />
                  </td>
                  <td>
                    {r.steps - r.pendingSteps}/{r.steps}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        getAutomationRun(r.id)
                          .then(setDetail)
                          .catch((e) => setError(msg(e)))
                      }
                    >
                      Details
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </SortTable>
        )}
      </div>

      {detail && (
        <div className="card card-pad">
          <h3>
            Run {detail.id}: {detail.workflow}
          </h3>
          <p className="muted small">
            {detail.eventType} at {when(detail.eventAt)}
          </p>
          <SortTable>
            <thead>
              <tr>
                <th>Step</th>
                <th>Action</th>
                <th>Due</th>
                <th>Status</th>
                <th>Detail</th>
              </tr>
            </thead>
            <tbody>
              {detail.steps.map((s) => (
                <tr key={s.stepIndex}>
                  <td>{s.stepIndex + 1}</td>
                  <td>{s.actionType}</td>
                  <td className="small">{when(s.dueAt)}</td>
                  <td>{s.status}</td>
                  <td className="small">{s.error ?? JSON.stringify(s.result)}</td>
                </tr>
              ))}
            </tbody>
          </SortTable>
          <button type="button" className="btn" onClick={() => setDetail(null)}>
            Close
          </button>
        </div>
      )}
    </>
  );
}
