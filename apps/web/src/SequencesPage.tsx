import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import { SortTable } from "./SortTable";
import {
  type SequenceDetail,
  type SequenceStepInput,
  type SequenceSummary,
  createSequence,
  getSequence,
  listSequences,
  stopEnrollment,
} from "./api";
import { msg } from "./common";

const KIND_LABEL: Record<SequenceStepInput["kind"], string> = {
  task: "Task",
  call: "Call",
  email_draft: "Email draft (never sent)",
};

const blankStep = (): SequenceStepInput => ({ kind: "task", delayDays: 0, subject: "", body: "" });

/** Sequences (tracks): ordered steps with waits between them, handed to the owner as tasks and email drafts. */
export function SequencesPage({ canManage, canWrite }: { canManage: boolean; canWrite: boolean }) {
  const [items, setItems] = useState<SequenceSummary[] | null>(null);
  const [detail, setDetail] = useState<SequenceDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [steps, setSteps] = useState<SequenceStepInput[]>([blankStep()]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    listSequences()
      .then((r) => setItems(r.items))
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const open = (id: number) =>
    getSequence(id)
      .then(setDetail)
      .catch((e) => setError(msg(e)));

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await createSequence({ name, steps: steps.filter((s) => s.subject.trim()) });
      setName("");
      setSteps([blankStep()]);
      load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const setStep = (i: number, patch: Partial<SequenceStepInput>) =>
    setSteps(steps.map((s, j) => (j === i ? { ...s, ...patch } : s)));

  return (
    <>
      <div className="page-header">
        <h2>Follow-up tracks</h2>
        <span className="muted">A repeatable plan for following up with one person.</span>
      </div>
      <HowTo id="tracks" title="How follow-up tracks work">
        <p>
          A track is a checklist of follow-ups spread over days, for example: call on day 0, email
          on day 3, check in on day 10. Each step lands on the person's company timeline as a task
          or call to do, or as a draft email to review.
        </p>
        <ol>
          <li>
            Make the track at the bottom of this page: add steps and how many days to wait before
            each.
          </li>
          <li>
            To put someone on a track, open their company, find the Relationship panel, and choose
            the track under Put a contact on a follow-up track.
          </li>
          <li>
            As each step comes due it shows up for the owner. Stop a track any time from here.
          </li>
        </ol>
        <p>
          <strong>Nothing is emailed automatically.</strong> Email steps only make a draft for you
          to send.
        </p>
      </HowTo>
      {error && <div className="state error">{error}</div>}

      <div className="card">
        {items && items.length === 0 && (
          <div className="state">No follow-up tracks yet. Make one at the bottom of this page.</div>
        )}
        {items && items.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>Name</th>
                <th>Steps</th>
                <th>Active</th>
                <th>Completed</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{s.steps}</td>
                  <td>{s.active}</td>
                  <td>{s.completed}</td>
                  <td>
                    <button type="button" className="btn" onClick={() => open(s.id)}>
                      Open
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
          <h3>{detail.name}</h3>
          <ol>
            {detail.steps.map((s) => (
              <li key={s.stepIndex}>
                {s.delayDays === 0
                  ? "Right away"
                  : `After ${s.delayDays} day${s.delayDays === 1 ? "" : "s"}`}
                : {KIND_LABEL[s.kind]}, {s.subject}
              </li>
            ))}
          </ol>
          <h4>People in it</h4>
          {detail.enrollments.length === 0 && <div className="state">Nobody enrolled.</div>}
          {detail.enrollments.length > 0 && (
            <SortTable>
              <thead>
                <tr>
                  <th>Contact</th>
                  <th>Status</th>
                  <th>Next step</th>
                  <th>Due</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {detail.enrollments.map((e) => (
                  <tr key={e.id}>
                    <td>{e.contact ?? `#${e.contactId}`}</td>
                    <td>{e.status}</td>
                    <td>{e.status === "active" ? e.nextStepIndex + 1 : ""}</td>
                    <td className="small">
                      {e.nextDueAt ? new Date(e.nextDueAt).toLocaleString() : (e.stopReason ?? "")}
                    </td>
                    <td>
                      {canWrite && e.status === "active" && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() =>
                            stopEnrollment(e.id, "Stopped by hand")
                              .then(() => open(detail.id))
                              .then(load)
                              .catch((err) => setError(msg(err)))
                          }
                        >
                          Stop
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </SortTable>
          )}
          <button type="button" className="btn" onClick={() => setDetail(null)}>
            Close
          </button>
        </div>
      )}

      {canManage && (
        <div className="card card-pad">
          <h3>New follow-up track</h3>
          <input
            className="input"
            placeholder="Name"
            value={name}
            onChange={(e) => setName(e.target.value)}
          />
          {steps.map((s, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place and have no id
            <div className="field-row" key={i}>
              <span>{i + 1}.</span>
              <select
                className="input"
                value={s.kind}
                onChange={(e) => setStep(i, { kind: e.target.value as SequenceStepInput["kind"] })}
              >
                {Object.entries(KIND_LABEL).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <label>
                Wait (days)
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={365}
                  value={s.delayDays}
                  onChange={(e) => setStep(i, { delayDays: Number(e.target.value) })}
                />
              </label>
              <input
                className="input"
                placeholder="Subject"
                value={s.subject}
                onChange={(e) => setStep(i, { subject: e.target.value })}
              />
              <input
                className="input"
                placeholder="Details"
                value={s.body ?? ""}
                onChange={(e) => setStep(i, { body: e.target.value })}
              />
              <button
                type="button"
                className="btn"
                onClick={() => setSteps(steps.filter((_, j) => j !== i))}
              >
                Remove
              </button>
            </div>
          ))}
          <div className="field-row">
            <button type="button" className="btn" onClick={() => setSteps([...steps, blankStep()])}>
              Add a step
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !name.trim() || !steps.some((s) => s.subject.trim())}
              onClick={save}
            >
              Save sequence
            </button>
          </div>
        </div>
      )}
    </>
  );
}
