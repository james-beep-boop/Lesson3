/**
 * The same data without broken characters: U+FFFD, and half of an emoji, which becomes U+FFFD when the
 * file is written. Pasted text and stored plans may contain them, and upstream's `normaliseOfficeZip`
 * refuses to make a file with one (issue 1284). The stored text is not changed.
 */
export function withoutBrokenCharacters<T>(data: T): T {
  return JSON.parse(JSON.stringify(data), (_key, value: unknown) =>
    typeof value === 'string' ? value.replace(/[\uFFFD\p{Surrogate}]/gu, '') : value,
  ) as T
}
