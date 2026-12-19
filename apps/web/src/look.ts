import { useSyncExternalStore } from "react";
import { MORE_LOOKS } from "./look-more";

/**
 * "Looks": optional fun skins, chosen by each person for themselves. A look changes the colours, fonts and shapes
 * (see the data-look blocks in styles.css) and swaps the menu icons for its own symbols. "Standard" is the normal app.
 * The choice is saved to the signed-in person's account (key ui.look, see LookPicker) and in this browser so the
 * page paints in the right look before anything loads.
 */
export type LookId =
  | "standard"
  | "c64"
  | "jazz"
  | "metal"
  | "hipster"
  | "mario"
  | "raiders"
  | "f1"
  | "dos"
  | "macii"
  | "synthwave"
  | "wildwest"
  | "whiskey"
  | "pokemon"
  | "lego"
  | "spidey"
  | "sharks"
  | "purdue";

export interface Look {
  id: LookId;
  name: string;
  blurb: string;
  /** Colours for the preview chip: background, text, accent. */
  swatch: [string, string, string];
  /** Icon name (see Icons.tsx) to the symbol that replaces it. Names not listed keep the standard drawn icon. */
  glyphs: Record<string, string>;
}

const common = (g: Record<string, string>) => g;

export const LOOKS: Look[] = [
  {
    id: "standard",
    name: "Standard",
    blurb: "The regular look, with light and dark mode.",
    swatch: ["#f6f7f9", "#14181f", "#871719"],
    glyphs: {},
  },
  {
    id: "c64",
    name: "Commodore 64",
    blurb: "Light blue on blue, square corners, typewriter font and a blinking cursor. READY.",
    swatch: ["#40318d", "#c8c0ff", "#887ecb"],
    glyphs: common({
      home: "⌂",
      companies: "▦",
      segments: "♣",
      sequences: "➤",
      campaigns: "✉",
      forms: "▤",
      opportunities: "▲",
      tickets: "♦",
      time: "◷",
      myday: "☼",
      dispatch: "▣",
      projects: "▙",
      catalog: "◆",
      purchasing: "♠",
      agreements: "▧",
      billing: "$",
      autopay: "¤",
      reports: "▐",
      quickbooks: "≡",
      automation: "↯",
      mail: "✉",
      admin: "♜",
      sun: "☼",
      moon: "☾",
      collapse: "◀",
      expand: "▶",
      signout: "✖",
      look: "▩",
    }),
  },
  {
    id: "jazz",
    name: "1920s jazz",
    blurb: "Black and gold art deco, a serif face with wide letters, and musical symbols.",
    swatch: ["#12100e", "#f3e7c9", "#d4af37"],
    glyphs: common({
      home: "♛",
      companies: "♜",
      segments: "♬",
      sequences: "♪",
      campaigns: "✦",
      forms: "❦",
      opportunities: "✧",
      tickets: "♠",
      time: "✶",
      myday: "☀",
      dispatch: "❖",
      projects: "♞",
      catalog: "♦",
      purchasing: "♣",
      agreements: "❧",
      billing: "♯",
      autopay: "♭",
      reports: "♫",
      quickbooks: "☙",
      automation: "ϟ",
      mail: "✉",
      admin: "♚",
      sun: "☀",
      moon: "☾",
      collapse: "‹",
      expand: "›",
      signout: "➜",
      look: "✺",
    }),
  },
  {
    id: "metal",
    name: "Heavy metal",
    blurb: "Black and blood red, blocky capitals, skulls, chains and lightning.",
    swatch: ["#0a0a0a", "#e8e8e8", "#c8102e"],
    glyphs: common({
      home: "☠",
      companies: "⚒",
      segments: "☬",
      sequences: "⛓",
      campaigns: "☣",
      forms: "✠",
      opportunities: "⚔",
      tickets: "✟",
      time: "⌛",
      myday: "☼",
      dispatch: "⚡",
      projects: "⚰",
      catalog: "⛏",
      purchasing: "⚙",
      agreements: "✝",
      billing: "☢",
      autopay: "♾",
      reports: "☄",
      quickbooks: "⚖",
      automation: "⚡",
      mail: "✉",
      admin: "⛨",
      sun: "☼",
      moon: "☾",
      collapse: "◀",
      expand: "▶",
      signout: "☠",
      look: "🤘",
    }),
  },
  {
    id: "hipster",
    name: "Hipster",
    blurb:
      "Cream paper, coffee brown and teal, soft corners, stitched borders, lowercase headings and little plants.",
    swatch: ["#f1e7d2", "#3b2f2a", "#2f6e68"],
    glyphs: common({
      home: "🏡",
      companies: "🏘",
      segments: "🧺",
      sequences: "🧶",
      campaigns: "💌",
      forms: "📓",
      opportunities: "🌱",
      tickets: "🎟",
      time: "🕰",
      myday: "☕",
      dispatch: "🚲",
      projects: "🪴",
      catalog: "📦",
      purchasing: "🛒",
      agreements: "📜",
      billing: "🧾",
      autopay: "🪙",
      reports: "📊",
      quickbooks: "📚",
      automation: "🧪",
      mail: "📮",
      admin: "🗝",
      sun: "🌞",
      moon: "🌙",
      collapse: "◂",
      expand: "▸",
      signout: "👋",
      look: "🎨",
    }),
  },
  ...MORE_LOOKS,
];

export const LOOK_VIEW_KEY = "ui.look";
const STORAGE_KEY = "hoosier.look";
const ids = new Set<string>(LOOKS.map((l) => l.id));
export const isLookId = (v: unknown): v is LookId => typeof v === "string" && ids.has(v);

function readStored(): LookId {
  try {
    const v = localStorage.getItem(STORAGE_KEY);
    if (isLookId(v)) return v;
  } catch {
    // storage unavailable
  }
  return "standard";
}

let current: LookId = readStored();
const listeners = new Set<() => void>();

export function applyLook(id: LookId): void {
  if (id === "standard") delete document.documentElement.dataset.look;
  else document.documentElement.dataset.look = id;
}

/** Changes the look on screen and in this browser. Saving to the account is the caller's job (LookPicker). */
export function setLook(id: LookId): void {
  current = id;
  applyLook(id);
  try {
    localStorage.setItem(STORAGE_KEY, id);
  } catch {
    // the choice lasts until reload
  }
  for (const l of listeners) l();
}

export const currentLook = (): LookId => current;

export function useLook(): LookId {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    () => current,
  );
}

export const glyphFor = (look: LookId, icon: string): string | undefined =>
  LOOKS.find((l) => l.id === look)?.glyphs[icon];
