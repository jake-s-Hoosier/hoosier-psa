import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import {
  type FormSubmission,
  type LeadForm,
  type LeadFormField,
  type LifecycleStage,
  type Lookups,
  createLeadForm,
  getLookups,
  listFormSubmissions,
  listLeadForms,
  listLifecycleStages,
  setAcceptSubmissions,
  updateLeadForm,
} from "./api";
import { msg } from "./common";

const FIELDS: Array<{ key: LeadFormField["key"]; label: string }> = [
  { key: "first_name", label: "First name" },
  { key: "last_name", label: "Last name" },
  { key: "email", label: "Email" },
  { key: "phone", label: "Phone" },
  { key: "company_name", label: "Company" },
  { key: "message", label: "How can we help?" },
];
const STATUS: Record<string, string> = {
  processed: "New lead",
  duplicate: "Known contact",
  spam: "Blocked as a bot",
  error: "Error",
};
const slugify = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);

type Mode = "off" | "optional" | "required";

function toMode(fields: LeadFormField[], key: string): Mode {
  const f = fields.find((x) => x.key === key);
  return !f ? "off" : f.required ? "required" : "optional";
}
function toFields(modes: Record<string, Mode>): LeadFormField[] {
  return FIELDS.filter((f) => f.key === "email" || modes[f.key] !== "off").map((f) => ({
    key: f.key,
    required: f.key === "email" ? true : modes[f.key] === "required",
  }));
}

