import { useCallback, useEffect, useState } from "react";
import { SortTable } from "./SortTable";
import {
  type CampaignDetail,
  type CampaignSummary,
  type EmailTemplate,
  type Segment,
  createCampaign,
  createEmailTemplate,
  getCampaign,
  listCampaigns,
  listEmailTemplates,
  listSegments,
  prepareCampaign,
  recordCampaign,
} from "./api";
import { msg } from "./common";

const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  prepared: "Prepared (nothing sent)",
  recorded: "Recorded (nothing sent)",
};

/** Email campaigns. Sending is record-only for now: a run marks who would get the email and logs it on their timeline. */
export function CampaignsPage({ canManage }: { canManage: boolean }) {
  const [items, setItems] = useState<CampaignSummary[] | null>(null);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tName, setTName] = useState("");
  const [tSubject, setTSubject] = useState("");
  const [tBody, setTBody] = useState("");
  const [cName, setCName] = useState("");
  const [cTemplate, setCTemplate] = useState("");
  const [cSegment, setCSegment] = useState("");

  const load = useCallback(() => {
    listCampaigns()
      .then((r) => setItems(r.items))
      .catch((e) => setError(msg(e)));
    listEmailTemplates()
      .then((r) => setTemplates(r.items))
      .catch((e) => setError(msg(e)));
    listSegments()
      .then((r) => setSegments(r.items.filter((s) => s.entity === "contact")))
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const open = (id: number) =>
    getCampaign(id)
      .then(setDetail)
      .catch((e) => setError(msg(e)));

  const run = async (fn: () => Promise<unknown>, reopen?: number) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      load();
      if (reopen) await open(reopen);
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <div className="page-header">
        <h2>Campaigns</h2>
        <span className="muted">
          Pick a template and a list of contacts, then prepare it to see who would get it. Nothing
          is sent yet: recording marks each person and logs the email on their timeline. Contacts
          who opted out of marketing, or have no email, are skipped.
        </span>
      </div>
      {error && <div className="state error">{error}</div>}

      <div className="card">
        {items && items.length === 0 && <div className="state">No campaigns yet.</div>}
        {items && items.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>Name</th>
                <th>Template</th>
                <th>List</th>
                <th>Status</th>
                <th>Would send</th>
                <th>Recorded</th>
                <th>Skipped</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((c) => (
                <tr key={c.id}>
                  <td>{c.name}</td>
                  <td>{c.template}</td>
                  <td>{c.segment}</td>
                  <td>{STATUS_LABEL[c.status] ?? c.status}</td>
                  <td>{c.queued}</td>
                  <td>{c.recorded}</td>
                  <td>{c.skipped}</td>
                  <td>
                    <button type="button" className="btn" onClick={() => open(c.id)}>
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
        <div className="card pad">
          <h3>{detail.name}</h3>
          <p>
            {STATUS_LABEL[detail.status] ?? detail.status}
            {detail.sender ? `, sender: ${detail.sender}` : ""}
          </p>
          <p className="small">
            {Object.entries(detail.counts)
              .map(([k, n]) => `${k.replace(/_/g, " ")}: ${n}`)
              .join(" · ") || "Not prepared yet"}
          </p>
          {canManage && detail.status !== "recorded" && (
            <div className="field-row">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() => run(() => prepareCampaign(detail.id), detail.id)}
              >
                {detail.status === "draft" ? "Prepare" : "Prepare again"}
              </button>
              {detail.status === "prepared" && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Record this campaign? Nothing is emailed; each person is marked and the email is logged on their timeline.",
                      )
                    )
                      void run(() => recordCampaign(detail.id), detail.id);
                  }}
                >
                  Record (nothing is sent)
                </button>
              )}
            </div>
          )}
          {detail.recipients.length > 0 && (
            <SortTable>
              <thead>
                <tr>
                  <th>Contact</th>
                  <th>Email</th>
                  <th>Status</th>
                  <th>Subject</th>
                </tr>
              </thead>
              <tbody>
                {detail.recipients.map((r) => (
                  <tr key={r.id}>
                    <td>{r.contact ?? `#${r.contactId}`}</td>
                    <td>{r.email ?? ""}</td>
                    <td>{r.status.replace(/_/g, " ")}</td>
                    <td className="small">{r.subject ?? ""}</td>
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
        <>
          <div className="card pad">
            <h3>New template</h3>
            <p className="small">
              Merge fields: {"{{first_name}}"}, {"{{last_name}}"} and {"{{company}}"}.
            </p>
            <input placeholder="Name" value={tName} onChange={(e) => setTName(e.target.value)} />
            <input
              placeholder="Subject"
              value={tSubject}
              onChange={(e) => setTSubject(e.target.value)}
            />
            <textarea
              rows={6}
              placeholder="Message"
              value={tBody}
              onChange={(e) => setTBody(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={busy || !tName.trim() || !tSubject.trim() || !tBody.trim()}
              onClick={() =>
                run(async () => {
                  await createEmailTemplate({ name: tName, subject: tSubject, body: tBody });
                  setTName("");
                  setTSubject("");
                  setTBody("");
                })
              }
            >
              Save template
            </button>
          </div>

          <div className="card pad">
            <h3>New campaign</h3>
            <input placeholder="Name" value={cName} onChange={(e) => setCName(e.target.value)} />
            <select value={cTemplate} onChange={(e) => setCTemplate(e.target.value)}>
              <option value="">Template…</option>
              {templates.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.name}
                </option>
              ))}
            </select>
            <select value={cSegment} onChange={(e) => setCSegment(e.target.value)}>
              <option value="">List of contacts…</option>
              {segments.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              className="btn"
              disabled={busy || !cName.trim() || !cTemplate || !cSegment}
              onClick={() =>
                run(async () => {
                  await createCampaign({
                    name: cName,
                    templateId: Number(cTemplate),
                    segmentId: Number(cSegment),
                  });
                  setCName("");
                })
              }
            >
              Create campaign
            </button>
            {segments.length === 0 && (
              <p className="small">Make a list of contacts on the Segments page first.</p>
            )}
          </div>
        </>
      )}
    </>
  );
}
