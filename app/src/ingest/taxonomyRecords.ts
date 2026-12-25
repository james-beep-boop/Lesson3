import type { Payload } from 'payload'

import { takeAdvisoryLock } from '../lib/txDb'
import { IngestError } from './errors'
import {
  MAX_SUBJECT_NAME_LENGTH,
  normalizeSubjectName,
  taxonomyKey,
  type MissingTaxonomy,
  type TaxonomyKey,
} from './taxonomy'
import type { CreatedTaxonomyRecord, IngestReq } from './types'

/** A file's taxonomy: `subjectGradeId` null = missing (and `subjectId` null = the subject too). */
export type ResolvedTaxonomy = TaxonomyKey & {
  subjectId: number | null
  subjectGradeId: number | null
}

/** Resolve META.subject / META.grade by EXACT match. Throws only for absent or malformed META. */
export async function resolveTaxonomy(
  payload: Payload,
  raw: Record<string, unknown>,
  req: IngestReq,
): Promise<ResolvedTaxonomy> {
  const meta = (raw.META ?? {}) as Record<string, unknown>
  const subjectName = typeof meta.subject === 'string' ? meta.subject.trim() : ''
  const grade = typeof meta.grade === 'number' ? meta.grade : null
  if (!subjectName || grade == null) {
    throw new IngestError(
      `META.subject / META.grade missing or invalid (subject=${JSON.stringify(meta.subject)}, grade=${JSON.stringify(meta.grade)}).`,
    )
  }

  const subjects = await payload.find({
    collection: 'subjects',
    where: { name: { equals: subjectName } },
    limit: 1,
    depth: 0,
    req,
  })
  const subject = subjects.docs[0]
  if (!subject) {
    // A NEW subject is offered to the Site Administrator for creation, so it must be a name the
    // approval parser will accept back — else preview offers what confirmation refuses (F-C40-002).
    if (subjectName.length > MAX_SUBJECT_NAME_LENGTH) {
      throw new IngestError(
        `META.subject is longer than ${MAX_SUBJECT_NAME_LENGTH} characters, so it cannot be created as a new subject.`,
      )
    }
    return { subject: subjectName, grade, subjectId: null, subjectGradeId: null }
  }

  const sgs = await payload.find({
    collection: 'subject-grades',
    where: { and: [{ subject: { equals: subject.id } }, { grade: { equals: grade } }] },
    limit: 1,
    depth: 0,
    req,
  })
  return {
    subject: subjectName,
    grade,
    subjectId: subject.id,
    subjectGradeId: sgs.docs[0]?.id ?? null,
  }
}

/** The CLI's hard failure for missing taxonomy (the web upload offers to create it instead). */
export async function missingTaxonomyMessage(
  payload: Payload,
  t: ResolvedTaxonomy,
  req: IngestReq,
): Promise<string> {
  if (t.subjectId == null) {
    const all = await payload.find({ collection: 'subjects', limit: 200, depth: 0, req })
    const names = all.docs.map((d) => `"${d.name}"`).join(', ') || '(none)'
    return `No subject named "${t.subject}". Existing subjects: ${names}. Create the subject and its subject grade (Manage → Subjects and grades) before importing.`
  }
  return `No subject grade for "${t.subject}" Grade ${t.grade}. Create it (Manage → Subjects and grades → Subject grades) before importing.`
}

/** What a declined (unticked) item's files are rejected with. */
export const declinedMessage = (item: MissingTaxonomy): string =>
  item.similarTo.length > 0
    ? `Not created: "${item.subject}" is similar to "${item.similarTo.join('", "')}". If it is a misspelling, correct META.subject in the file and upload again.`
    : `Not created: you chose not to create ${item.subject} — Grade ${item.grade}.`

/**
 * Create the approved taxonomy inside the upload's write transaction (SPEC §7, amended 2026-10-21).
 * Runs under the `taxonomyCreate` advisory lock, so two uploads approving the same new subject
 * serialise: the second finds the first's rows instead of tripping the unique index (which would abort
 * the whole transaction). Re-checks the case/spacing rule against subjects added since pre-flight.
 */
export async function createApprovedTaxonomy(
  payload: Payload,
  req: IngestReq,
  keys: TaxonomyKey[],
): Promise<{ ids: Map<string, number>; created: CreatedTaxonomyRecord[] }> {
  await takeAdvisoryLock(req, 'taxonomyCreate')
  const ids = new Map<string, number>()
  const created: CreatedTaxonomyRecord[] = []
  const subjectIds = new Map<string, { id: number; isNew: boolean }>()
  for (const key of keys) {
    let subject = subjectIds.get(key.subject)
    if (!subject) {
      const found = await payload.find({
        collection: 'subjects',
        where: { name: { equals: key.subject } },
        limit: 1,
        depth: 0,
        req,
      })
      if (found.docs[0]) {
        subject = { id: found.docs[0].id, isNew: false }
      } else {
        const all = await payload.find({
          collection: 'subjects',
          pagination: false,
          depth: 0,
          select: { name: true },
          req,
        })
        const clash = all.docs.find(
          (d) => normalizeSubjectName(d.name) === normalizeSubjectName(key.subject),
        )
        if (clash) {
          throw new IngestError(
            `Subject "${clash.name}" was added while this upload was waiting, and "${key.subject}" differs from it only in capitals or spacing. Nothing was imported; upload again.`,
          )
        }
        const doc = await payload.create({
          collection: 'subjects',
          data: { name: key.subject },
          overrideAccess: true, // trusted system path: the endpoint authorized a Site Administrator
          req,
        })
        subject = { id: doc.id, isNew: true }
      }
      subjectIds.set(key.subject, subject)
    }
    const sgs = await payload.find({
      collection: 'subject-grades',
      where: { and: [{ subject: { equals: subject.id } }, { grade: { equals: key.grade } }] },
      limit: 1,
      depth: 0,
      req,
    })
    let sgId = sgs.docs[0]?.id
    if (sgId == null) {
      const doc = await payload.create({
        collection: 'subject-grades',
        data: { subject: subject.id, grade: key.grade },
        overrideAccess: true, // trusted system path, as above
        req,
      })
      sgId = doc.id
      created.push({
        ...key,
        newSubject: subject.isNew,
        subjectId: subject.id,
        subjectGradeId: sgId,
      })
    }
    ids.set(taxonomyKey(key), sgId)
  }
  return { ids, created }
}
