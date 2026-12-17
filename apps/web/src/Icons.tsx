import type { ReactNode } from "react";
import { glyphFor, useLook } from "./look";

/** Monoline navigation icons: 24px grid, 1.6 stroke, round caps, drawn in the current text colour. */
const PATHS: Record<string, ReactNode> = {
  companies: (
    <>
      <path d="M4 20V5.5A1.5 1.5 0 0 1 5.5 4h7A1.5 1.5 0 0 1 14 5.5V20" />
      <path d="M14 10h4.5A1.5 1.5 0 0 1 20 11.5V20" />
      <path d="M2.5 20h19" />
      <path d="M8 8h2M8 12h2M8 16h2M16.5 14h.01M16.5 17h.01" />
    </>
  ),
  sequences: (
    <>
      <path d="M4 6h10M4 12h14M4 18h8" />
      <path d="M17 5l3 1-1 3M17 17l3 1-1 3" />
    </>
  ),
  forms: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 8h8M8 12h8M8 16h4" />
    </>
  ),
  autopay: (
    <>
      <rect x="2" y="5" width="20" height="14" rx="2" />
      <path d="M2 10h20" />
      <path d="M6 15h4" />
    </>
  ),
  campaigns: (
    <>
      <path d="M3 8l9 6 9-6" />
      <rect x="3" y="5" width="18" height="14" rx="2" />
    </>
  ),
  segments: (
    <>
      <circle cx="9" cy="9" r="3.5" />
      <path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5" />
      <path d="M16 6.5a3 3 0 0 1 0 5.8M18 14c2 .7 3 2.3 3 5" />
    </>
  ),
  opportunities: (
    <>
      <path d="M3 17l6-6 4 4 7-8" />
      <path d="M15 7h5v5" />
    </>
  ),
  tickets: (
    <>
      <path d="M3.5 9V6.5A1.5 1.5 0 0 1 5 5h14a1.5 1.5 0 0 1 1.5 1.5V9a2.5 2.5 0 0 0 0 5v2.5A1.5 1.5 0 0 1 19 18H5a1.5 1.5 0 0 1-1.5-1.5V14a2.5 2.5 0 0 0 0-5z" />
      <path d="M9.5 9.5h5M9.5 13.5h3" />
    </>
  ),
  time: (
    <>
      <circle cx="12" cy="12" r="8.5" />
      <path d="M12 7.5V12l3 2" />
    </>
  ),
  myday: (
    <>
      <circle cx="12" cy="12" r="3.6" />
      <path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6L7 7M17 17l1.4 1.4M18.4 5.6L17 7M7 17l-1.4 1.4" />
    </>
  ),
  dispatch: (
    <>
      <rect x="3.5" y="5" width="17" height="15" rx="2" />
      <path d="M3.5 10h17M8 3v4M16 3v4" />
      <path d="M8 14h3M13 14h3M8 17h3" />
    </>
  ),
  projects: (
    <>
      <path d="M3.5 7.5A1.5 1.5 0 0 1 5 6h4l2 2.5h8A1.5 1.5 0 0 1 20.5 10v8A1.5 1.5 0 0 1 19 19.5H5A1.5 1.5 0 0 1 3.5 18z" />
    </>
  ),
  catalog: (
    <>
      <path d="M3.5 8L12 3.5 20.5 8v8L12 20.5 3.5 16z" />
      <path d="M3.5 8L12 12.5 20.5 8M12 12.5v8" />
    </>
  ),
  purchasing: (
    <>
      <path d="M3 4h2.4l2 10.5h10.2L20 7.5H6.2" />
      <circle cx="9.5" cy="18.8" r="1.2" />
      <circle cx="16.5" cy="18.8" r="1.2" />
    </>
  ),
  agreements: (
    <>
      <path d="M6 3.5h8l4 4V19a1.5 1.5 0 0 1-1.5 1.5h-10.5A1.5 1.5 0 0 1 4.5 19V5A1.5 1.5 0 0 1 6 3.5z" />
      <path d="M14 3.5V8h4.5M8 12.5h8M8 16h5" />
    </>
  ),
  billing: (
    <>
      <path d="M5 3.5h14v17l-2.3-1.6-2.35 1.6-2.35-1.6-2.35 1.6L7.3 18.9 5 20.5z" />
      <path d="M9 8.5h6M9 12h6" />
    </>
  ),
  quickbooks: (
    <>
      <path d="M4 7.5c0-1.4 3.6-2.5 8-2.5s8 1.1 8 2.5-3.6 2.5-8 2.5-8-1.1-8-2.5z" />
      <path d="M4 7.5v9c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5v-9M4 12c0 1.4 3.6 2.5 8 2.5s8-1.1 8-2.5" />
    </>
  ),
  automation: (
    <>
      <path d="M13 3L5 13.5h6L10 21l8-10.5h-6z" />
    </>
  ),
  reports: (
    <>
      <path d="M4 20V4M4 20h16" />
      <path d="M8 16v-4M12.5 16V8M17 16v-6" />
    </>
  ),
  mail: (
    <>
      <rect x="3" y="5.5" width="18" height="13" rx="2" />
      <path d="M3.5 7.5l8.5 6 8.5-6" />
    </>
  ),
  admin: (
    <>
      <path d="M12 3l7.5 3v5.5c0 4.4-3 7.7-7.5 9.5-4.5-1.8-7.5-5.1-7.5-9.5V6z" />
      <path d="M9 12l2.2 2.2L15.5 10" />
    </>
  ),
  look: (
    <>
      <path d="M12 3.5a8.5 8.5 0 1 0 0 17c1.4 0 2-.9 2-1.8 0-1.2-1-1.6-1-2.7 0-1 .8-1.7 1.9-1.7H17a3.5 3.5 0 0 0 3.5-3.5C20.5 6.7 16.8 3.5 12 3.5z" />
      <path d="M7.5 11h.01M10 7.5h.01M14.5 7.5h.01" />
    </>
  ),
  moon: <path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" />,
  sun: (
    <>
      <circle cx="12" cy="12" r="4" />
      <path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M18.7 5.3l-1.4 1.4M6.7 17.3l-1.4 1.4" />
    </>
  ),
  home: (
    <>
      <path d="M4 11l8-7 8 7" />
      <path d="M6 9.5V20h12V9.5M10 20v-5h4v5" />
    </>
  ),
  collapse: <path d="M15 5l-7 7 7 7" />,
  expand: <path d="M9 5l7 7-7 7" />,
  signout: (
    <>
      <path d="M14 4h4.5A1.5 1.5 0 0 1 20 5.5v13a1.5 1.5 0 0 1-1.5 1.5H14" />
      <path d="M10 8l-4 4 4 4M6 12h10" />
    </>
  ),
};

export function Icon(props: { name: string; size?: number }) {
  const look = useLook();
  const glyph = look === "standard" ? undefined : glyphFor(look, props.name);
  if (glyph) {
    const px = props.size ?? 20;
    return (
      <span
        className="icon icon-glyph"
        style={{ width: px, height: px, fontSize: Math.round(px * 0.85) }}
        aria-hidden="true"
      >
        {glyph}
      </span>
    );
  }
  const size = props.size ?? 20;
  return (
    <svg
      className="icon"
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.6"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      {PATHS[props.name] ?? null}
    </svg>
  );
}
