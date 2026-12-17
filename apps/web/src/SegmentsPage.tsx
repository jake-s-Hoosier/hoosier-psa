import { useCallback, useEffect, useState } from "react";
import { HowTo } from "./HowTo";
import { SortTable } from "./SortTable";
import {
  type Segment,
  type SegmentFilter,
  createSegment,
  getSegmentMembers,
  listSegments,
} from "./api";
import { msg } from "./common";

/** Fields a segment filter may use, matching the whitelist in the API. */
const FIELDS: Record<"company" | "contact", { key: string; label: string; ops: string[] }[]> = {
  company: [
    { key: "lifecycleStage", label: "Lifecycle stage", ops: ["eq", "neq", "exists"] },
    { key: "leadSource", label: "Lead source", ops: ["eq", "neq", "contains", "exists"] },
    { key: "isLead", label: "Is a lead (true/false)", ops: ["eq"] },
    { key: "leadScore", label: "Lead score", ops: ["eq", "gte", "lte"] },
    { key: "marketingOptOut", label: "Opted out of marketing (true/false)", ops: ["eq"] },
  ],
  contact: [
    { key: "lifecycleStage", label: "Lifecycle stage", ops: ["eq", "neq", "exists"] },
    { key: "leadScore", label: "Lead score", ops: ["eq", "gte", "lte"] },
    { key: "title", label: "Job title", ops: ["eq", "contains", "exists"] },
    { key: "marketingOptOut", label: "Opted out of marketing (true/false)", ops: ["eq"] },
  ],
};

const coerce = (raw: string): string | number | boolean => {
  if (raw === "true") return true;
  if (raw === "false") return false;
  if (raw.trim() !== "" && !Number.isNaN(Number(raw))) return Number(raw);
  return raw;
};

const describe = (f: SegmentFilter) =>
  `${f.field} ${f.op}${f.value === undefined ? "" : ` ${String(f.value)}`}`;

/** Saved lists of companies or contacts, built from a filter. Used later as the audience for campaigns. */
export function SegmentsPage({ canWrite }: { canWrite: boolean }) {
  const [items, setItems] = useState<Segment[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [members, setMembers] = useState<{ name: string; total: number; labels: string[] } | null>(
    null,
  );
  const [name, setName] = useState("");
  const [entity, setEntity] = useState<"company" | "contact">("company");
  const [filter, setFilter] = useState<SegmentFilter[]>([]);
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    listSegments()
      .then((r) => setItems(r.items))
      .catch((e) => setError(msg(e)));
  }, []);
  useEffect(() => {
    load();
  }, [load]);

  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await createSegment({ name, entity, kind: "dynamic", filter });
      setName("");
      setFilter([]);
      load();
    } catch (e) {
      setError(msg(e));
    } finally {
      setBusy(false);
    }
  };

  const defs = FIELDS[entity];

  return (
    <>
      <div className="page-header">
        <h2>Lists</h2>
        <span className="muted">Saved groups of companies or contacts.</span>
      </div>
      <HowTo id="lists" title="How lists work">
        <p>
          A list is a saved group, such as "every contact at an active customer who has not opted
          out of marketing". You describe the group with one or more rules and the list works out
          who is in it each time you look, so it never goes stale.
        </p>
        <ol>
          <li>Under New list, choose whether it is a list of companies or of contacts.</li>
          <li>Add rules. Each rule is a field, a test and a value. All rules must be true.</li>
          <li>Save it, then open it to see who is in it.</li>
        </ol>
        <p>Lists of contacts are what you pick as the audience for an email campaign.</p>
      </HowTo>
      {error && <div className="state error">{error}</div>}

      <div className="card">
        {items && items.length === 0 && (
          <div className="state">No lists yet. Use New list below to make one.</div>
        )}
        {items && items.length > 0 && (
          <SortTable>
            <thead>
              <tr>
                <th>Name</th>
                <th>Of</th>
                <th>Filter</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {items.map((s) => (
                <tr key={s.id}>
                  <td>{s.name}</td>
                  <td>{s.entity === "company" ? "Companies" : "Contacts"}</td>
                  <td className="small">
                    {s.filter.length ? s.filter.map(describe).join("; ") : "Everyone"}
                  </td>
                  <td>
                    <button
                      type="button"
                      className="btn"
                      onClick={() =>
                        getSegmentMembers(s.id)
                          .then((r) =>
                            setMembers({
                              name: s.name,
                              total: r.total,
                              labels: r.items.map((m) => m.label ?? `#${m.id}`),
                            }),
                          )
                          .catch((e) => setError(msg(e)))
                      }
                    >
                      Who is in it
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </SortTable>
        )}
      </div>

      {members && (
        <div className="card card-pad">
          <h3>
            {members.name}: {members.total} {members.total === 1 ? "match" : "matches"}
          </h3>
          <p className="small">
            {members.labels.slice(0, 100).join(", ")}
            {members.total > 100 ? ", and more" : ""}
          </p>
          <button type="button" className="btn" onClick={() => setMembers(null)}>
            Close
          </button>
        </div>
      )}

      {canWrite && (
        <div className="card card-pad">
          <h3>New list</h3>
          <div className="field-row">
            <input
              className="input"
              placeholder="Name"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <select
              className="input"
              value={entity}
              onChange={(e) => {
                setEntity(e.target.value as "company" | "contact");
                setFilter([]);
              }}
            >
              <option value="company">Companies</option>
              <option value="contact">Contacts</option>
            </select>
          </div>
          {filter.map((f, i) => {
            const def = defs.find((d) => d.key === f.field) ?? defs[0];
            return (
              // biome-ignore lint/suspicious/noArrayIndexKey: rows are edited in place and have no id
              <div className="field-row" key={i}>
                <select
                  className="input"
                  value={f.field}
                  onChange={(e) => {
                    const d = defs.find((x) => x.key === e.target.value);
                    setFilter(
                      filter.map((x, j) =>
                        j === i ? { field: e.target.value, op: d?.ops[0] ?? "eq" } : x,
                      ),
                    );
                  }}
                >
                  {defs.map((d) => (
                    <option key={d.key} value={d.key}>
                      {d.label}
                    </option>
                  ))}
                </select>
                <select
                  className="input"
                  value={f.op}
                  onChange={(e) =>
                    setFilter(filter.map((x, j) => (j === i ? { ...x, op: e.target.value } : x)))
                  }
                >
                  {(def?.ops ?? []).map((op) => (
                    <option key={op} value={op}>
                      {op}
                    </option>
                  ))}
                </select>
                {f.op !== "exists" && (
                  <input
                    className="input"
                    placeholder="value"
                    onChange={(e) =>
                      setFilter(
                        filter.map((x, j) =>
                          j === i ? { ...x, value: coerce(e.target.value) } : x,
                        ),
                      )
                    }
                  />
                )}
                <button
                  type="button"
                  className="btn"
                  onClick={() => setFilter(filter.filter((_, j) => j !== i))}
                >
                  Remove
                </button>
              </div>
            );
          })}
          <div className="field-row">
            <button
              type="button"
              className="btn"
              onClick={() =>
                setFilter([...filter, { field: defs[0]?.key ?? "", op: defs[0]?.ops[0] ?? "eq" }])
              }
            >
              Add a filter
            </button>
            <button
              type="button"
              className="btn primary"
              disabled={busy || !name.trim()}
              onClick={save}
            >
              Save segment
            </button>
          </div>
        </div>
      )}
    </>
  );
}
