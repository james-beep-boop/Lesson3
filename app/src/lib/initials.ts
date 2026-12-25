/**
 * Up-to-two-letter initials for an avatar, from a display name (or email as a fallback). Two words
 * → first + last initial; one word → its first two letters; empty → "?". Always uppercase.
 */
export function initials(nameOrEmail: string): string {
  const name = (nameOrEmail ?? '').trim()
  if (!name) return '?'
  // For an email with no name, initial off the local part only.
  const base = name.includes('@') ? name.split('@')[0] : name
  const parts = base.split(/[\s._-]+/).filter(Boolean)
  if (parts.length === 0) return '?'
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase()
  return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase()
}

/** "Kevin Otieno" → "Kevin O.", for a phone's table cell. A one-word name stays as it is. */
export function shortName(name: string): string {
  const parts = name.trim().split(/\s+/)
  return parts.length < 2 ? parts[0] : `${parts[0]} ${parts[parts.length - 1][0].toUpperCase()}.`
}
