import type {
  Payload,
  PayloadRequest,
  RequestContext,
  SelectType,
  TransformCollectionWithSelect,
} from 'payload'

import { curationApprovalSelect } from '../fields/curationApproval'

import type {
  Deck,
  DeckVersion,
  LessonBundleVersion,
  LessonBundleVersionsSelect,
  LessonPlan,
  User,
} from '@/payload-types'

/**
 * findByID with the CALLER's access (overrideAccess:false + user), for the Official-version model.
 *
 * Returns null ONLY for the expected "not visible to this user" cases — Payload throws 404 (not
 * found, or the access query filtered the row out) or 403 (read denied). Any OTHER error (DB
 * unreachable, unexpected runtime failure) PROPAGATES, so real operational failures surface as real
 * errors (500) instead of being silently masked as a 404. Callers turn null into their own 404 (an
 * APIError, or Next's notFound()).
 */

/** Turn an access 404/403 into null (the "not visible to this user" cases); rethrow real errors. */
export function nullOnNotVisible(e: unknown): null {
  const status = (e as { status?: number } | null | undefined)?.status
  if (status === 404 || status === 403) return null
  throw e
}

/** Trusted read for save, export files and ARES export, after the caller has been granted access to the version. */
export async function readStoredAresDocuments(req: PayloadRequest, id: number) {
  const version = await req.payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    depth: 0,
    select: { meta: { documents: true } },
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  return version.meta?.documents
}

/**
 * The IDs in the cache keys of a version's files and pages (`versionScope`, `versionContentId`), or
 * undefined when the version is gone. A trusted read, like the one above. Read them BEFORE the content:
 * IDs that arrive in between then put newer content under the old key, never old content under the new.
 */
export async function readCacheKeyIds(payload: Payload, id: number | string, req?: PayloadRequest) {
  const version = await payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    depth: 0,
    select: { meta: { unitId: true, documents: true } },
    disableErrors: true,
    overrideAccess: true,
    showHiddenFields: true,
    req,
  })
  return version?.meta
}

/**
 * findByID for a LessonPlan with the CALLER's access (overrideAccess:false + user). Returns null
 * only for the expected not-visible cases (404/403); real errors propagate.
 */
export async function findReadablePlan(
  payload: Payload,
  args: { id: string | number; user: User | null; depth?: number; req?: PayloadRequest },
): Promise<LessonPlan | null> {
  try {
    return (await payload.findByID({
      collection: 'lesson-plans',
      id: args.id,
      depth: args.depth ?? 0,
      overrideAccess: false,
      user: args.user,
      req: args.req,
    })) as LessonPlan
  } catch (e) {
    return nullOnNotVisible(e)
  }
}

/** What {@link findReadableVersions} actually fetches — the `select` projection, not the full
 *  document. Typed exactly so a caller reading e.g. `subjectGrade` off a row is a compile error,
 *  not a silent runtime `undefined`. Widen the `select` and this type together. */
type ReadableVersionListItem = Pick<
  LessonBundleVersion,
  | 'id'
  | 'semver'
  | 'title'
  | 'createdAt'
  | 'releaseFingerprint'
  | 'aresReleaseDate'
  | keyof typeof curationApprovalSelect
  | 'author'
  | 'lineage'
  | 'round'
  | 'replacedAt'
> & {
  meta?: Pick<
    NonNullable<LessonBundleVersion['meta']>,
    'subject' | 'grade' | 'substrand_id' | 'substrand_name'
  >
}

/**
 * The access-gated version list for one plan, oldest → newest — shared by the lesson page and the
 * compare page. This list is LOAD-BEARING as the READ proof: both pages render version content via
 * overrideAccess system reads (`renderVersionSectionsCached`), authorized by the version appearing
 * in this caller-scoped list — so the visibility rule must live in exactly one place. Light
 * projection (the union of both pages' needs, without any version's content); `pagination: false`
 * because a plan's version set is naturally bounded and a cap could false-404 a valid selection
 * (Codex round-2 #3).
 */
export async function findReadableVersions(
  payload: Payload,
  args: { planId: number | string; user: User | null },
  /** `lineage` is up to MAX_LINEAGE ids per version, read through a join: load it only for the
   *  caller who can use it (the lesson page's newer-release suggestion, editing access only). */
  { withAncestry = false }: { withAncestry?: boolean } = {},
): Promise<ReadableVersionListItem[]> {
  return (await findPlanVersions(payload, args, {
    semver: true,
    round: true,
    replacedAt: true,
    releaseFingerprint: true,
    aresReleaseDate: true,
    ...curationApprovalSelect,
    author: true,
    ...(withAncestry ? { lineage: true } : {}),
    title: true,
    createdAt: true,
    meta: { subject: true, grade: true, substrand_id: true, substrand_name: true },
    // Not `finalExplanation`/`summaryTable`: only the selected version's document strip needs them,
    // so the lesson page reads them for that one version (issue 963). They grow with every version.
  })) as ReadableVersionListItem[]
}

/** The same caller-scoped list, id, version number, round and save time only — the Combine version
 *  picker's need (the round and replaced mark feed "Based on an older plan", issue 770; the save
 *  time tells two older versions with one number apart, review of #795, R6). */
export async function findReadableVersionChoices(
  payload: Payload,
  args: { planId: number | string; user: User | null },
): Promise<
  {
    id: number
    semver?: string | null
    round?: number | null
    replacedAt?: string | null
    createdAt: string
  }[]
