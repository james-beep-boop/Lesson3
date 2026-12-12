export const ARES_SCHOOL_CODE_HINT = 'Enter an ARES school code like ARES-S0035.'

/** Return the stored form of a valid code, or null if the value is missing or invalid. */
export function normalizeAresSchoolCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const code = value.trim()
  return /^ARES-S\d{4,6}$/i.test(code) ? code.toUpperCase() : null
}
