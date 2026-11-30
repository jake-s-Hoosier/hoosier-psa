import type { ScheduleEntry } from "@hoosier/shared";
import { useCallback, useEffect, useState } from "react";
import { getDispatchBoard, updateScheduleEntry } from "./api";
import { msg } from "./common";

const DAY = 86_400_000;
const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const addDays = (d: Date, n: number) => {
  const x = new Date(d);
  x.setDate(x.getDate() + n);
  return x;
};
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

/**
 * A phone-sized view of one person's day: their visits in time order, big enough to tap, with the ticket
 * one tap away. It reads the same dispatch data as the board, so nothing here is separate to keep in step.
 */
export function MyDayPage({
  memberId,
  can,
}: {
  memberId: number | null;
  can: (key: string) => boolean;
}) {
  const [day, setDay] = useState(() => startOfDay(new Date()));
  const [entries, setEntries] = useState<ScheduleEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refresh = useCallback(() => setReload((n) => n + 1), []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is a manual refetch trigger
  useEffect(() => {
    const ctl = new AbortController();
    getDispatchBoard(day.toISOString(), addDays(day, 1).toISOString(), ctl.signal)
      .then((b) => {
        setEntries(
          b.entries
            .filter((e) => e.memberId === memberId)
            .sort((a, z) => a.startsAt.localeCompare(z.startsAt)),
        );
        setError(null);
      })
      .catch((e) => {
        if (!ctl.signal.aborted) setError(msg(e));
      });
    return () => ctl.abort();
  }, [day, memberId, reload]);

  const setStatus = async (e: ScheduleEntry, status: ScheduleEntry["status"]) => {
    try {
      await updateScheduleEntry(e.id, { status });
      refresh();
    } catch (err) {
      setError(msg(err));
    }
  };

  const today = startOfDay(new Date()).getTime() === day.getTime();
  return (
    <div className="myday">
      <div className="page-header">
        <h2>My day</h2>
      </div>
      <div className="myday-nav">
        <button type="button" className="btn" onClick={() => setDay(addDays(day, -1))}>
          Previous
        </button>
        <strong>
          {today ? "Today, " : ""}
          {day.toLocaleDateString("en-US", { weekday: "long", month: "short", day: "numeric" })}
        </strong>
        <button type="button" className="btn" onClick={() => setDay(addDays(day, 1))}>
          Next
        </button>
      </div>
      {!today && (
        <button type="button" className="link" onClick={() => setDay(startOfDay(new Date()))}>
          Back to today
        </button>
      )}
      {memberId === null && <div className="state">Sign in to see your own schedule.</div>}
      {error && <div className="state error">{error}</div>}
      {!entries && !error && memberId !== null && <div className="state">Loading…</div>}
      {entries && entries.length === 0 && <div className="state">Nothing scheduled.</div>}
      {entries?.map((e) => (
        <div key={e.id} className={`card myday-card${e.status === "completed" ? " done" : ""}`}>
          <div className="myday-time">
            {new Date(e.startsAt).getTime() < day.getTime() &&
            new Date(e.endsAt).getTime() > day.getTime() + DAY
              ? "All day"
              : `${clock(e.startsAt)} to ${clock(e.endsAt)}`}
          </div>
          {e.kind === "ticket" && e.ticketId ? (
            <a className="myday-title" href={`#/tickets/${e.ticketId}`}>
              #{e.ticketId} {e.ticketSummary}
            </a>
          ) : (
            <div className="myday-title">{e.title}</div>
          )}
          {e.company && <div className="muted">{e.company}</div>}
          {e.site && <div className="muted">{e.site}</div>}
          {e.notes && <div className="small">{e.notes}</div>}
          {(can("dispatch.write") || can("dispatch.update_own")) && e.kind === "ticket" && (
            <div className="field-row">
              {e.status === "completed" ? (
                <button type="button" className="btn" onClick={() => setStatus(e, "scheduled")}>
                  Reopen
                </button>
              ) : (
                <button
                  type="button"
                  className="btn primary"
                  onClick={() => setStatus(e, "completed")}
                >
                  Mark visit done
                </button>
              )}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
