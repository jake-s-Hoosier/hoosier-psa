import {
  Children,
  type ComponentProps,
  type ReactElement,
  type ReactNode,
  cloneElement,
  isValidElement,
  useLayoutEffect,
  useRef,
  useState,
} from "react";

/** The words a node would show, so a header can be told from an empty one (an actions column). */
function textOf(node: ReactNode): string {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (isValidElement(node)) return textOf((node.props as { children?: ReactNode }).children);
  return "";
}

type Key = { kind: "empty" } | { kind: "num"; n: number } | { kind: "text"; s: string };

/** Reads a cell as the value a person would sort by: money, hours and counts as numbers, dates as dates. */
function keyOf(raw: string): Key {
  const s = raw.trim();
  if (s === "" || s === "—" || s === "-" || s === "–") return { kind: "empty" };
  const num = s
    .replace(/[$,\s]/g, "")
    .replace(/^\((.*)\)$/, "-$1")
    .replace(/(h|hrs|%)$/i, "");
  if (/^-?\d+(\.\d+)?$/.test(num)) return { kind: "num", n: Number(num) };
  if (/^\d{4}-\d{2}-\d{2}/.test(s) || /^[A-Z][a-z]{2} \d{1,2}(, \d{4})?/.test(s)) {
    const t = Date.parse(s.length <= 6 ? `${s}, 2000` : s);
    if (!Number.isNaN(t)) return { kind: "num", n: t };
  }
  return { kind: "text", s };
}

function compare(a: Key, b: Key, dir: 1 | -1): number {
  if (a.kind === "empty" || b.kind === "empty") {
    if (a.kind === b.kind) return 0;
    return a.kind === "empty" ? 1 : -1; // empty cells always last
  }
  if (a.kind === "num" && b.kind === "num") return (a.n - b.n) * dir;
  const as = a.kind === "num" ? String(a.n) : a.s;
  const bs = b.kind === "num" ? String(b.n) : b.s;
  return as.localeCompare(bs, undefined, { numeric: true, sensitivity: "base" }) * dir;
}

/**
 * A table whose column headers sort its rows when clicked. A drop-in for <table> on screens that already hold
 * all their rows (the paged lists sort on the server instead). Sorting goes by the text the cell shows, so it
 * needs no per-column code. Columns with no heading text (buttons) do not sort, and the foot stays put.
 */
export function SortTable(props: ComponentProps<"table">) {
  const { children, ...rest } = props;
  const [sort, setSort] = useState<{ col: number; dir: 1 | -1 } | null>(null);
  const [texts, setTexts] = useState<Map<string, string[]>>(new Map());
  const ref = useRef<HTMLTableElement>(null);

  const kids = Children.toArray(children);
  const isTag = (k: ReactNode, tag: string): k is ReactElement =>
    isValidElement(k) && k.type === tag;
  const thead = kids.find((k) => isTag(k, "thead"));
  const tbody = kids.find((k) => isTag(k, "tbody"));
  const rows = tbody ? Children.toArray((tbody.props as { children?: ReactNode }).children) : [];
  const sortable = !!thead && !!tbody && rows.length > 0 && rows.every((r) => isTag(r, "tr"));

  // After every render, remember what each row's cells say, by row key.
  useLayoutEffect(() => {
    if (!sortable || !ref.current) return;
    const next = new Map<string, string[]>();
    for (const tr of ref.current.querySelectorAll<HTMLTableRowElement>(
      ":scope > tbody > tr[data-sk]",
    )) {
      next.set(
        tr.dataset.sk ?? "",
        Array.from(tr.cells, (c) => c.dataset.sort ?? c.textContent ?? ""),
      );
    }
    const same =
      next.size === texts.size &&
      [...next].every(([k, v]) => texts.get(k)?.join("\u0000") === v.join("\u0000"));
    if (!same) setTexts(next);
  });

  if (!sortable || !thead || !tbody) return <table {...rest}>{children}</table>;

  // Headers: each one with words in it becomes a button.
  const headRows = Children.toArray((thead.props as { children?: ReactNode }).children);
  const headRow = headRows.find((r) => isTag(r, "tr")) as ReactElement | undefined;
  const ths = headRow ? Children.toArray((headRow.props as { children?: ReactNode }).children) : [];
  const newHead = headRow
    ? cloneElement(thead as ReactElement<{ children?: ReactNode }>, {
        children: cloneElement(headRow as ReactElement<{ children?: ReactNode }>, {
          children: ths.map((th, i) => {
            if (!isValidElement(th) || th.type !== "th" || textOf(th).trim() === "") return th;
            const active = sort?.col === i;
            const props = th.props as { children?: ReactNode };
            return cloneElement(
              th as ReactElement<Record<string, unknown>>,
              { "aria-sort": active ? (sort.dir === 1 ? "ascending" : "descending") : undefined },
              <button
                type="button"
                className="th-sort"
                onClick={() =>
                  setSort(
                    active && sort.dir === 1
                      ? { col: i, dir: -1 }
                      : active
                        ? null // a third click goes back to the original order
                        : { col: i, dir: 1 },
                  )
                }
              >
                {props.children}
                <span className="th-arrow" aria-hidden="true">
                  {active ? (sort.dir === 1 ? "▲" : "▼") : ""}
                </span>
              </button>,
            );
          }),
        }),
      })
    : thead;

  const marked = rows.map((r) =>
    cloneElement(r as ReactElement<Record<string, unknown>>, {
      "data-sk": String((r as ReactElement).key),
    }),
  );
  const ordered = sort
    ? marked
        .map((r, i) => ({ r, i }))
        .sort((a, b) => {
          const ka = keyOf(texts.get(String((a.r as ReactElement).key))?.[sort.col] ?? "");
          const kb = keyOf(texts.get(String((b.r as ReactElement).key))?.[sort.col] ?? "");
          return compare(ka, kb, sort.dir) || a.i - b.i;
        })
        .map((x) => x.r)
    : marked;

  return (
    <table ref={ref} {...rest}>
      {kids.map((k) =>
        k === thead
          ? newHead
          : k === tbody
            ? cloneElement(tbody as ReactElement<{ children?: ReactNode }>, { children: ordered })
            : k,
      )}
    </table>
  );
}
