import type { Payload } from 'payload'
import type { LessonBundleVersion, User } from '../payload-types'
import { nullOnNotVisible } from './readBundle'
import { releaseVersionLabel } from './aresReleasePresentation'
import { relId } from './relId'

async function readLessonUserName(payload: Payload, user: User, id: number) {
  const account = await payload
    .findByID({
      collection: 'users',
      id,
      user,
      overrideAccess: false,
      depth: 0,
      select: { name: true },
    })
    .catch(nullOnNotVisible)
  return account?.name?.trim() || null
}

/**
 * The names the lesson page shows, read with the caller's access, once per distinct user id. A name
 * is keyed by the account it was read for, so it is only ever shown for that account.
 *
 * ⚑ The person who uploaded the Official (the update notice) is not always the version's author
 * ("Saved by"). Look each one up by its own id; never use one role's name for the other.
 */
export async function readLessonUserNames(
  payload: Payload,
  user: User,
  ids: readonly (number | null | undefined)[],
): Promise<Map<number, string | null>> {
  const distinct = [...new Set(ids.filter((id): id is number => id != null))]
  const names = await Promise.all(distinct.map((id) => readLessonUserName(payload, user, id)))
  return new Map(distinct.map((id, i) => [id, names[i]]))
}

/**
 * The "Versions & details" values for the selected version. Only display values cross into the
 * lesson page. `version` is the page's one caller-access read of the selected version; `names` comes
 * from {@link readLessonUserNames}, and the author's name is taken for the author's own id only.
 */
export function lessonDetails(args: {
  version: Pick<LessonBundleVersion, 'id' | 'author' | 'sourceVersion' | 'createdAt' | 'updatedAt'>
  names: ReadonlyMap<number, string | null>
  versions: readonly Pick<
    LessonBundleVersion,
    'id' | 'semver' | 'releaseFingerprint' | 'aresReleaseDate'
  >[]
}) {
  const { version, names } = args
  const authorId = relId(version.author)
  const savedBy = authorId == null ? 'Not recorded' : (names.get(authorId) ?? 'Unavailable')

  // Resolve only within this plan's already access-gated version list. A removed/unreadable
  // source must never turn into a different version or reveal a record through an override read.
  const sourceId = relId(version.sourceVersion)
  const source = args.versions.find((v) => v.id === sourceId)
  const selected = args.versions.find((v) => v.id === version.id)
  return {
    versionLabel: selected ? releaseVersionLabel(selected) : `v${version.id}`,
    savedBy,
    basedOn:
      sourceId == null ? 'Not recorded' : source ? releaseVersionLabel(source) : 'Unavailable',
    createdAt: version.createdAt,
    updatedAt: version.updatedAt,
  }
}
