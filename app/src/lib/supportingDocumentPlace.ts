/** When two ARES supporting documents cannot both be at one place in a plan (issue 1215, SPEC §9). */
import { parseSupportingFileName } from '../ingest/supportingFileNames'

type Copy = {
  id?: unknown
  title?: unknown
  kind?: unknown
  mimeType?: unknown
  documentId?: unknown
}

/** The rule of `schoolSetup/installed.ts`: a stored file without an ID is an ARES copy by its title. */
const hasAresName = ({ title, kind }: Copy) => parseSupportingFileName(String(title))?.kind === kind

/** Whether a file counts as an ARES copy. One a person added under another name shares any place. */
export const isAresCopy = (file: Copy) => Boolean(file.documentId) || hasAresName(file)

/**
 * Whether `stored`, of the same kind and at the same place, keeps an ARES copy out. The other format of
 * the same document does not, and nor do two copies without IDs, which could always be together.
 */
export function keepsOut(file: Copy, stored: Copy) {
  const sameType = file.mimeType === stored.mimeType
  if (!stored.documentId) return Boolean(file.documentId) && sameType && hasAresName(stored)
  return sameType || (Boolean(file.documentId) && file.documentId !== stored.documentId)
}
