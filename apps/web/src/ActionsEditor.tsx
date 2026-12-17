import { useEffect, useState } from "react";
import { type LifecycleStage, listLifecycleStages } from "./api";

type Action = Record<string, unknown> & { type: string };

const LABEL: Record<string, string> = {
  create_task: "Create a task",
  add_note: "Add a note to the company timeline",
  set_lifecycle_stage: "Change the lifecycle stage",
  adjust_lead_score: "Raise or lower the lead score",
  send_email: "Send an email",
  webhook: "Call a web address (webhook)",
};

const NEW_ACTION: Record<string, Action> = {
  create_task: {
    type: "create_task",
    subject: "Follow up with {{name}}",
    dueInDays: 2,
    assignToOwner: true,
  },
  add_note: { type: "add_note", subject: "Note", body: "" },
  set_lifecycle_stage: { type: "set_lifecycle_stage", stage: "Customer" },
  adjust_lead_score: { type: "adjust_lead_score", delta: 10 },
  send_email: {
    type: "send_email",
    subject: "Hello {{name}}",
    body: "Hello {{name}}",
    to: "contact",
  },
  webhook: { type: "webhook", url: "https://" },
};

const UNITS = [
  { label: "minutes", size: 1 },
  { label: "hours", size: 60 },
  { label: "days", size: 1440 },
] as const;

const text = (v: unknown): string => (typeof v === "string" ? v : "");

function parse(value: string): Action[] | null {
  try {
    const p: unknown = JSON.parse(value);
    return Array.isArray(p) ? (p as Action[]) : null;
  } catch {
    return null;
  }
}

