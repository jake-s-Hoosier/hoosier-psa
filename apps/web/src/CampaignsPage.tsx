import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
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
  draft: "Draft: not prepared yet",
  prepared: "Prepared: nothing sent",
  recorded: "Recorded: nothing sent",
};

const tick = (done: boolean) => (done ? "✓" : "○");

/** Email campaigns. Sending is record-only for now: a run marks who would get the email and logs it on their timeline. */
export function CampaignsPage({ canManage }: { canManage: boolean }) {
  const [items, setItems] = useState<CampaignSummary[] | null>(null);
  const [templates, setTemplates] = useState<EmailTemplate[]>([]);
  const [segments, setSegments] = useState<Segment[]>([]);
  const [detail, setDetail] = useState<CampaignDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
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

  const run = async (fn: () => Promise<unknown>, reopen?: number, done?: string) => {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (done) setNotice(done);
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
        <h2>Email campaigns</h2>
        <span className="muted">Send one message to a whole list of contacts.</span>
      </div>

      <HowTo id="campaigns" title="How email campaigns work">
        <ol>
          <li>
            Make a <strong>list of contacts</strong> on the Lists page (for example, everyone at
            active customers).
          </li>
          <li>
            Write a <strong>template</strong> below: a subject and a message. Type{" "}
            <code>{"{{first_name}}"}</code>, <code>{"{{last_name}}"}</code> or{" "}
            <code>{"{{company}}"}</code> and each person's own details are filled in.
          </li>
          <li>
            Create a <strong>campaign</strong> that pairs one template with one list.
          </li>
          <li>
            Open the campaign and press <strong>Prepare</strong>. You'll see exactly who would get
            it, and who is skipped (opted out of marketing, or no email address).
          </li>
          <li>
            Press <strong>Record</strong> when it looks right.{" "}
            <strong>Nothing is emailed yet.</strong> Recording only notes it on each person's
            timeline as "RECORDED (not sent)". Real sending comes later, once a sender is chosen.
          </li>
        </ol>
      </HowTo>

      {error && <div className="state error">{error}</div>}
      {notice && <div className="state">{notice}</div>}

      <div className="card card-pad">
        <h3>Where you are</h3>
        <ul className="checklist">
          <li>
            {tick(segments.length > 0)} A list of contacts{" "}
            <span className="muted">
              ({segments.length} so far
              {segments.length === 0 ? "; make one on the Lists page, choosing Contacts" : ""})
            </span>
          </li>
          <li>
            {tick(templates.length > 0)} A template{" "}
            <span className="muted">({templates.length} so far)</span>
          </li>
          <li>
            {tick((items?.length ?? 0) > 0)} A campaign{" "}
            <span className="muted">({items?.length ?? 0} so far)</span>
          </li>
        </ul>
      </div>

      <div className="card">
        <div className="card-pad">
          <h3>Your campaigns</h3>
        </div>
        {items && items.length === 0 && (
          <div className="state">No campaigns yet. Use the forms below to make one.</div>
        )}
        {items && items.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>Name</th>
                <th>Template</th>
                <th>List</th>
                <th>Status</th>
                <th>Would get it</th>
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
        <div className="card card-pad">
          <h3>{detail.name}</h3>
          <p>
            <strong>{STATUS_LABEL[detail.status] ?? detail.status}</strong>
            {detail.sender ? `, sender: ${detail.sender}` : ""}
          </p>
          <p className="small">
            {Object.entries(detail.counts)
              .map(([k, n]) => `${k.replace(/_/g, " ")}: ${n}`)
              .join(" · ") || "Not prepared yet. Press Prepare to see who would get it."}
          </p>
          {canManage && detail.status !== "recorded" && (
            <div className="field-row">
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  run(() => prepareCampaign(detail.id), detail.id, "Prepared. Nothing was sent.")
                }
              >
                {detail.status === "draft" ? "1. Prepare (see who gets it)" : "Prepare again"}
              </button>
              {detail.status === "prepared" && (
                <button
                  type="button"
                  className="btn primary"
                  disabled={busy}
                  onClick={() => {
                    if (
                      window.confirm(
                        "Record this campaign? Nothing is emailed. Each person is marked and the email is noted on their timeline.",
                      )
                    )
                      void run(
                        () => recordCampaign(detail.id),
                        detail.id,
                        "Recorded. Nothing was emailed.",
                      );
                  }}
                >
                  2. Record (nothing is sent)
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
                  <th>Subject they'd see</th>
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
          <div className="field-row">
            <button type="button" className="btn" onClick={() => setDetail(null)}>
              Close
            </button>
          </div>
        </div>
      )}

      {canManage && (
        <>
          <div className="card card-pad form-stack">
            <h3>Step 2: write a template</h3>
            <label>
              Template name (only you see this)
              <input
                className="input"
                value={tName}
                onChange={(e) => setTName(e.target.value)}
                placeholder="Winter check-in"
              />
            </label>
            <label>
              Subject
              <input
                className="input"
                value={tSubject}
                onChange={(e) => setTSubject(e.target.value)}
                placeholder="Hello {{first_name}} from Hoosier Security"
              />
            </label>
            <label>
              Message
              <textarea
                className="input"
                rows={6}
                value={tBody}
                onChange={(e) => setTBody(e.target.value)}
                placeholder="Hi {{first_name}}, how is everything at {{company}}?"
              />
            </label>
            <div className="field-row">
              <button
                type="button"
                className="btn"
                disabled={busy || !tName.trim() || !tSubject.trim() || !tBody.trim()}
                onClick={() =>
                  run(
                    async () => {
                      await createEmailTemplate({ name: tName, subject: tSubject, body: tBody });
                      setTName("");
                      setTSubject("");
                      setTBody("");
                    },
                    undefined,
                    "Template saved. It now shows in the campaign form below.",
                  )
                }
              >
                Save template
              </button>
            </div>
          </div>

          <div className="card card-pad form-stack">
            <h3>Step 3: create a campaign</h3>
            <label>
              Campaign name
              <input
                className="input"
                value={cName}
                onChange={(e) => setCName(e.target.value)}
                placeholder="Winter check-in 2026"
              />
            </label>
            <label>
              Template to send
              <select
                className="input"
                value={cTemplate}
                onChange={(e) => setCTemplate(e.target.value)}
              >
                <option value="">Choose a template…</option>
                {templates.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Who gets it (a list of contacts)
              <select
                className="input"
                value={cSegment}
                onChange={(e) => setCSegment(e.target.value)}
              >
                <option value="">Choose a list…</option>
                {segments.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            {segments.length === 0 && (
              <p className="small">
                There are no contact lists yet. Open the Lists page, pick Contacts, and save one.
              </p>
            )}
            <div className="field-row">
              <button
                type="button"
                className="btn"
                disabled={busy || !cName.trim() || !cTemplate || !cSegment}
                onClick={() =>
                  run(
                    async () => {
                      await createCampaign({
                        name: cName,
                        templateId: Number(cTemplate),
                        segmentId: Number(cSegment),
                      });
                      setCName("");
                    },
                    undefined,
                    "Campaign created. Open it in the table above and press Prepare.",
                  )
                }
              >
                Create campaign
              </button>
            </div>
          </div>
        </>
      )}
    </>
  );
}
