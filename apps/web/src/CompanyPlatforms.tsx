import type { CompanyPlatform, Site } from "@hoosier/shared";
import { useCallback, useEffect, useState } from "react";
import {
  createCompanyPlatform,
  deleteCompanyPlatform,
  listCompanyPlatforms,
  updateCompanyPlatform,
} from "./api";
import { msg, shortDate } from "./common";

/** Manufacturers we sell most. The field still takes anything typed in. */
const MANUFACTURERS = [
  "Verkada",
  "Brivo",
  "Alta / Openpath",
  "ProdataKey (PDK)",
  "Alarm.com",
  "Digital Watchdog / Nx",
  "Genetec",
  "Milestone",
  "Axis",
  "Hanwha",
  "Avigilon",
  "Lenel",
  "Honeywell",
  "Bosch",
  "DMP",
  "Ubiquiti",
];

/** What we sold this customer, and who the manufacturer's rep was when we sold it. */
export function CompanyPlatforms(props: { companyId: number; canWrite: boolean; sites: Site[] }) {
  const { companyId, canWrite, sites } = props;
  const [items, setItems] = useState<CompanyPlatform[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [dialog, setDialog] = useState<CompanyPlatform | "new" | null>(null);
  const [reload, setReload] = useState(0);

  // biome-ignore lint/correctness/useExhaustiveDependencies: reload is a manual refetch trigger
  useEffect(() => {
    const controller = new AbortController();
    setError(null);
    listCompanyPlatforms(companyId, controller.signal)
      .then((r) => setItems(r.items))
      .catch((e) => {
        if (!controller.signal.aborted) setError(msg(e));
      });
    return () => controller.abort();
  }, [companyId, reload]);

  const refresh = useCallback(() => setReload((n) => n + 1), []);

  return (
    <div className="card card-pad section">
      <div className="section-head">
        <h3>Platforms sold{items ? ` (${items.length})` : ""}</h3>
        {canWrite && (
          <button type="button" className="btn" onClick={() => setDialog("new")}>
            Add platform
          </button>
        )}
      </div>
      <p className="muted small">
        What we sold this customer, and the manufacturer rep at the point of sale.
      </p>
      {error && <div className="state error">Could not load platforms: {error}</div>}
      {!error && !items && <div className="state">Loading...</div>}
      {items && items.length === 0 && <div className="muted">Nothing recorded yet.</div>}
      {items?.map((p) => (
        <div key={p.id} className="site-card">
          <strong>{p.manufacturer}</strong>
          {p.platform && <span> &middot; {p.platform}</span>}
          {p.soldOn && <span className="badge">Sold {shortDate(p.soldOn)}</span>}
          {p.siteName && <span className="badge">{p.siteName}</span>}
          <div>
            <span className="muted">Manufacturer rep: </span>
            {p.repName ?? <span className="muted">not recorded</span>}
            {p.repEmail && (
              <>
                {" "}
                <a className="link" href={`mailto:${p.repEmail}`}>
                  {p.repEmail}
                </a>
              </>
            )}
            {p.repPhone && (
              <>
                {" "}
                <a className="link" href={`tel:${p.repPhone}`}>
                  {p.repPhone}
                </a>
              </>
            )}
          </div>
          {p.notes && <div className="muted">{p.notes}</div>}
          {canWrite && (
            <div className="chips">
              <button type="button" className="link" onClick={() => setDialog(p)}>
                Edit
              </button>
            </div>
          )}
        </div>
      ))}
      {dialog && (
        <PlatformDialog
          companyId={companyId}
          record={dialog === "new" ? null : dialog}
          sites={sites}
          onClose={() => setDialog(null)}
          onSaved={() => {
            setDialog(null);
            refresh();
          }}
        />
      )}
    </div>
  );
}

function PlatformDialog(props: {
  companyId: number;
  record: CompanyPlatform | null;
  sites: Site[];
  onClose: () => void;
  onSaved: () => void;
}) {
  const r = props.record;
  const [f, setF] = useState({
    manufacturer: r?.manufacturer ?? "",
    platform: r?.platform ?? "",
    soldOn: r?.soldOn ?? "",
    siteId: r?.siteId ?? null,
    repName: r?.repName ?? "",
    repEmail: r?.repEmail ?? "",
    repPhone: r?.repPhone ?? "",
    notes: r?.notes ?? "",
  });
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = <K extends keyof typeof f>(k: K, v: (typeof f)[K]) => setF((p) => ({ ...p, [k]: v }));
  const text = (v: string) => v.trim() || null;

  const save = async () => {
    const body = {
      manufacturer: f.manufacturer.trim(),
      platform: text(f.platform),
      soldOn: f.soldOn || null,
      siteId: f.siteId,
      repName: text(f.repName),
      repEmail: text(f.repEmail),
      repPhone: text(f.repPhone),
      notes: text(f.notes),
    };
    setBusy(true);
    try {
      if (r) await updateCompanyPlatform(props.companyId, r.id, body);
      else await createCompanyPlatform(props.companyId, body);
      props.onSaved();
    } catch (e) {
      setError(msg(e));
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!r || !window.confirm("Remove this platform record?")) return;
    setBusy(true);
    try {
      await deleteCompanyPlatform(props.companyId, r.id);
      props.onSaved();
    } catch (e) {
      setError(msg(e));
      setBusy(false);
    }
  };

  return (
    <dialog open className="dialog" aria-label={r ? "Edit platform" : "Add platform"}>
      <h3>{r ? "Edit platform sold" : "Add platform sold"}</h3>
      {error && <div className="state error">{error}</div>}
      <div className="field-row">
        <label>
          Manufacturer
          <input
            className="input"
            list="platform-manufacturers"
            value={f.manufacturer}
            onChange={(e) => set("manufacturer", e.target.value)}
          />
          <datalist id="platform-manufacturers">
            {MANUFACTURERS.map((m) => (
              <option key={m} value={m} />
            ))}
          </datalist>
        </label>
        <label>
          Platform or product line
          <input
            className="input"
            placeholder="Command, Access Control, Cloud Video..."
            value={f.platform}
            onChange={(e) => set("platform", e.target.value)}
          />
        </label>
      </div>
      <div className="field-row">
        <label>
          Date sold
          <input
            className="input"
            type="date"
            value={f.soldOn}
            onChange={(e) => set("soldOn", e.target.value)}
          />
        </label>
        <label>
          Site (optional)
          <select
            className="input"
            value={f.siteId ?? ""}
            onChange={(e) => set("siteId", e.target.value ? Number(e.target.value) : null)}
          >
            <option value="">Whole customer</option>
            {props.sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <h4>Manufacturer rep at the point of sale</h4>
      <div className="field-row">
        <label>
          Name
          <input
            className="input"
            value={f.repName}
            onChange={(e) => set("repName", e.target.value)}
          />
        </label>
        <label>
          Phone
          <input
            className="input"
            value={f.repPhone}
            onChange={(e) => set("repPhone", e.target.value)}
          />
        </label>
      </div>
      <label>
        Email
        <input
          className="input"
          type="email"
          value={f.repEmail}
          onChange={(e) => set("repEmail", e.target.value)}
        />
      </label>
      <label>
        Notes
        <textarea
          className="input"
          rows={3}
          value={f.notes}
          onChange={(e) => set("notes", e.target.value)}
        />
      </label>
      <div className="field-row end">
        {r && (
          <button type="button" className="btn" disabled={busy} onClick={remove}>
            Remove
          </button>
        )}
        <button type="button" className="btn" onClick={props.onClose}>
          Cancel
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={busy || !f.manufacturer.trim()}
          onClick={save}
        >
          Save
        </button>
      </div>
    </dialog>
  );
}
