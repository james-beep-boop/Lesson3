/**
 * Recipient-address validation for email-a-doc (SPEC §10). Deliberately small: one address,
 * syntactically plausible, bounded — deliverability is proven by the send itself, not the regex.
 * Kept DB-free so it runs under `test:unit`.
 */

/** RFC 5321 caps the whole address at 254 octets. */
const MAX_EMAIL_LENGTH = 254

/** Mirrors Payload's own `email` field regex (payload/dist/fields/validations.js) so this
 *  hand-rolled validator answers "what counts as a plausible email" the same way the rest of the
 *  app already does, rather than a looser pattern that would accept e.g. consecutive dots or a
 *  leading/trailing hyphen in a domain label. Not imported directly — Payload's is bound to a
 *  field-validation call signature (collection/config), not a plain string predicate. */
const EMAIL_PATTERN =
  /^(?!.*\.\.)[\w!#$%&'*+/=?^`{|}~-](?:[\w!#$%&'*+/=?^`{|}~.-]*[\w!#$%&'*+/=?^`{|}~-])?@[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,}$/i

/**
 * Parse a candidate recipient address from an untrusted body value. Returns the trimmed address,
 * or null when it isn't a single plausible email. The `\S`-only classes also reject CR/LF and
 * spaces, so a validated address can never smuggle extra SMTP headers or a second recipient.
 */
export function parseRecipientEmail(raw: unknown): string | null {
  if (typeof raw !== 'string') return null
  const to = raw.trim()
  if (to.length === 0 || to.length > MAX_EMAIL_LENGTH) return null
  if (!EMAIL_PATTERN.test(to)) return null
  return to
}

/** What to tell someone whose address `parseRecipientEmail` refuses, such as `name@school`. */
export const EMAIL_ADDRESS_HINT = 'Write a full email address, such as name@school.org.'

/**
 * Sanitize free text bound for an email HEADER (e.g. the Subject line built from a stored version
 * `title`): strip line-break-capable characters — ASCII C0/DEL (CR/LF above all) AND the Unicode
 * separators some parsers treat as newlines (NEL U+0085, LS U+2028, PS U+2029) — collapsing runs to
 * a single space. nodemailer MIME-encodes non-ASCII subjects (encoded-word), which already
 * neutralizes these, but content that can reach a header should never be able to carry
 * header-shaped bytes in the first place (audit 2026-07-04; belt over nodemailer's suspenders, so
 * broaden freely). Non-string → ''. Callers supply their own fallback for an empty result.
 */
export function sanitizeEmailHeaderText(raw: unknown): string {
  if (typeof raw !== 'string') return ''
  return raw
    .replace(/[\u0000-\u001f\u007f\u0085\u2028\u2029]+/g, ' ')
    .replace(/ {2,}/g, ' ')
    .trim()
}

/**
 * A presentation file this size or larger is emailed as a sign-in link, not attached (issue 654):
 * many mail servers refuse large messages, and slides with pictures grow quickly. The one constant
 * for the email job (`jobs/emailVersionArtifact.ts`) and the compose form's wording.
 */
export const EMAIL_ATTACHMENT_LIMIT_BYTES = 10 * 1024 * 1024

/** The limit in words for the compose form. */
export const EMAIL_ATTACHMENT_LIMIT_TEXT = `${EMAIL_ATTACHMENT_LIMIT_BYTES / (1024 * 1024)} MB`
