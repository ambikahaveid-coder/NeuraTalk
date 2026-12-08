/**
 * A Postgres int[] literal for "= ANY(${pgIntArray(ids)}::int[])". Drizzle's sql``
 * turns a JS array into a comma list of parameters, which ANY() can't take, so
 * the list goes as one '{1,2,3}' text parameter. Only whole numbers get in.
 */
export function pgIntArray(ids: readonly number[]): string {
  return `{${ids.filter((n) => Number.isSafeInteger(n)).map((n) => Math.trunc(n)).join(",")}}`;
}
