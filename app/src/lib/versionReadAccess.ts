/**
 * Version read (issue 770): every signed-in user may read every version EXCEPT a replaced one, which
 * only a Site administrator sees. When an upload replaces a plan or presentation, its old imported
 * versions are kept for a year out of sight (`lib/replaceSeries.ts`); a `where` hides them from every
 * list and makes a by-id read a 404, the same answer as for a version that does not exist.
 *
 * ⚑ ONE EXCEPTION, BY ID ONLY, FOR CONTINUING A DRAFT. A teacher's draft (edit recovery) is usually on
 * the Official, which is exactly what a replace hides, and their typed work must not vanish with it.
 * Opening the draft (the editor's version view, the recovery endpoints, and Save from it) reads its
 * base by id. The exception holds only while all of these are true:
 *   - the read is by id: Payload passes `id` only for a single-document read, so no list ever shows a
 *     replaced version, even to the draft's owner;
 *   - the caller's own draft on that version holds unsaved work (`hasUnsavedWork`): an Edit click with
 *     no typing is not work, and a retired draft is gone (review of #795, R4);
 *   - the caller can still edit in that version's subject-grade: the grant is a `where` on the
 *     version's subject-grade, so losing editing access closes it, as the recovery endpoints do.
 *
 * Two system reads deliberately go round this rule, each only after both sides are checked readable:
 * Combine's common-ancestor lookup (`lib/combine/ancestry.ts`, whose answer is not shown to a caller
 * who cannot read it) and the newer-release suggestions (`lib/editRecovery/draftCombineSuggestion.ts`,
 * the lesson page's `findReleaseHistory`), which never offer a replaced version.
 *
 * ⚑ SERVER ONLY. It reads the recovery table with SQL; `access/versioning.ts` is imported by client
 * components, so this rule lives here and the collections import it from here.
 */
import type { Access, Where } from 'payload'

import { isSiteAdmin, subjectGradeIdsByRole } from '../access'
import type { User } from '../payload-types'
import { hasUnsavedWork } from './editRecovery/kernel'
import { relId } from './relId'
import { deckSeries, planSeries, type VersionSeries } from './versionSeries'

export const notReplaced: Where = { replacedAt: { exists: false } }

export const versionReadAccess =
  (series: VersionSeries): Access =>
  async ({ req, id }) => {
    const user = req.user as User | null | undefined
    if (!user) return false
    if (isSiteAdmin(user)) return true
    if (id == null) return notReplaced
    const editable = subjectGradeIdsByRole(user, ['editor', 'subjectAdmin'])
    const versionId = relId(id)
    if (!editable.length || versionId === null) return notReplaced
    const draft = await hasUnsavedWork(req, {
      userId: user.id,
      sourceVersionId: versionId,
      collection: series.versions,
    })
    return draft ? { or: [notReplaced, { subjectGrade: { in: editable } }] } : notReplaced
  }

export const lessonBundleVersionRead = versionReadAccess(planSeries)
export const deckVersionRead = versionReadAccess(deckSeries)