> {
  return (
    (await findPlanVersions(payload, args, {
      semver: true,
      round: true,
      replacedAt: true,
      createdAt: true,
    })) as Pick<LessonBundleVersion, 'id' | 'semver' | 'round' | 'replacedAt' | 'createdAt'>[]
  ).map(({ id, semver, round, replacedAt, createdAt }) => ({
    id,
    semver,
    round,
    replacedAt,
    createdAt,
  }))
}

/**
 * The plan's ARES releases, replaced ones included (issue 770): id, round, number and date only.
 *
 * ⚑ A SYSTEM READ, FOR ONE PURPOSE: the lesson page's newer-release suggestion
 * (`newerReleaseSuggestion`) asks which release a person's saved version was based on. After an upload
 * replaces the plan, that release is hidden from everyone but Site administrators, yet it is exactly
 * what tells the teacher their saved changes can be brought onto the new Official (review of #795,
 * R5). The suggestion only ever offers the caller's own version and the Official, so none of these
 * rows is shown.
 */
export async function findReleaseHistory(
  payload: Payload,
  planId: number,
): Promise<
  Pick<LessonBundleVersion, 'id' | 'round' | 'semver' | 'createdAt' | 'releaseFingerprint'>[]
> {
  const { docs } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: planId }, releaseFingerprint: { exists: true } },
    overrideAccess: true,
    depth: 0,
    pagination: false,
    select: { round: true, semver: true, createdAt: true, releaseFingerprint: true },
  })
  return docs as Pick<
    LessonBundleVersion,
    'id' | 'round' | 'semver' | 'createdAt' | 'releaseFingerprint'
  >[]
}

/** The ONE visibility rule for a plan's version list; callers choose only the projection. */
async function findPlanVersions(
  payload: Payload,
  args: { planId: number | string; user: User | null },
  select: LessonBundleVersionsSelect<true>,
): Promise<Pick<LessonBundleVersion, 'id' | 'semver'>[]> {
  const { docs } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: args.planId } },
    overrideAccess: false,
    user: args.user,
    depth: 0,
    pagination: false,
    sort: 'createdAt',
    select,
  })
  return docs as Pick<LessonBundleVersion, 'id' | 'semver'>[]
}

/** {@link findReadablePlan} for a presentation. */
export async function findReadableDeck(
  payload: Payload,
  args: { id: string | number; user: User },
): Promise<Deck | null> {
  try {
    return await payload.findByID({
      collection: 'decks',
      id: args.id,
      depth: 0,
      overrideAccess: false,
      user: args.user,
    })
  } catch (e) {
    return nullOnNotVisible(e)
  }
}

/**
 * The versions of these presentations the caller may read (`deckVersionRead`), oldest → newest. The
 * presentation compare page's READ proof, as {@link findReadableVersions} is the lesson plan's.
 */
export async function findReadableDeckVersions(
  payload: Payload,
  args: { deckIds: number[]; user: User },
): Promise<
  Pick<
    DeckVersion,
    | 'id'
    | 'deck'
    | 'semver'
    | 'round'
    | 'replacedAt'
    | 'releaseFingerprint'
    | 'aresReleaseDate'
    | keyof typeof curationApprovalSelect
  >[]
> {
  const { docs } = await payload.find({
    collection: 'deck-versions',
    where: { deck: { in: args.deckIds } },
    overrideAccess: false,
    user: args.user,
    depth: 0,
    pagination: false,
    sort: 'createdAt',
    select: {
      deck: true,
      semver: true,
      round: true,
      replacedAt: true,
      releaseFingerprint: true,
      aresReleaseDate: true,
      ...curationApprovalSelect,
    },
  })
  return docs
}

type ReadableVersionArgs = {
  id: string | number
  user: User | null
  depth?: number
  req?: PayloadRequest
  /** Local API request context, for a caller with no `req` (the editor's controls, issue 770). */
  context?: RequestContext
}

/**
 * findByID for an immutable LessonBundleVersion with the CALLER's access (overrideAccess:false +
 * user). Returns null only for not-visible cases (404/403). There is no draft/published axis on
 * versions — every retained version is a valid snapshot — so this has no `draft` flag.
 *
 * With `select`, the result is TYPED AS THE PROJECTION (Payload's `TransformCollectionWithSelect`), so a
 * caller cannot read a field it did not fetch. A version carries the whole lesson bundle in nested array
 * tables, so a caller that needs a label or a plan id should project (the discussions reference lookup
 * reads five fields). Visibility is unchanged: read access is not field-scoped.
 */
export async function findReadableVersion(
  payload: Payload,
  args: ReadableVersionArgs,
): Promise<LessonBundleVersion | null>
export async function findReadableVersion<
  TSelect extends LessonBundleVersionsSelect<true> & SelectType,
>(
  payload: Payload,
  args: ReadableVersionArgs & { select: TSelect },
): Promise<TransformCollectionWithSelect<'lesson-bundle-versions', TSelect> | null>
export async function findReadableVersion(
  payload: Payload,
  args: ReadableVersionArgs & { select?: LessonBundleVersionsSelect<true> },
): Promise<unknown> {
  try {
    return await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: args.id,
      depth: args.depth ?? 0,
      overrideAccess: false,
      user: args.user,
      req: args.req,
      ...(args.context ? { context: args.context } : {}),
      ...(args.select ? { select: args.select } : {}),
    })
  } catch (e) {
    return nullOnNotVisible(e)
  }
}
