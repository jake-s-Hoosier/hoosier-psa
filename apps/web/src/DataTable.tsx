import { type ReactNode, useEffect, useRef, useState } from "react";
import { listMyViews, saveMyView } from "./api";

/** One column of a list. `sortKey` is what the API accepts in ?sort=; leave it out for a column that cannot be sorted. */
export interface Column<T> {
  key: string;
  label: string;
  render: (row: T) => ReactNode;
  sortKey?: string;
  /** Shown until the user picks their own columns. */
  defaultVisible?: boolean;
  /** Cannot be hidden (the column that links to the record). */
  required?: boolean;
  className?: string;
}

export interface SortState {
  sort?: string;
  dir?: "asc" | "desc";
}

interface SavedView {
  columns?: string[];
  sort?: string;
  dir?: "asc" | "desc";
}

const storageKey = (viewKey: string) => `hoosier.view.${viewKey}`;

function readSaved(viewKey: string): SavedView {
  try {
    const raw = localStorage.getItem(storageKey(viewKey));
    return raw ? (JSON.parse(raw) as SavedView) : {};
  } catch {
    return {};
  }
}

// The person's saved views come from their account, fetched once per page load and shared by every table.
let accountViews: Promise<Map<string, SavedView>> | null = null;
const loadAccountViews = () => {
  accountViews ??= listMyViews()
    .then(
      (r) =>
        new Map(
          r.items.map((v) => [
            v.key,
            {
              columns: v.columns ?? undefined,
              sort: v.sort ?? undefined,
              dir: v.dir ?? undefined,
            } satisfies SavedView,
          ]),
        ),
    )
    // Offline, signed out or read-only: this browser's copy still works.
    .catch(() => new Map<string, SavedView>());
  return accountViews;
};

/**
 * The user's own version of a table: which columns show and how it is sorted. Kept in this browser; the page
 * reads `sort`/`dir` to ask the server for the right order.
 */
export function useTableView<T>(viewKey: string, columns: Column<T>[], initial?: SortState) {
  const allKeys = columns.map((c) => c.key);
  const defaults = columns
    .filter((c) => c.defaultVisible !== false || c.required)
    .map((c) => c.key);
  const [saved, setSaved] = useState<SavedView>(() => readSaved(viewKey));

  useEffect(() => {
    let live = true;
    loadAccountViews().then((views) => {
      const mine = views.get(viewKey);
      if (live && mine) setSaved(mine);
    });
    return () => {
      live = false;
    };
  }, [viewKey]);

  const persist = (next: SavedView) => {
    setSaved(next);
    accountViews = accountViews?.then((m) => new Map(m).set(viewKey, next)) ?? null;
    saveMyView(viewKey, {
      columns: next.columns ?? null,
      sort: next.sort ?? null,
      dir: next.dir ?? null,
    }).catch(() => {});
    try {
      localStorage.setItem(storageKey(viewKey), JSON.stringify(next));
    } catch {
      // Private browsing or full storage: the view still works for this visit.
    }
  };

  // Ignore saved keys that no longer exist, and always keep required columns.
  const chosen = (saved.columns ?? defaults).filter((k) => allKeys.includes(k));
  const visible = columns.filter((c) => c.required || chosen.includes(c.key)).map((c) => c.key);

  const sort: SortState = saved.sort
    ? { sort: saved.sort, dir: saved.dir ?? "asc" }
    : (initial ?? {});

  return {
    visible,
    sort,
    setVisible: (keys: string[]) => persist({ ...saved, columns: keys }),
    toggleSort: (sortKey: string) => {
      const same = sort.sort === sortKey;
      persist({ ...saved, sort: sortKey, dir: same && sort.dir === "asc" ? "desc" : "asc" });
    },
    resetColumns: () => persist({ ...saved, columns: undefined }),
    clearSort: () => persist({ ...saved, sort: undefined, dir: undefined }),
    isCustomised: saved.columns !== undefined || saved.sort !== undefined,
  };
}

export type TableView = ReturnType<typeof useTableView>;

/** The "Columns" menu: tick the columns you want, or go back to the standard set. */
export function ColumnPicker<T>(props: { columns: Column<T>[]; view: TableView }) {
  const { columns, view } = props;
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => {
      if (!ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", close);
    return () => document.removeEventListener("mousedown", close);
  }, [open]);

  return (
    <div className="col-picker" ref={ref}>
      <button type="button" className="btn" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        Columns
      </button>
      {open && (
        <div className="col-menu" role="menu">
          {columns.map((c) => (
            <label key={c.key} className={c.required ? "muted" : undefined}>
              <input
                type="checkbox"
                checked={view.visible.includes(c.key)}
                disabled={c.required}
                onChange={(e) =>
                  view.setVisible(
                    columns
                      .map((x) => x.key)
                      .filter((k) => (k === c.key ? e.target.checked : view.visible.includes(k))),
                  )
                }
              />{" "}
              {c.label}
            </label>
          ))}
          {view.isCustomised && (
            <button
              type="button"
              className="link"
              onClick={() => {
                view.resetColumns();
                view.clearSort();
              }}
            >
              Reset to standard view
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export function DataTable<T>(props: {
  columns: Column<T>[];
  view: TableView;
  rows: T[];
  rowKey: (row: T) => string | number;
  rowClass?: (row: T) => string | undefined;
  /** Rows for the foot of the table (totals); the number of columns shown is passed in. */
  footer?: (shownCount: number) => ReactNode;
}) {
  const { columns, view, rows, rowKey, rowClass, footer } = props;
  const shown = columns.filter((c) => view.visible.includes(c.key));
  return (
    <table>
      <thead>
        <tr>
          {shown.map((c) => {
            const active = c.sortKey !== undefined && view.sort.sort === c.sortKey;
            return (
              <th
                key={c.key}
                className={c.className}
                aria-sort={
                  active ? (view.sort.dir === "desc" ? "descending" : "ascending") : undefined
                }
              >
                {c.sortKey ? (
                  <button
                    type="button"
                    className="th-sort"
                    onClick={() => view.toggleSort(c.sortKey as string)}
                  >
                    {c.label}
                    <span className="th-arrow" aria-hidden="true">
                      {active ? (view.sort.dir === "desc" ? "▼" : "▲") : ""}
                    </span>
                  </button>
                ) : (
                  c.label
                )}
              </th>
            );
          })}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={rowKey(row)} className={rowClass?.(row)}>
            {shown.map((c) => (
              <td key={c.key} className={c.className}>
                {c.render(row)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
      {footer && <tfoot>{footer(shown.length)}</tfoot>}
    </table>
  );
}
