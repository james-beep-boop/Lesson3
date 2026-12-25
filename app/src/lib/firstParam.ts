/**
 * A query parameter's first value, as the browser's `URLSearchParams.get` reads it. Next.js gives an
 * array when the parameter repeats (`?q=a&q=b`), so a page must not call string methods on it as is.
 */
export const firstParam = (raw: string | string[] | undefined): string =>
  (Array.isArray(raw) ? raw[0] : raw) ?? ''