export function FormsPage({ canManage }: { canManage: boolean }) {
  const [forms, setForms] = useState<LeadForm[]>([]);
  const [accepting, setAccepting] = useState(false);
  const [stages, setStages] = useState<LifecycleStage[]>([]);
  const [lookups, setLookups] = useState<Lookups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [open, setOpen] = useState<{ form: LeadForm; subs: FormSubmission[] } | null>(null);

  // editor: null = closed, 0 = new, otherwise the form id
  const [editing, setEditing] = useState<number | null>(null);
  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [heading, setHeading] = useState("");
  const [intro, setIntro] = useState("");
  const [source, setSource] = useState("");
  const [stageId, setStageId] = useState("");
  const [owner, setOwner] = useState("");
  const [success, setSuccess] = useState("Thank you. We will be in touch soon.");
  const [modes, setModes] = useState<Record<string, Mode>>({});

  const load = useCallback(() => {
    listLeadForms()
      .then((r) => {
        setForms(r.items);
        setAccepting(r.acceptSubmissions);
      })
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
  }, [load]);
  useEffect(() => {
    listLifecycleStages()
      .then((r) => setStages(r.items))
      .catch(() => undefined);
    getLookups()
      .then(setLookups)
      .catch(() => undefined);
  }, []);

  function startNew() {
    setEditing(0);
    setName("");
    setSlug("");
    setSlugTouched(false);
    setHeading("");
    setIntro("");
    setSource("");
    setStageId("");
    setOwner("");
    setSuccess("Thank you. We will be in touch soon.");
    setModes({
      first_name: "required",
      last_name: "optional",
      email: "required",
      phone: "optional",
      company_name: "optional",
      message: "optional",
    });
    setError(null);
  }
  function startEdit(f: LeadForm) {
    setEditing(f.id);
    setName(f.name);
    setSlug(f.slug);
    setSlugTouched(true);
    setHeading(f.heading ?? "");
    setIntro(f.intro ?? "");
    setSource(f.sourceTag);
    setStageId(f.lifecycleStageId ? String(f.lifecycleStageId) : "");
    setOwner(f.ownerMemberId ? String(f.ownerMemberId) : "");
    setSuccess(f.successMessage);
    setModes(Object.fromEntries(FIELDS.map((x) => [x.key, toMode(f.fields, x.key)])));
    setError(null);
  }

  async function save() {
    setError(null);
    try {
      const body = {
        name,
        heading: heading || null,
        intro: intro || null,
        fields: toFields(modes),
        sourceTag: source,
        lifecycleStageId: stageId ? Number(stageId) : null,
        ownerMemberId: owner ? Number(owner) : null,
        successMessage: success,
      };
      if (editing === 0) await createLeadForm({ ...body, slug });
      else if (editing) await updateLeadForm(editing, body);
      setEditing(null);
      setNotice("Saved. New forms start switched off until you turn them on.");
      load();
    } catch (e) {
      setError(msg(e));
    }
  }
  async function toggleForm(f: LeadForm) {
    try {
      await updateLeadForm(f.id, { isActive: !f.isActive });
      load();
    } catch (e) {
      setError(msg(e));
    }
  }
  async function toggleAccepting() {
    try {
      const r = await setAcceptSubmissions(!accepting);
      setAccepting(r.acceptSubmissions);
      setNotice(
        r.acceptSubmissions
          ? "Public forms are ON."
          : "Public forms are OFF. Visitors see a not-found page.",
      );
    } catch (e) {
      setError(msg(e));
    }
  }
  async function showSubs(f: LeadForm) {
    try {
      const r = await listFormSubmissions(f.id);
      setOpen({ form: f, subs: r.items });
    } catch (e) {
      setError(msg(e));
    }
  }
  const link = (f: LeadForm) => `${window.location.origin}/f/${f.slug}`;

  return (
    <div className="form-stack">
      <h2>Lead forms</h2>
      <HowTo id="forms" title="How lead forms work">
        <p>
          A lead form is a short page on the web where a prospect leaves their details. Each person
          who fills one in becomes a company and contact in the CRM, tagged with the{" "}
          <b>lead source</b> you choose, with a note on their timeline. If you pick an owner, that
          person also gets a follow-up task due the next day. Someone who is already in the CRM
          (matched by email) is not duplicated: they just get a new note.
        </p>
        <p>
          Nothing is public until you switch it on twice: the master switch below, and the switch on
          the form itself. Send people the form's link, or put the link on a button on your website.
          Marketing emails are still record-only.
        </p>
      </HowTo>

      {error && <div className="state error">{error}</div>}
      {notice && <div className="state">{notice}</div>}

      <div className="card card-pad">
        <div className="field-row">
          <div>
            <b>Public forms: {accepting ? "ON" : "OFF"}</b>
            <div className="muted small">
              The master switch. While it is off, every form link shows "not found", even for forms
              switched on.
            </div>
          </div>
          {canManage && (
            <button
              type="button"
              className={accepting ? "btn" : "btn primary"}
              onClick={toggleAccepting}
            >
              {accepting ? "Turn off" : "Turn on"}
            </button>
          )}
        </div>
      </div>

      <div className="card card-pad">
        <div className="field-row">
          <b>Your forms</b>
          {canManage && (
            <button type="button" className="btn primary small" onClick={startNew}>
              New form
            </button>
          )}
        </div>
        {forms.length === 0 ? (
          <div className="state muted">No forms yet.</div>
        ) : (
          <table className="table">
            <thead>
              <tr>
                <th>Form</th>
                <th>Lead source</th>
                <th className="num">Leads</th>
                <th>Status</th>
                <th>Link</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {forms.map((f) => (
                <tr key={f.id}>
                  <td>{f.name}</td>
                  <td>{f.sourceTag}</td>
                  <td className="num">{f.submissions ?? 0}</td>
                  <td>{f.isActive ? "On" : "Off"}</td>
                  <td className="small">
                    {f.isActive && accepting ? (
                      <a href={link(f)} target="_blank" rel="noreferrer">
                        {link(f)}
                      </a>
                    ) : (
                      <span className="muted">not public</span>
                    )}
                  </td>
                  <td>
                    <button type="button" className="btn small" onClick={() => showSubs(f)}>
                      Leads
                    </button>{" "}
                    {canManage && (
                      <>
                        <button type="button" className="btn small" onClick={() => startEdit(f)}>
                          Edit
                        </button>{" "}
                        <button type="button" className="btn small" onClick={() => toggleForm(f)}>
                          {f.isActive ? "Switch off" : "Switch on"}
                        </button>
                      </>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      {open && (
        <div className="card card-pad">
          <div className="field-row">
            <b>Leads from "{open.form.name}"</b>
            <button type="button" className="btn small" onClick={() => setOpen(null)}>
              Close
            </button>
          </div>
          {open.subs.length === 0 ? (
            <div className="state muted">Nobody has filled this in yet.</div>
          ) : (
            <table className="table">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Result</th>
                  <th>Email</th>
                  <th>Company</th>
                </tr>
              </thead>
              <tbody>
                {open.subs.map((s) => (
                  <tr key={s.id}>
                    <td>{new Date(s.createdAt).toLocaleString()}</td>
                    <td>{STATUS[s.status] ?? s.status}</td>
                    <td>{s.email ?? ""}</td>
                    <td>{s.companyName ?? ""}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}

      {editing !== null && (
        <div className="card card-pad form-stack">
          <b>{editing === 0 ? "New form" : "Edit form"}</b>
          <label className="field-row">
            Name (for your team)
            <input
              className="input"
              value={name}
              onChange={(e) => {
                setName(e.target.value);
                if (!slugTouched && editing === 0) setSlug(slugify(e.target.value));
              }}
            />
          </label>
          <label className="field-row">
            Web address
            <span>
              /f/
              <input
                className="input"
                value={slug}
                disabled={editing !== 0}
                onChange={(e) => {
                  setSlug(slugify(e.target.value));
                  setSlugTouched(true);
                }}
              />
            </span>
          </label>
          <label className="field-row">
            Heading shown to visitors
            <input className="input" value={heading} onChange={(e) => setHeading(e.target.value)} />
          </label>
          <label className="field-row">
            Short intro
            <textarea
              className="input"
              rows={2}
              value={intro}
              onChange={(e) => setIntro(e.target.value)}
            />
          </label>
          <div>
            <div className="muted small">Questions to ask (email is always asked and required)</div>
            {FIELDS.map((f) => (
              <div className="field-row" key={f.key}>
                <span>{f.label}</span>
                {f.key === "email" ? (
                  <span className="muted small">Required</span>
                ) : (
                  <select
                    className="input"
                    value={modes[f.key] ?? "off"}
                    onChange={(e) => setModes({ ...modes, [f.key]: e.target.value as Mode })}
                  >
                    <option value="off">Don't ask</option>
                    <option value="optional">Ask, optional</option>
                    <option value="required">Ask, required</option>
                  </select>
                )}
              </div>
            ))}
          </div>
          <label className="field-row">
            Lead source tag
            <input
              className="input"
              placeholder="Website: contact page"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            />
          </label>
          <label className="field-row">
            Starting stage
            <select className="input" value={stageId} onChange={(e) => setStageId(e.target.value)}>
              <option value="">Lead (default)</option>
              {stages.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-row">
            Follow-up task goes to
            <select className="input" value={owner} onChange={(e) => setOwner(e.target.value)}>
              <option value="">Nobody (note only)</option>
              {lookups?.members.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field-row">
            Message after sending
            <input className="input" value={success} onChange={(e) => setSuccess(e.target.value)} />
          </label>
          <div className="field-row">
            <button
              type="button"
              className="btn primary"
              onClick={save}
              disabled={!name || !source || !slug}
            >
              Save
            </button>
            <button type="button" className="btn" onClick={() => setEditing(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
