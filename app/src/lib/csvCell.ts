/**
 * One CSV cell for a file a spreadsheet opens. No server imports, so client code (the sign-in sheet)
 * can use it as well as the usage report.
 */
export function csvCell(value: string | number | null): string {
  if (value == null) return ''
  if (typeof value === 'number') return String(value)
  // Quote CSV metacharacters and keep a spreadsheet from evaluating a stored string as a formula.
  const safe = /^(\s*[=+@-]|[\t\r])/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(safe) ? `"${safe.replaceAll('"', '""')}"` : safe
}
