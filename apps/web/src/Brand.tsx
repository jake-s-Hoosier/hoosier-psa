/**
 * The four logo concepts from Bryan's PDF, drawn for the dark sidebar. The name is not settled, so each page shows a
 * different one while we compare them (BRAND_PREVIEW). Set it to false and pick one in BRAND_FINAL to stop rotating.
 */
export type BrandId = "crossroads" | "cornerstone" | "hardwood" | "deadbolt";

export const BRAND_PREVIEW = true;
export const BRAND_FINAL: BrandId = "crossroads";
const ROTATION: BrandId[] = ["crossroads", "cornerstone", "hardwood", "deadbolt"];

export function brandForPage(index: number): BrandId {
  return BRAND_PREVIEW ? (ROTATION[index % ROTATION.length] as BrandId) : BRAND_FINAL;
}

const NAMES: Record<BrandId, string> = {
  crossroads: "CROSSROADS",
  cornerstone: "CORNERSTONE",
  hardwood: "HARDWOOD",
  deadbolt: "DEADBOLT",
};

const RED = "#871719";
const BRIGHT_RED = "#b3282b"; // the red lifted a little so it holds on black

function Diamond() {
  return (
    <svg viewBox="0 0 40 40" width="34" height="34" aria-hidden="true">
      <path d="M20 1.2L38.8 20 20 38.8 1.2 20z" fill="#0b0b0b" stroke="#fff" strokeWidth="1.6" />
      <path d="M1.2 20L10.6 10.6Q16 15.5 20 20Q16 24.5 10.6 29.4z" fill={BRIGHT_RED} />
      <path d="M38.8 20L29.4 10.6Q24 15.5 20 20Q24 24.5 29.4 29.4z" fill={BRIGHT_RED} />
      <path
        d="M10.6 10.6Q16 15.5 20 20Q24 15.5 29.4 10.6M10.6 29.4Q16 24.5 20 20Q24 24.5 29.4 29.4"
        stroke="#fff"
        strokeWidth="1.3"
        fill="none"
      />
      <circle cx="20" cy="20" r="3.4" fill={BRIGHT_RED} stroke="#fff" strokeWidth="1.3" />
      <circle cx="20" cy="20" r="0.9" fill="#fff" />
    </svg>
  );
}

function Shield() {
  return (
    <svg viewBox="0 0 40 40" width="32" height="32" aria-hidden="true">
      <path
        d="M20 2l15 4.5v12.2c0 8.2-5.9 15.2-15 19.3C10.9 33.900 5 26.900 5 18.700V6.500z"
        fill={RED}
        stroke="#fff"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M7 12h26M6.500 18h27M8 24h24M11 30h18"
        stroke="#fff"
        strokeOpacity="0.35"
        strokeWidth="1"
      />
      <circle cx="20" cy="19" r="6" fill="none" stroke="#fff" strokeWidth="1.6" />
      <path d="M20 8v22" stroke="#fff" strokeWidth="1.6" />
    </svg>
  );
}

function Lock() {
  return (
    <svg viewBox="0 0 44 40" width="38" height="34" aria-hidden="true">
      <circle cx="18" cy="20" r="15" fill="#fff" />
      <path
        d="M18 11.500a3.700 3.700 0 0 0-2.300 6.600L14.500 27h7l-1.200-8.900A3.700 3.700 0 0 0 18 11.500z"
        fill="#0b0b0b"
      />
      <rect x="30" y="16.500" width="12" height="7" rx="1.500" fill={BRIGHT_RED} />
    </svg>
  );
}

const MARKS: Record<BrandId, () => React.JSX.Element> = {
  crossroads: Diamond,
  cornerstone: Diamond,
  hardwood: Shield,
  deadbolt: Lock,
};

export function Brand(props: { id: BrandId; collapsed: boolean }) {
  const Mark = MARKS[props.id];
  return (
    <div
      className="brand"
      role="img"
      aria-label={`Hoosier PSA, ${NAMES[props.id].toLowerCase()} logo concept`}
    >
      <Mark />
      {!props.collapsed && (
        <div className={`brand-text brand-${props.id}`}>
          <span className="brand-name">{NAMES[props.id]}</span>
          <span className="brand-tag">A HOOSIER SECURITY CRM</span>
        </div>
      )}
    </div>
  );
}
