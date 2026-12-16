/**
 * Version read (issues 770 and 921): staff may read the Official or versions in a subject-grade
 * they can edit. When an upload replaces a plan or presentation, its old imported versions are
 * kept for a year out of sight (`lib/replaceSeries.ts`). Only Site administrators can normally
 * read them. A `where` hides inaccessible versions from lists and makes a by-id read a 404.
 *
 * ⚑ ONE EXCEPTION, BY ID ONLY, FOR CONTINUING A DRAFT, IN THE EDITOR ONLY. A teacher's draft (edit
 * recovery) is usually on the Official, which is exactly what a replace hides, and their typed work
 * must not vanish with it. The exception holds only while all of these are true:
 *   - the read is by id: Payload passes `id` only for a single-document read, so no list ever shows a
 *     replaced version, even to the draft's owner;
 *   - the read is the editor's, for that one version: the admin editor view's own page request for
 *     `/admin/collections/<versions>/<id>` (`isEditorView`), its controls (`draftBaseReadContext`),
 *     or one of the editor's own REST operations, which names the one version it needs with
 *     `allowDraftBaseRead` (Save, the recovery endpoints, the unsaved previews, the slide preview,
 *     Combine's starting side). Every other read — the native `GET /api/<versions>/:id`, exports,
 *     downloads, the stored-version preview, and every other server-rendered page such as the lesson
 *     page, which also uses the Local API — gets the 404 (review of #795, R1);
 *   - the caller's own draft on that version holds unsaved work (`hasUnsavedWork`): an Edit click with
 *     no typing is not work, and a retired draft is gone (review of #795, R4);
 *   - the caller can still edit in that version's subject-grade: the grant is a `where` on the
 *     version's subject-grade, so losing editing access closes it, as the recovery endpoints do.
 *
 * Combine and the newer-release suggestions deliberately read as the system after checking the visible versions:
 * Combine's common-ancestor lookup (`lib/combine/ancestry.ts`, whose answer is not shown to a caller
 * who cannot read it) and the newer-release suggestions (`lib/editRecovery/draftCombineSuggestion.ts`,
 * the lesson page's `findReleaseHistory`), which never offer a replaced version. The shared-link
 * lookup (`lib/versionLinkTargets.ts`) projects only parent ids of retained versions.
 *
 * ⚑ SERVER ONLY. It reads the recovery table with SQL; `access/versioning.ts` is imported by client
 * components, so this rule lives here and the collections import it from here.
 */
import { APIError, type Access, type PayloadRequest, type Where } from 'payload'

import { isSiteAdmin, staffUser, subjectGradeIdsByRole } from '../access'
import { hasUnsavedWork } from './editRecovery/kernel'
import { distinctIds, relId } from './relId'
import { deckSeries, planSeries, type VersionSeries } from './versionSeries'

export const notReplaced: Where = { replacedAt: { exists: false } }
const noVersion: Where = { id: { equals: 0 } }

const DRAFT_BASE_READ = 'replacedDraftBaseRead'

/**
 * Let this request read `versionId` as the caller's draft base, if the rules above hold. Called by
 * the editor's own operations only, before they read the version they were asked about.
 */
export function allowDraftBaseRead(req: PayloadRequest, versionId: unknown): void {
  const id = relId(versionId)
  if (id !== null) req.context[DRAFT_BASE_READ] = id
}

/**
 * The same permission as a Local API `context`, for an editor-view server component that reads with
 * `payload` and no `req` (`components/LessonControls/server.tsx`). Only for the version that view is
 * showing.
 */
export const draftBaseReadContext = (versionId: number): Record<string, number> => ({
  [DRAFT_BASE_READ]: versionId,
})

/**
 * Whether this read is the admin editor view of exactly this version: the Local API request Payload
 * builds for the page `/admin/collections/<versions>/<id>` carries that path (`initReq`'s
 * `urlSuffix`). A REST call to the same URL is never `local`, and every other server-rendered page
 * (the lesson page, Manage, messages) has a different path, so none of them gets the exception
 * (review of #795, R1).
 */
function isEditorView(req: PayloadRequest, series: VersionSeries, versionId: number): boolean {
  if (req.payloadAPI !== 'local' || typeof req.pathname !== 'string') return false
  const admin = req.payload?.config?.routes?.admin ?? '/admin'
  const path = req.pathname.replace(/\/+$/, '')
  return path === `${admin}/collections/${series.versions}/${versionId}`
}

/** Whether this read may use the draft exception at all: the editor view, or a named editor read. */
const editorRead = (req: PayloadRequest, series: VersionSeries, versionId: number): boolean =>
  req.context?.[DRAFT_BASE_READ] === versionId || isEditorView(req, series, versionId)

async function officialVersionsWhere(
  req: PayloadRequest,
  series: VersionSeries,
  id: number | null,
): Promise<Where> {
  const pointer = `${series.parentKey}.officialVersion`
  if (id !== null) return { [pointer]: { equals: id } }

  // Payload Where compares fields with values, so get the list of Official ids from the parents.
  // Each Official pointer belongs to its own series. Test it again in the version query so a
  // concurrent promotion closes the old grant.
  const { docs } = await req.payload.find({
    collection: series.parent,
    where: { officialVersion: { exists: true } },
    select: { officialVersion: true },
    depth: 0,
    pagination: false,
    overrideAccess: false,
    req,
  })
  const ids = distinctIds(docs.map((doc) => relId(doc.officialVersion)))
  if (!ids.length) return noVersion
  return { and: [{ id: { in: ids } }, { [pointer]: { in: ids } }] }
}

export const versionReadAccess =
  (series: VersionSeries): Access =>
  async ({ req, id }): Promise<Where | boolean> => {
    const user = staffUser(req.user)
    if (!user) {
      if (id != null && req.payloadAPI === 'REST')
        throw new APIError('Sign in to read versions.', 401)
      return false
    }
    if (isSiteAdmin(user)) return true
    const versionId = relId(id)
    if (id != null && versionId === null) return noVersion
    const editable = subjectGradeIdsByRole(user, ['editor', 'subjectAdmin'])
    const official = await officialVersionsWhere(req, series, versionId)
    const grants: Where[] = [official]
    if (editable.length) grants.push({ subjectGrade: { in: editable } })
    const normalRead = { and: [notReplaced, { or: grants }] }
    if (
      editable.length &&
      versionId !== null &&
      editorRead(req, series, versionId) &&
      (await hasUnsavedWork(req, {
        userId: user.id,
        sourceVersionId: versionId,
        collection: series.versions,
      }))
    ) {
      return { or: [normalRead, { subjectGrade: { in: editable } }] }
    }
    return normalRead
  }

export const lessonBundleVersionRead = versionReadAccess(planSeries)
export const deckVersionRead = versionReadAccess(deckSeries)
