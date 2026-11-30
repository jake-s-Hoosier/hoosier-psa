import { useEffect, useState } from "react";
import { type AuditEntity, type AuditEntry, getAudit } from "./api";
import { msg } from "./common";

const ACTION: Record<AuditEntry["action"], string> = {
  INSERT: "added",
  UPDATE: "changed",
  DELETE: "deleted",
};

/** Column names read as words: "bill_cycle" becomes "Bill cycle". */
const fieldName = (f: string) => {
  const w = f.replace(/_id$/, "").replace(/_/g, " ");
  return w.charAt(0).toUpperCase() + w.slice(1);
};

const when = (iso: string) =>
  new Date(iso).toLocaleString("en-US", {
    timeZone: "America/Indiana/Indianapolis",
    month: "short",
    day: "numeric",
    year: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });

const value = (v: string | null) =>
  v === null ? "(empty)" : v.length > 120 ? `${v.slice(0, 120)}…` : v;

/**
 * Who changed what and when, for one record and the things that belong to it. Read-only; the database keeps
 * this history on its own, so it also covers changes made outside the screens.
 */
export function HistoryPanel(props: { entity: AuditEntity; id: number }) {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<AuditEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    const ctl = new AbortController();
    setItems(null);
    getAudit(props.entity, props.id, ctl.signal)
      .then((r) => {
        setItems(r.items);
        setError(null);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(msg(e));
      });
    return () => ctl.abort();
  }, [open, props.entity, props.id]);

  return (
    <section className="history">
      <button
        type="button"
        className="link"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
      >
        {open ? "Hide history" : "History"}
      </button>
      {open && (
        <>
          {error && <div className="state error">{error}</div>}
          {!items && !error && <div className="state">Loading…</div>}
          {items && items.length === 0 && <div className="muted">No changes recorded.</div>}
          {items && items.length > 0 && (
            <ol className="history-list">
              {items.map((e) => (
                <li key={e.id}>
                  <div>
                    <strong>{e.by ?? "System"}</strong> {ACTION[e.action]}{" "}
                    {e.what === "Record" ? "this record" : e.what.toLowerCase()}
                    {e.label && e.what !== "Record" && <> “{e.label}”</>}
                    <span className="muted small"> · {when(e.at)}</span>
                  </div>
                  {e.changes.length > 0 && (
                    <ul className="history-changes">
                      {e.changes.map((c) => (
                        <li key={c.field}>
                          {fieldName(c.field)}: <span className="muted">{value(c.from)}</span> →{" "}
                          {value(c.to)}
                        </li>
                      ))}
                    </ul>
                  )}
                </li>
              ))}
            </ol>
          )}
        </>
      )}
    </section>
  );
}
