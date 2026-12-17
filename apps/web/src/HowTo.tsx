import { type ReactNode, useState } from "react";

/** A short plain-language "how this works" box at the top of a screen. Remembers if you hide it. */
export function HowTo({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  const key = `howto-${id}`;
  const [open, setOpen] = useState(() => {
    try {
      return localStorage.getItem(key) !== "closed";
    } catch {
      return true;
    }
  });
  const toggle = () => {
    const next = !open;
    setOpen(next);
    try {
      localStorage.setItem(key, next ? "open" : "closed");
    } catch {
      /* the choice just isn't remembered */
    }
  };
  return (
    <div className="howto">
      <div className="howto-head">
        <strong>{title}</strong>
        <button type="button" className="btn small" onClick={toggle}>
          {open ? "Hide help" : "Show help"}
        </button>
      </div>
      {open && <div className="howto-body">{children}</div>}
    </div>
  );
}
