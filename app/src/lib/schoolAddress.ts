/**
 * The school address for teachers (issue 979): the address printed on sign-in sheets and reset links,
 * which teachers open on the school Wi-Fi. No dependencies, so the browser and the server share it.
 */
import { PRODUCT_NAME } from './productName'

export const SCHOOL_ADDRESS_HINT = `Enter the address teachers type to open ${PRODUCT_NAME}, for example http://ares.local:3001`

/**
 * An origin only: http or https, a host, an optional port, and nothing after it but one `/`.
 * No user name or password (`@`), and no backslash, which browsers read as `/`.
 */
/** Longest stored address; a real one is far shorter. */
export const MAX_SCHOOL_ADDRESS_LENGTH = 200

const ORIGIN = /^https?:\/\/[^/?#@\\\s]+\/?$/i

/**
 * The stored form of an address (lower-case scheme and host, no trailing `/`), `''` for an empty
 * value, or null when it is not an address teachers could type.
 */
export function normalizeSchoolAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const text = value.trim()
  if (!text) return ''
  if (!ORIGIN.test(text)) return null
  let origin: string
  try {
    const url = new URL(text)
    if (!url.hostname) return null
    origin = url.origin
  } catch {
    return null
  }
  // Measured after normalising, since a non-English host name grows when written in ASCII: the
  // stored value must pass this same check again (the field validation does exactly that).
  return origin.length <= MAX_SCHOOL_ADDRESS_LENGTH ? origin : null
}
