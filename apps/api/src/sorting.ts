/**
 * Sorting for list endpoints. The web table sends ?sort=<column key>&dir=asc|desc; each list maps the keys it
 * allows to SQL, so only known columns can ever reach the query. Nulls always go last, and the tie-breaker keeps
 * paging stable when many rows share a value.
 */
export function orderBy(
  map: Record<string, string>,
  sort: string | undefined,
  dir: "asc" | "desc" | undefined,
  fallback: string,
  tie: string,
): string {
  const expr = sort === undefined ? undefined : map[sort];
  if (!expr) return `ORDER BY ${fallback}`;
  return `ORDER BY ${expr} ${dir === "desc" ? "DESC" : "ASC"} NULLS LAST, ${tie}`;
}
