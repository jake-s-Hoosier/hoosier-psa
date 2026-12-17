import { useEffect } from "react";
import { listMyViews, saveMyView } from "./api";
import { LOOKS, LOOK_VIEW_KEY, type LookId, isLookId, setLook, useLook } from "./look";

/** Loads the signed-in person's saved look once, after sign-in. The account wins over this browser's copy. */
export function useSavedLook(): void {
  useEffect(() => {
    const controller = new AbortController();
    listMyViews(controller.signal)
      .then((r) => {
        const v = r.items.find((i) => i.key === LOOK_VIEW_KEY)?.columns?.[0];
        if (isLookId(v)) setLook(v);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);
}

/** Saves to the account. The read-only copy refuses writes; the browser copy still keeps the choice. */
function save(id: LookId): void {
  saveMyView(LOOK_VIEW_KEY, { columns: [id], sort: null, dir: null }).catch(() => {});
}

export function LookPicker({ onClose }: { onClose: () => void }) {
  const active = useLook();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <dialog
      open
      className="dialog look-picker"
      aria-label="Choose a look"
      style={{ width: "min(720px, 94vw)" }}
    >
      <div className="field-row" style={{ justifyContent: "space-between" }}>
        <strong>Choose your look</strong>
        <button type="button" className="btn small" onClick={onClose}>
          Done
        </button>
      </div>
      <p className="muted small">
        Just for you: other people keep their own. It changes colours, fonts and the menu icons,
        never how anything works.
      </p>
      <div className="look-grid">
        {LOOKS.map((l) => {
          const sample = Object.values(l.glyphs).slice(0, 8);
          return (
            <button
              key={l.id}
              type="button"
              className="look-card"
              aria-pressed={active === l.id}
              onClick={() => {
                setLook(l.id);
                save(l.id);
              }}
            >
              <span className="look-swatch" aria-hidden="true">
                {l.swatch.map((c) => (
                  <span key={c} style={{ background: c }} />
                ))}
              </span>
              <strong>{l.name}</strong>
              <span className="muted small">{l.blurb}</span>
              {sample.length > 0 && (
                <span className="look-sample" aria-hidden="true">
                  {sample.join(" ")}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </dialog>
  );
}
