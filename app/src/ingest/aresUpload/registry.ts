import { deckSidecarKind } from '../../decks/importFiles'
import { compareSemver } from '../../lib/semver'
import { SUPPORTED_SCHEMA_VERSIONS } from '../contract'
import { readDocumentIdentity } from '../documentIdentity'
import { lessonDecks } from './decks'
import { inspectJson } from './inputs'
import { lessonPlans } from './plans'
import { supportingFiles } from './supporting'
import type { UploadInput, UploadKind } from './types'

// Plans provide destinations for the kinds checked after them.
export const uploadKinds: UploadKind[] = [lessonPlans, lessonDecks, supportingFiles]

const recognisers = uploadKinds.flatMap((entry) =>
  Object.entries(entry.checks).map(([kind, check]) => ({ entry, kind, check })),
)

// A declared alias uses the same checker as its kind. Detection tries that checker only once.
const contentChecks = [
  ...new Map([...recognisers].reverse().map((entry) => [entry.check, entry])).values(),
]

export const knownUploadKind = (kind: string) => recognisers.some((entry) => entry.kind === kind)

export async function recogniseFile(file: UploadInput) {
  // Kept on the file: later checks of the same upload may no longer hold its bytes.
  if (file.identity === undefined) file.identity = await readDocumentIdentity(file.bytes)
  if (file.identity)
    return { match: { entry: supportingFiles, kind: 'supporting-file', format: undefined } }
  const declared = deckSidecarKind(file.path) ?? file.declared
  const checks =
    declared === undefined ? contentChecks : recognisers.filter(({ kind }) => kind === declared)
  if (!checks.length) return { waiting: declared }
  inspectJson(file)
  const matches = []
  let reason: string | undefined
  for (const { entry, kind, check } of checks) {
    const error = await check(file)
    if (error === null) matches.push({ entry, kind })
    else if (typeof error === 'object') reason ??= error.candidateError
    else if (declared !== undefined) reason = error
  }
  if (matches.length > 1) return { ambiguous: true }
  const match = matches[0]
  if (!match) return { reason }
  const version = file.json?.schemaVersion
  // The report names a lesson plan's format only when it is older than the newest one supported.
  const format =
    match.kind === 'lesson-plan' &&
    typeof version === 'string' &&
    compareSemver(version, SUPPORTED_SCHEMA_VERSIONS.at(-1)!) < 0
      ? version
      : undefined
  return { match: { ...match, format } }
}
