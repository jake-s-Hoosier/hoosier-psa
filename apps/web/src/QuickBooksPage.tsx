import { useCallback, useEffect, useState } from "react";
import { Pill } from "./Pill";
import { SortTable } from "./SortTable";
import {
  type QbExport,
  type QbStatus,
  downloadQwc,
  getQbStatus,
  listQbExports,
  queueQbExport,
  retryQbExport,
} from "./api";
import { msg } from "./common";

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "");

/** The QuickBooks test connection: set up once, check the names, watch what was sent. */
export function QuickBooksPage() {
  const [status, setStatus] = useState<QbStatus | null>(null);
  const [items, setItems] = useState<QbExport[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    getQbStatus()
      .then(setStatus)
      .catch((e) => setError(msg(e)));
    listQbExports()
      .then((r) => setItems(r.items))
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
    // Results arrive when the Web Connector next calls (every few minutes), so refresh quietly.
    const t = setInterval(load, 15_000);
    return () => clearInterval(t);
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

  const waiting = (status?.counts.pending ?? 0) + (status?.counts.in_progress ?? 0);

  return (
    <>
      <div className="page-header">
        <h2>QuickBooks</h2>
        <span className="muted">Test connection</span>
      </div>
      {error && <div className="state error">{error}</div>}

      <div className="card card-pad">
        {!status && !error && <div className="state">Loading…</div>}
        {status && !status.enabled && (
          <div className="state">
            The QuickBooks connection is not switched on in this environment. It is only ever
            switched on for testing, and points at one named test company file.
          </div>
        )}
        {status?.enabled && (
          <>
            <p>
              <strong>Talks only to:</strong> <span className="mono">{status.companyFile}</span>
              <br />
              <span className="muted">
                QuickBooks Web Connector user: {status.userName}. Nothing waiting is sent until the
                Web Connector next calls in; {waiting} waiting now.
              </span>
            </p>
            <div className="field-row">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => act(downloadQwc)}
              >
                Download setup file (.qwc)
              </button>
              <button
                type="button"
                className="btn primary"
                disabled={busy}
                onClick={() => act(() => queueQbExport({ kind: "preflight" }))}
              >
                Check QuickBooks for the names we need
              </button>
            </div>
          </>
        )}
      </div>

      {status?.lastCheck && (
        <div className="card card-pad">
          <h3>Last check ({when(status.lastCheck.finishedAt)})</h3>
          <SortTable>
            <thead>
              <tr>
                <th>What</th>
                <th>Found in QuickBooks</th>
                <th>Missing: create these in the test company</th>
              </tr>
            </thead>
            <tbody>
              {status.lastCheck.result.groups.map((g) => (
                <tr key={g.what}>
                  <td>{g.what}</td>
                  <td>{g.found.length}</td>
                  <td>
                    {g.missing.length === 0 ? (
                      <Pill label="All there" tone="ok" />
                    ) : (
                      g.missing.join(", ")
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </SortTable>
        </div>
      )}

      <div className="card">
        <h3 className="pad">What was sent</h3>
        {items && items.length === 0 && (
          <div className="state">
            Nothing yet. Use “Send to QuickBooks” on a company or a posted invoice.
          </div>
        )}
        {items && items.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>Item</th>
                <th>Status</th>
                <th>Result</th>
                <th>Queued</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((i) => (
                <tr key={i.id}>
                  <td>
                    {i.kind === "customer" ? "Customer: " : ""}
                    {i.label}
                  </td>
                  <td>
                    <Pill
                      label={
                        i.status === "done"
                          ? i.adopted
                            ? "Already there"
                            : "Sent"
                          : i.status === "in_progress"
                            ? "Sending"
                            : i.status === "pending"
                              ? "Waiting"
                              : "Failed"
                      }
                      tone={i.status === "done" ? "ok" : i.status === "error" ? "bad" : "warn"}
                    />
                  </td>
                  <td className="small">
                    {i.status === "error"
                      ? `${i.errorCode ?? ""} ${i.errorMessage ?? ""}`
                      : (i.qbTxnId ?? i.qbListId ?? "")}
                  </td>
                  <td className="small">{when(i.createdAt)}</td>
                  <td>
                    {i.status === "error" && (
                      <button
                        type="button"
                        className="btn"
                        disabled={busy}
                        onClick={() => act(() => retryQbExport(i.id))}
                      >
                        Retry
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </SortTable>
        )}
      </div>
    </>
  );
}
