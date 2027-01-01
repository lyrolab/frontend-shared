/** How the addresses of an API start, in MSW's words: with `*` and the prefix, or with its origin. */
export const addressStart = (prefix: string): string => {
  const start = prefix.replace(/\/+$/, "")
  return start.includes("://") ? start : `*${start}`
}

/**
 * The path a request has in the API's description. Handlers answer it whatever comes before the
 * prefix, so there it counts when it is described. Right after the origin, it always does.
 */
export const describedPath = (
  prefix: string,
  { origin, pathname }: URL,
  isDescribed: (path: string) => boolean,
): string | undefined => {
  const start = addressStart(prefix)
  const address = start.startsWith("*") ? pathname : origin + pathname
  const before = `${start.replace("*", "")}/`
  const paths = Array.from(address, (_, at) => at)
    .filter((at) => address.startsWith(before, at))
    // A handler also answers an address that ends with a slash.
    .map((at) => address.slice(at + before.length - 1).replace(/(.)\/$/, "$1"))
  return (
    paths.find(isDescribed) ??
    (address.startsWith(before) ? paths[0] : undefined)
  )
}
