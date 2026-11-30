export type Tone = "ok" | "warn" | "bad" | "info" | "neutral";

/**
 * Colour for a status word, so lists can be scanned at a glance: green = good or live, amber = waiting on someone,
 * red = lost or failed, blue = new or in motion, grey = finished or unknown. Statuses are free text in ConnectWise
 * data, so this goes by the words in them; a closed ticket is always grey unless it ended badly.
 */
export function toneFor(label: string, closed?: boolean): Tone {
  const s = label.toLowerCase();
  if (
    /cancel|lost|void|reject|expired|overdue|declin|disqualif|not won|not a lead|spam|presumed dead|failed|do not/.test(
      s,
    )
  )
    return "bad";
  if (closed) return "neutral";
  if (
    /wait|pending|hold|submitted|quote|review|schedul|assign|proposal|parked|tentative|draft|renew|approval/.test(
      s,
    )
  )
    return "warn";
  if (/active|won|paid|approved|billed|posted|received|exported|complete|resolved|done/.test(s))
    return "ok";
  if (/new|open|progress|contact|lead|engineer|design|site visit|demo/.test(s)) return "info";
  return "neutral";
}

export function Pill(props: { label: string; closed?: boolean | undefined; tone?: Tone }) {
  const tone = props.tone ?? toneFor(props.label, props.closed);
  return <span className={`badge tone-${tone}`}>{props.label}</span>;
}
