import { createHash } from 'node:crypto'

// Frozen ares-deck-v1: recursively sort JSON object keys by UTF-16 code units.
// Preserve array order and JSON values. Encode the resulting text as UTF-8.
// Any change to these rules needs a new format and its own fixed test vectors.
function serialise(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(serialise).join(',')}]`
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>
    return `{${Object.keys(object)
      .sort()
      .map((key) => `${JSON.stringify(key)}:${serialise(object[key])}`)
      .join(',')}}`
  }
  return JSON.stringify(value)
}

/** Hash the original parsed ARES JSON. A missing teacher-aids file contributes explicit null. */
export function deckReleaseFingerprint(
  spec: Record<string, unknown>,
  aids?: Record<string, unknown>,
): string {
  const digest = createHash('sha256')
    .update(serialise({ spec, aids: aids ?? null }), 'utf8')
    .digest('hex')
  return `ares-deck-v1:sha256:${digest}`
}
