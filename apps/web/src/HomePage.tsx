import type { ScheduleEntry, Ticket } from "@hoosier/shared";
import { type ReactNode, useEffect, useState } from "react";
import { Pill } from "./Pill";
import { getDispatchBoard, getPipeline, getRmrReport, listTickets } from "./api";
import { usd } from "./common";
import { Link } from "./router";

type Load<T> = { state: "loading" } | { state: "ready"; value: T } | { state: "error" };

/** Loads one thing for a tile; a failure shows a dash on that tile only and never blocks the others. */
function useLoad<T>(enabled: boolean, fetcher: (signal: AbortSignal) => Promise<T>): Load<T> {
  const [load, setLoad] = useState<Load<T>>({ state: "loading" });
  // biome-ignore lint/correctness/useExhaustiveDependencies: loads once when the page opens
  useEffect(() => {
    if (!enabled) return;
    const ctl = new AbortController();
    fetcher(ctl.signal)
      .then((value) => setLoad({ state: "ready", value }))
      .catch(() => {
        if (!ctl.signal.aborted) setLoad({ state: "error" });
      });
    return () => ctl.abort();
  }, [enabled]);
  return load;
}

const startOfDay = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate());
const clock = (iso: string) =>
  new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });

function greeting(now: Date): string {
  const h = now.getHours();
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

function Tile(props: { label: string; value: ReactNode; hint?: string; to?: string }) {
  const body = (
    <>
      <div className="tile-value">{props.value}</div>
      <div className="tile-label">{props.label}</div>
      {props.hint && <div className="tile-hint muted small">{props.hint}</div>}
    </>
  );
  return props.to ? (
    <a className="tile card" href={`#${props.to}`}>
      {body}
    </a>
  ) : (
    <div className="tile card">{body}</div>
  );
}

const num = (l: Load<number>) => (l.state === "ready" ? l.value.toLocaleString("en-US") : "–");

/** The page you land on: what is on your plate today, and the numbers a manager checks first. */
export function HomePage(props: {
  can: (key: string) => boolean;
  memberId: number | null;
  firstName: string | null;
}) {
  const { can, memberId } = props;
  const now = new Date();
  const canTickets = can("service.ticket.read");
  const canDispatch = can("dispatch.read");
  const canSales = can("sales.opportunity.read");
  const canReports = can("reports.read");

  const openTickets = useLoad(
    canTickets,
    async (s) =>
      (await listTickets({ q: "", state: "open", excludeProjectTickets: true, limit: 1 }, s)).total,
  );
  const mine = useLoad(canTickets && memberId !== null, (s) =>
    listTickets({ q: "", state: "open", ownerMemberId: memberId ?? undefined, limit: 8 }, s),
  );
  const today = useLoad(canDispatch && memberId !== null, async (s) => {
    const from = startOfDay(now);
    const to = new Date(from.getTime() + 86_400_000);
    const board = await getDispatchBoard(from.toISOString(), to.toISOString(), s);
    return board.entries
      .filter((e) => e.memberId === memberId && e.status !== "canceled")
      .sort((a, z) => a.startsAt.localeCompare(z.startsAt));
  });
  const pipeline = useLoad(canSales, async (s) => {
    const p = await getPipeline(s);
    const open = p.items.filter((i) => !/^(won|lost)$/i.test(i.stage));
    return {
      count: open.reduce((n, i) => n + i.count, 0),
      amount: open.reduce((n, i) => n + Number(i.amount), 0),
    };
  });
  const rmr = useLoad(
    canReports,
    async (s) => (await getRmrReport({ groupBy: "type", floorPct: 30 }, s)).totals,
  );

  const visits: ScheduleEntry[] = today.state === "ready" ? today.value : [];
  const tickets: Ticket[] = mine.state === "ready" ? mine.value.items : [];

  return (
    <div className="home">
      <div className="page-header">
        <div>
          <h2>
            {greeting(now)}
            {props.firstName ? `, ${props.firstName}` : ""}
          </h2>
          <div className="muted">
            {now.toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric" })}
          </div>
        </div>
      </div>

      <div className="tiles">
        {canDispatch && memberId !== null && (
          <Tile
            label="Visits today"
            value={today.state === "ready" ? visits.length : "–"}
            to="/myday"
          />
        )}
        {canTickets && memberId !== null && (
          <Tile
            label="My open tickets"
            value={mine.state === "ready" ? mine.value.total.toLocaleString("en-US") : "–"}
            to="/tickets"
          />
        )}
        {canTickets && (
          <Tile
            label="Open service tickets"
            value={num(openTickets)}
            hint="project tickets excluded"
            to="/tickets"
          />
        )}
        {canSales && (
          <Tile
            label="Open pipeline"
            value={pipeline.state === "ready" ? usd(pipeline.value.amount) : "–"}
            hint={pipeline.state === "ready" ? `${pipeline.value.count} opportunities` : undefined}
            to="/opportunities"
          />
        )}
        {canReports && (
          <Tile
            label="Monthly recurring revenue"
            value={rmr.state === "ready" ? usd(rmr.value.revenue) : "–"}
            hint={rmr.state === "ready" ? `${rmr.value.agreements} agreements` : undefined}
            to="/reports"
          />
        )}
      </div>

      <div className="home-columns">
        {canDispatch && memberId !== null && (
          <section className="card home-panel">
            <header>
              <h3>Today's visits</h3>
              <Link to="/myday">Open my day</Link>
            </header>
            {today.state === "loading" && <div className="state">Loading…</div>}
            {today.state === "ready" && visits.length === 0 && (
              <div className="state">Nothing scheduled today.</div>
            )}
            {visits.slice(0, 8).map((e) => (
              <div key={e.id} className="home-row">
                <span className="home-time">{clock(e.startsAt)}</span>
                <span className="home-main">
                  {e.kind === "ticket" && e.ticketId ? (
                    <Link to={`/tickets/${e.ticketId}`}>{e.ticketSummary}</Link>
                  ) : (
                    e.title
                  )}
                  {e.company && <span className="muted small"> · {e.company}</span>}
                </span>
                {e.status === "completed" && <Pill label="done" tone="ok" />}
              </div>
            ))}
          </section>
        )}
        {canTickets && memberId !== null && (
          <section className="card home-panel">
            <header>
              <h3>My open tickets</h3>
              <Link to="/tickets">All tickets</Link>
            </header>
            {mine.state === "loading" && <div className="state">Loading…</div>}
            {mine.state === "ready" && tickets.length === 0 && (
              <div className="state">No open tickets are assigned to you.</div>
            )}
            {tickets.map((t) => (
              <div key={t.id} className="home-row">
                <span className="home-time mono">{t.id}</span>
                <span className="home-main">
                  <Link to={`/tickets/${t.id}`}>{t.summary}</Link>
                  <span className="muted small"> · {t.company}</span>
                </span>
                <Pill label={t.status} closed={t.isClosed} />
              </div>
            ))}
          </section>
        )}
      </div>
    </div>
  );
}