/** The "Then do" part of the workflow editor: one plain card per action instead of a box of code. */
export function ActionsEditor({
  value,
  onChange,
  types,
  fields,
}: {
  value: string;
  onChange: (next: string) => void;
  types: { type: string; external: boolean }[];
  fields: string[];
}) {
  const [stages, setStages] = useState<LifecycleStage[]>([]);
  useEffect(() => {
    listLifecycleStages()
      .then((r) => setStages(r.items))
      .catch(() => setStages([]));
  }, []);

  const actions = parse(value);
  const commit = (next: Action[]) => onChange(JSON.stringify(next, null, 2));
  const patch = (i: number, p: Record<string, unknown>) => {
    if (!actions) return;
    const merged: Record<string, unknown> = { ...actions[i], ...p };
    for (const k of Object.keys(merged)) if (merged[k] === undefined) delete merged[k];
    commit(actions.map((a, j) => (j === i ? (merged as Action) : a)));
  };
  const move = (i: number, by: -1 | 1) => {
    if (!actions) return;
    const j = i + by;
    if (j < 0 || j >= actions.length) return;
    const next = [...actions];
    const a = next[i] as Action;
    next[i] = next[j] as Action;
    next[j] = a;
    commit(next);
  };

  return (
    <div className="form-stack">
      <p className="muted small">
        Steps run in order.{" "}
        {fields.length > 0 && (
          <>
            Type {"{{name}}"}-style fields to fill in details from the event:{" "}
            {fields.map((f) => `{{${f}}}`).join(", ")}.{" "}
          </>
        )}
        Emails and web calls are never actually sent from automation yet.
      </p>

      {actions === null && (
        <div className="state error">
          The actions text is not a valid list, so the pickers are hidden. Fix it in the text box at
          the bottom, or add an action to start over.
        </div>
      )}

      {(actions ?? []).map((a, i) => {
        const delay = typeof a.delayMinutes === "number" ? a.delayMinutes : 0;
        const unit =
          [...UNITS].reverse().find((u) => delay > 0 && delay % u.size === 0) ?? UNITS[0];
        const external = a.type === "send_email" || a.type === "webhook";
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: steps are edited in place and have no id
          <div className="card card-pad form-stack" key={i}>
            <div className="field-row">
              <strong>
                Step {i + 1}: {LABEL[a.type] ?? a.type}
              </strong>
              <button
                type="button"
                className="btn small"
                onClick={() => move(i, -1)}
                disabled={i === 0}
              >
                Move up
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => move(i, 1)}
                disabled={i === (actions?.length ?? 0) - 1}
              >
                Move down
              </button>
              <button
                type="button"
                className="btn small"
                onClick={() => commit((actions ?? []).filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </div>
            {external && (
              <div className="state error">
                Blocked for now: this step is recorded but never sent, in any mode.
              </div>
            )}

            <div className="field-row">
              <label>
                Wait before doing this
                <input
                  className="input"
                  type="number"
                  min={0}
                  value={delay === 0 ? 0 : delay / unit.size}
                  onChange={(e) =>
                    patch(i, {
                      delayMinutes:
                        Math.max(0, Math.round(Number(e.target.value) * unit.size)) || undefined,
                    })
                  }
                />
              </label>
              <label>
                Unit
                <select
                  className="input"
                  value={unit.label}
                  onChange={(e) => {
                    const size = UNITS.find((u) => u.label === e.target.value)?.size ?? 1;
                    const amount = delay === 0 ? 0 : delay / unit.size;
                    patch(i, { delayMinutes: Math.round(amount * size) || undefined });
                  }}
                >
                  {UNITS.map((u) => (
                    <option key={u.label} value={u.label}>
                      {u.label}
                    </option>
                  ))}
                </select>
              </label>
              <span className="muted small">0 means right away</span>
            </div>

            {(a.type === "create_task" || a.type === "add_note" || a.type === "send_email") && (
              <label>
                {a.type === "create_task"
                  ? "Task title"
                  : a.type === "send_email"
                    ? "Subject"
                    : "Note title"}
                <input
                  className="input"
                  value={text(a.subject)}
                  onChange={(e) => patch(i, { subject: e.target.value })}
                />
              </label>
            )}
            {(a.type === "create_task" || a.type === "add_note" || a.type === "send_email") && (
              <label>
                {a.type === "send_email" ? "Message" : "Details (optional)"}
                <textarea
                  className="input"
                  rows={3}
                  value={text(a.body)}
                  onChange={(e) => patch(i, { body: e.target.value || undefined })}
                />
              </label>
            )}
            {a.type === "create_task" && (
              <div className="field-row">
                <label>
                  Due in (days)
                  <input
                    className="input"
                    type="number"
                    min={0}
                    max={365}
                    value={typeof a.dueInDays === "number" ? a.dueInDays : ""}
                    onChange={(e) =>
                      patch(i, {
                        dueInDays: e.target.value === "" ? undefined : Number(e.target.value),
                      })
                    }
                  />
                </label>
                <label>
                  Give it to
                  <select
                    className="input"
                    value={a.assignToOwner ? "owner" : "nobody"}
                    onChange={(e) =>
                      patch(i, { assignToOwner: e.target.value === "owner" ? true : undefined })
                    }
                  >
                    <option value="owner">The owner named on the event</option>
                    <option value="nobody">Nobody in particular</option>
                  </select>
                </label>
              </div>
            )}
            {a.type === "send_email" && (
              <label>
                Send to
                <select
                  className="input"
                  value={text(a.to) || "contact"}
                  onChange={(e) => patch(i, { to: e.target.value })}
                >
                  <option value="contact">The contact</option>
                  <option value="owner">The owner</option>
                </select>
              </label>
            )}
            {a.type === "set_lifecycle_stage" && (
              <label>
                Change the company's stage to
                <select
                  className="input"
                  value={text(a.stage)}
                  onChange={(e) => patch(i, { stage: e.target.value })}
                >
                  {stages.length === 0 && <option value={text(a.stage)}>{text(a.stage)}</option>}
                  {stages.map((s) => (
                    <option key={s.id} value={s.name}>
                      {s.name}
                    </option>
                  ))}
                </select>
              </label>
            )}
            {a.type === "adjust_lead_score" && (
              <label>
                Change the lead score by (use a minus to lower it)
                <input
                  className="input"
                  type="number"
                  min={-100}
                  max={100}
                  value={typeof a.delta === "number" ? a.delta : 0}
                  onChange={(e) => patch(i, { delta: Math.round(Number(e.target.value)) })}
                />
              </label>
            )}
            {a.type === "webhook" && (
              <label>
                Web address (must start with https://)
                <input
                  className="input"
                  value={text(a.url)}
                  onChange={(e) => patch(i, { url: e.target.value })}
                />
              </label>
            )}
          </div>
        );
      })}

      <div className="field-row">
        <label>
          Add a step
          <select
            className="input"
            value=""
            onChange={(e) => {
              const t = NEW_ACTION[e.target.value];
              if (t) commit([...(actions ?? []), { ...t }]);
            }}
          >
            <option value="">Choose what to do…</option>
            {types.map((a) => (
              <option key={a.type} value={a.type}>
                {LABEL[a.type] ?? a.type}
                {a.external ? " (blocked for now)" : ""}
              </option>
            ))}
          </select>
        </label>
      </div>

      <details>
        <summary className="small muted">Advanced: see or edit the steps as text</summary>
        <textarea
          className="input mono"
          rows={10}
          value={value}
          onChange={(e) => onChange(e.target.value)}
        />
      </details>
    </div>
  );
}
