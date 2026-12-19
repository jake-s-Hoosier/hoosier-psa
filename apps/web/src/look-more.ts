import type { Look } from "./look";

/** Icon names a look can replace, in the order the symbol lists below are written. */
const KEYS = [
  "home",
  "companies",
  "segments",
  "sequences",
  "campaigns",
  "forms",
  "opportunities",
  "tickets",
  "time",
  "myday",
  "dispatch",
  "projects",
  "catalog",
  "purchasing",
  "agreements",
  "billing",
  "autopay",
  "reports",
  "quickbooks",
  "automation",
  "mail",
  "admin",
  "sun",
  "moon",
  "collapse",
  "expand",
  "signout",
  "look",
] as const;

function glyphs(symbols: string): Record<string, string> {
  const list = symbols.split(" ");
  const out: Record<string, string> = {};
  KEYS.forEach((k, i) => {
    if (list[i]) out[k] = list[i];
  });
  return out;
}

export const MORE_LOOKS: Look[] = [
  {
    id: "mario",
    name: "Super Mario",
    blurb: "Sky blue, brick menu, bold type, a grass strip, and mushrooms, stars and coins.",
    swatch: ["#5c94fc", "#e52521", "#fcd800"],
    glyphs: glyphs("🏠 🧱 ❓ 🍄 💌 📜 ⭐ 🎫 ⏱ ☀ 🚩 🏰 🎁 🛒 📃 🪙 🔁 📈 📒 ⚙ ✉ 🔑 ☀ 🌙 ◀ ▶ 🚪 🎮"),
  },
  {
    id: "raiders",
    name: "Las Vegas Raiders",
    blurb:
      "Silver and black, slanted condensed capitals and a silver stripe. Colours only, no team marks.",
    swatch: ["#000000", "#a5acaf", "#ffffff"],
    glyphs: glyphs("☠ 🏟 🏈 ⛓ 📣 📋 🏆 🎟 ⏱ ☀ 🚌 📐 🛡 🛒 📜 💰 🔁 📊 📚 ⚙ ✉ 🗝 ☀ 🌙 ◀ ▶ 🚪 ⚔"),
  },
  {
    id: "f1",
    name: "F1 Racing",
    blurb: "Carbon black and race red with a chequered strip, slanted capitals, flags and lights.",
    swatch: ["#15151e", "#e10600", "#ffffff"],
    glyphs: glyphs("🏁 🏎 📡 🔁 📻 📋 🏆 🎫 ⏱ ☀ 🚦 🛠 🔧 📦 📜 💳 🔄 📈 📒 ⚙ ✉ 🔐 ☀ 🌙 ◀ ▶ 🚪 🚥"),
  },
  {
    id: "dos",
    name: "Classic DOS",
    blurb: "EGA blue, grey text, cyan double borders, a grey menu bar and a C:\\> prompt.",
    swatch: ["#0000aa", "#d0d0d0", "#55ffff"],
    glyphs: glyphs("⌂ ▒ ≡ ► ✉ ▤ ▲ ◘ ◷ ☼ ■ ▙ ♦ ♠ ▧ $ ¤ ▐ ≈ ↯ ✉ ♜ ☼ ☾ ◄ ► ✖ ░"),
  },
  {
    id: "macii",
    name: "Mac II",
    blurb: "Black and white, hard borders and shadows, a dithered desktop and a light grey menu.",
    swatch: ["#ffffff", "#000000", "#dddddd"],
    glyphs: glyphs("🖥 📁 🗂 ➡ ✉ 📝 📈 🏷 ⏰ ☀ 🗓 💼 📦 🛍 📄 🧾 💳 📊 📘 ⚙ 📬 🔒 ☀ 🌙 ◀ ▶ 🚪 🖱"),
  },
  {
    id: "synthwave",
    name: "Synthwave",
    blurb: "Night purple with hot pink and cyan neon, glowing headings, palms and sunsets.",
    swatch: ["#1a0b2e", "#ff2e97", "#00e5ff"],
    glyphs: glyphs("🌴 🌆 🎛 ⚡ 📼 📟 🚀 🎟 ⌚ 🌅 🛸 🕹 💿 🛒 📜 💎 ♾ 📈 🎞 🤖 📡 👾 🌞 🌙 ◀ ▶ 🚪 🌈"),
  },
  {
    id: "wildwest",
    name: "Wild West",
    blurb: "Parchment and saddle brown, rust red, slab capitals, boots, cacti and trains.",
    swatch: ["#ead9b0", "#a83a1a", "#3a2410"],
    glyphs: glyphs("🏠 🏘 🤠 🐎 📯 📜 💰 🎫 ⏳ 🌄 🚂 ⛏ 🛢 🛒 📃 🪙 ♻ 📊 📕 ⚙ ✉ 🔑 ☀ 🌙 ◀ ▶ 🚪 🌵"),
  },
  {
    id: "whiskey",
    name: "Whiskey snob",
    blurb:
      "Charred oak, amber and brass. A serif face in small capitals, like a bottle label, and a copper stripe.",
    swatch: ["#1b120c", "#f1e2c6", "#d98324"],
    glyphs: glyphs("🥃 🏭 🌾 🛢 🍯 📜 🏆 🎫 ⏳ 🕰 🚚 🪵 🍇 📦 📃 💰 🔄 📊 📒 ⚙ ✉ 🗝 ☀ 🌙 ◀ ▶ 🚪 🍂"),
  },
  {
    id: "pokemon",
    name: "Pokémon",
    blurb:
      "Bright red, white, yellow and blue with chunky outlines and rounded cards. Colours only, no logos or characters.",
    swatch: ["#f4f6ff", "#cc0000", "#ffcb05"],
    glyphs: glyphs("⚡ 🏟 📋 🗺 📣 📝 ⭐ 🎒 ⏱ 🧭 🚲 🏕 🔴 🛒 📖 🪙 🔁 📈 📒 🔥 ✉ 🔑 ☀ 🌙 ◀ ▶ 🚪 🌟"),
  },
  {
    id: "lego",
    name: "LEGO",
    blurb:
      "Red, yellow, blue and white bricks, a row of studs along the top and a chunky brick shadow. Colours only, no logos.",
    swatch: ["#f4f1e8", "#d01012", "#ffd500"],
    glyphs: glyphs("🧱 🏠 🧩 🔗 📣 📋 🏆 🎫 ⏱ 🚩 🚚 🏗 🧸 📦 📃 💰 🔄 📊 📒 ⚙ ✉ 🔑 ☀ 🌙 ◀ ▶ 🚪 🧩"),
  },
  {
    id: "spidey",
    name: "Spider-Man",
    blurb:
      "Red and blue with black web lines, bold slanted capitals and a city-night feel. Colours only, no characters or logos.",
    swatch: ["#10162f", "#e23636", "#2b59c3"],
    glyphs: glyphs("🏙 🕸 🕷 🧵 📣 📝 🎯 🎫 ⏱ 🌃 🚕 🏢 📷 📦 📰 💵 🔄 📈 📒 ⚙ ✉ 🗝 ☀ 🌙 ◀ ▶ 🚪 🕸"),
  },
  {
    id: "sharks",
    name: "San Jose Sharks",
    blurb:
      "Deep teal, black, orange and white with a wave stripe and hockey symbols. Colours only, no team marks.",
    swatch: ["#00444a", "#ffffff", "#ea7200"],
    glyphs: glyphs("🦈 🏟 🥅 🏒 📣 📋 🏆 🎫 ⏱ 🚩 🚌 🧊 🎽 🛒 📜 💰 🔄 📊 📒 ⚙ ✉ 🔑 ☀ 🌙 ◀ ▶ 🚪 🌊"),
  },
  {
    id: "purdue",
    name: "Purdue",
    blurb:
      "Old gold and black with a slab-serif face, gold rules and engineering symbols. Colours only, no university marks.",
    swatch: ["#000000", "#cfb991", "#ffffff"],
    glyphs: glyphs("🚂 🏭 ⚙ 🔧 📣 📐 🚀 🎫 ⏱ 🧭 🚜 🏗 🔩 📦 📜 💰 🔄 📊 📒 🤖 ✉ 🔑 ☀ 🌙 ◀ ▶ 🚪 ⚙"),
  },
];
