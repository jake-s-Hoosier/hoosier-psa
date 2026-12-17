import { useCallback, useEffect, useState } from "react";
import { Pill } from "./Pill";
import {
  type LifecycleStage,
  type SequenceSummary,
  type TimelineItem,
  addCompanyActivity,
  completeCompanyActivity,
  enrollInSequence,
  getCompanyLifecycle,
  getCompanyTimeline,
  listLifecycleStages,
  listSequences,
  setCompanyLifecycle,
} from "./api";
import { msg } from "./common";
import { Link } from "./router";

const when = (iso: string) => new Date(iso).toLocaleString();

/** Lifecycle stage, lead score and one timeline of everything that happened with a company. */
export function CrmEngagementPanel({
  companyId,
  canWrite,
  contacts,
}: {
  companyId: number;
  canWrite: boolean;
  contacts: { id: number; firstName: string; lastName: string | null }[];
}) {
  const [sequences, setSequences] = useState<SequenceSummary[]>([]);
  const [seqId, setSeqId] = useState("");
  const [contactId, setContactId] = useState("");
  const [stages, setStages] = useState<LifecycleStage[]>([]);
  const [stageId, setStageId] = useState<number | null>(null);
  const [score, setScore] = useState(0);
  const [timeline, setTimeline] = useState<TimelineItem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState<"note" | "call" | "email" | "meeting" | "task">("note");
  const [subject, setSubject] = useState("");
  const [body, setBody] = useState("");
  const [due, setDue] = useState("");

  const load = useCallback(() => {
    getCompanyLifecycle(companyId)
      .then((r) => {
        setStageId(r.lifecycleStageId);
        setScore(r.leadScore);
      })
      .catch((e) => setError(msg(e)));
    getCompanyTimeline(companyId)
      .then((r) => setTimeline(r.items))
      .catch((e) => setError(msg(e)));
  }, [companyId]);
  useEffect(() => {
    load();
    listLifecycleStages()
      .then((r) => setStages(r.items))
      .catch((e) => setError(msg(e)));
    listSequences()
      .then((r) => setSequences(r.items))
      .catch(() => setSequences([]));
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

  const add = () =>
    act(async () => {
      await addCompanyActivity(companyId, {
        kind,
        subject,
        body: body || null,
        dueDate: kind === "task" && due ? due : null,
      });
      setSubject("");
      setBody("");
      setDue("");
    });

  return (
    <div className="card card-pad">
      <h3>Relationship</h3>
      {error && <div className="state error">{error}</div>}
      <div className="field-row">
        <label>
          Lifecycle stage
          <select
            disabled={!canWrite || busy}
            value={stageId ?? ""}
            onChange={(e) => {
              const v = e.target.value === "" ? null : Number(e.target.value);
              setStageId(v);
              void act(() => setCompanyLifecycle(companyId, { lifecycleStageId: v }));
            }}
          >
            <option value="">Not set</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Lead score (0 to 100)
          <input
            type="number"
            min={0}
            max={100}
            disabled={!canWrite || busy}
            value={score}
            onChange={(e) => setScore(Number(e.target.value))}
            onBlur={() =>
              act(() =>
                setCompanyLifecycle(companyId, { lifecycleStageId: stageId, leadScore: score }),
              )
            }
          />
        </label>
      </div>

      {canWrite && (
        <div className="section">
          <div className="field-row">
            <select value={kind} onChange={(e) => setKind(e.target.value as typeof kind)}>
              <option value="note">Note</option>
              <option value="call">Call</option>
              <option value="email">Email</option>
              <option value="meeting">Meeting</option>
              <option value="task">Task</option>
            </select>
            <input
              placeholder="Subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
            />
            {kind === "task" && (
              <input type="date" value={due} onChange={(e) => setDue(e.target.value)} />
            )}
          </div>
          <textarea
            placeholder="Details (optional)"
            rows={2}
            value={body}
            onChange={(e) => setBody(e.target.value)}
          />
          <button type="button" className="btn" disabled={busy || !subject.trim()} onClick={add}>
            Add to timeline
          </button>
        </div>
      )}

      {canWrite && sequences.length > 0 && contacts.length > 0 && (
        <div className="section">
          <h4>Put a contact on a follow-up track</h4>
          <div className="field-row">
            <select value={contactId} onChange={(e) => setContactId(e.target.value)}>
              <option value="">Contact</option>
              {contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.firstName} {c.lastName ?? ""}
                </option>
              ))}
            </select>
            <select value={seqId} onChange={(e) => setSeqId(e.target.value)}>
              <option value="">Follow-up track</option>
              {sequences.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={busy || !contactId || !seqId}
              onClick={() =>
                act(async () => {
                  await enrollInSequence(Number(seqId), Number(contactId));
                  setContactId("");
                  setSeqId("");
                })
              }
            >
              Enrol
            </button>
          </div>
        </div>
      )}

      <h4>Timeline</h4>
      {timeline && timeline.length === 0 && <div className="state">Nothing yet.</div>}
      {timeline?.map((t) => (
        <div className="note" key={`${t.recordSource}-${t.id}`}>
          <div>
            <Pill label={t.kind} tone="info" />{" "}
            <strong>
              {t.recordSource === "ticket" ? (
                <Link to={`/tickets/${t.id}`}>{t.subject}</Link>
              ) : t.recordSource === "invoice" ? (
                <Link to={`/billing/${t.id}`}>{t.subject}</Link>
              ) : (
                t.subject
              )}
            </strong>
            {t.origin === "automation" && <span className="muted"> (by automation)</span>}
            {t.dueDate && <span className="muted"> due {t.dueDate}</span>}
            {t.completedAt && <span className="muted"> done</span>}
          </div>
          {t.body && <div className="small">{t.body}</div>}
          <div className="muted small">
            {when(t.occurredAt)}
            {t.assigned ? `, ${t.assigned}` : ""}
            {t.opportunityId ? `, opportunity ${t.opportunityId}` : ""}
            {canWrite && t.kind === "task" && !t.completedAt && t.recordSource === "crm" && (
              <>
                {" "}
                <button
                  type="button"
                  className="btn"
                  disabled={busy}
                  onClick={() => act(() => completeCompanyActivity(t.id))}
                >
                  Mark done
                </button>
              </>
            )}
          </div>
        </div>
      ))}
    </div>
  );
}
