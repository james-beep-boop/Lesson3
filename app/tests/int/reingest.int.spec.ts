/**
 * Re-ingest integration tests (SPEC §7, Phase 4). An upload whose (subjectGrade, META.substrand_id)
 * matches an existing lesson plan attaches as the next MAJOR version of that plan, arriving Not
 * Official (an admin promotes it) — instead of creating a duplicate plan. Covers: create-new
 * (unchanged), revise-existing, ambiguous (legacy duplicate plans) → error, intra-batch duplicate →
 * error, and empty substrand_id → new plan.
 *
 * Drives the shared `ingestItems` core directly with in-memory extract thunks (the same entry the
 * atomic CLI uses). Seeds its own Subject/SubjectGrade, MARK-tagged, and tears down.
 * Requires a DB → Rock/CI only (like all of `tests/int`).
 */
import { describe, it, beforeAll, afterAll, expect, vi } from 'vitest'
import { writePlanFixture, planCheckToken } from '../helpers/planIngest'
import { confirmationRequired } from '../../src/ingest/releaseDecision'
import { LessonSetRefused } from '../../src/ingest/lessonManifest'
import { createLocalReq, getPayload, type Payload } from 'payload'
import { readFile } from 'node:fs/promises'

import config from '../../src/payload.config.js'
import {
  checkPlanUpload,
  ingestItems,
  writePrepared,
  type IngestItem,
} from '../../src/ingest/index.js'
import { rawToBundle } from '../../src/ingest/toBundle.js'
import {
  MARK,
  MARK_BASE,
  enqueuedKindsFor,
  createUserVerified,
  deleteUserFixture,
  minimalResourceLinks,
  purgeMarked,
} from '../helpers/fixtures.js'
import { sql } from '@payloadcms/db-postgres'
import { drizzleOf } from '../helpers/db.js'
import {
  up as backfillReleases,
  down as retainReleaseAncestry,
} from '../../src/migrations/20261019_120000_release_ancestry.js'
import { planCombine } from '../../src/lib/combine/engine.js'
import { findCommonAncestor } from '../../src/lib/combine/ancestry.js'
import { applyCapture, asRows } from '../../src/lib/editRecovery/projection.js'
import type { PayloadRequest } from 'payload'
import { relId } from '../../src/lib/relId.js'
import { uploadAresFilesEndpoint } from '../../src/endpoints/uploadAresFiles.js'
import { checkAresUpload } from '../../src/ingest/aresUpload/check.js'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit.js'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs.js'
import { selectedRows } from '../../src/ingest/aresUpload/selection.js'
import type { UploadChoices } from '../../src/ingest/aresUpload/types.js'
import { attachedLessonNumber, deckOnPlanVersion } from '../../src/lib/derivedLessonEffects.js'
import { readRemovedDocuments } from '../../src/lib/readRemovedDocuments.js'
import { officialUpdateNotice } from '../../src/lib/aresReleasePresentation.js'

let payload: Payload
let subjectId: number
const GRADE = 10 // a grade this suite owns, distinct from the shared fixture's 12/11

/**
 * A minimal RAW ARES bundle (UPPERCASE groups) for this suite's subject/grade that BOTH passes
 * `validateGeneratable` AND conforms to `ares-contract.schema.json` — ingest applies contract drift
 * as a HARD gate, so a bundle missing `schemaVersion` / required UNIT·LESSON fields is rejected in
 * pre-flight before the re-ingest logic runs. UNIT/FINAL_EXPLANATION/SUMMARY_TABLE are `null` (the
 * contract's "intentionally absent" signal) to keep the fixture small while conforming; the
 * always-required LessonSequence carries the full LESSONS shape (number, duration, slo, framework,
 * summaryTablePrompt, resourceLinks).
 */
function rawBundle(substrandId: string, titleDoc: string): Record<string, unknown> {
  return {
    schemaVersion: '1.0.0',
    META: {
      subject: `${MARK}Biology`,
      grade: GRADE,
      substrand_id: substrandId,
      substrand_name: `${MARK}${substrandId} name`,
      titleDoc: `${MARK}${titleDoc}`,
    },
    UNIT: null,
    LESSONS: [
      {
        number: 1,
        title: `${MARK}Lesson`,
        duration: '40 minutes',
        slo: { purpose: 'p', knowledge: 'k', skills: 's', attitudes: 'a', keyInquiry: 'q' },
        framework: [
          {
            phase: 'Predict Phase',
            learnerExperience: 'x',
            teacherMoves: 'y',
            sensemakingStrategy: 'z',
            formativeAssessment: 'w',
          },
        ],
        summaryTablePrompt: { observed: 'o', learned: 'l', explained: 'e' },
        resourceLinks: minimalResourceLinks(),
      },
    ],
    FINAL_EXPLANATION: null,
    SUMMARY_TABLE: null,
  }
}

const item = (name: string, raw: Record<string, unknown>): IngestItem => ({
  name,
  extract: () => raw,
})

function namedPlan(number: string, name: string, serial?: string) {
  const raw = rawBundle(number, name)
  const meta = { ...(raw.META as object), substrand_name: ` ${MARK}${name} ` }
  return serial
    ? {
        ...raw,
        schemaVersion: '1.2.0',
        META: { ...meta, unitId: `ARES-U-${serial}` },
        LESSONS: (raw.LESSONS as object[]).map((row) => ({
          ...row,
          lessonId: `ARES-L-${serial}`,
        })),
      }
    : { ...raw, META: meta }
}

beforeAll(async () => {
  payload = await getPayload({ config })
  await purgeMarked(payload, MARK_BASE)
  const subject = await payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Biology` },
    overrideAccess: true,
  })
  subjectId = subject.id
  await payload.create({
    collection: 'subject-grades',
    data: { subject: subject.id, grade: GRADE },
    overrideAccess: true,
  })
}, 60_000)

afterAll(async () => {
  if (payload) await purgeMarked(payload, MARK)
})

/** All versions of a plan, oldest first, as {semver}. */
async function versionsOf(planId: number): Promise<string[]> {
  const { docs } = await payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: planId } },
    sort: 'createdAt',
    depth: 0,
    pagination: false,
    overrideAccess: true,
  })
  return docs.map((d) => (d as { semver?: string }).semver ?? '')
}

async function officialOf(planId: number): Promise<number | null> {
  const plan = await payload.findByID({
    collection: 'lesson-plans',
    id: planId,
    depth: 0,
    overrideAccess: true,
  })
  return relId((plan as { officialVersion?: unknown }).officialVersion)
}

describe('re-ingest (SPEC §7)', () => {
  it.each([
    { current: 'an ARES release', movesOfficial: true, group: '971' },
    { current: 'a teacher’s version', movesOfficial: false, group: '972' },
  ])('keeps files with their lessons when Official is $current', async (scenario) => {
    const { movesOfficial, group } = scenario
    const substrandId = `97.retirement-${group}`
    const raw = rawBundle(substrandId, 'Retiring a lesson')
    const lessonIds = [1, 2, 3].map((n) => `ARES-L-0000${group}${n}`)
    const original = {
      ...raw,
      schemaVersion: '1.2.0',
      META: {
        ...(raw.META as object),
        unitId: `ARES-U-0000${group}0`,
        filePrefix: `G10_Biology_Retirement_${group}`,
      },
      LESSONS: lessonIds.map((lessonId, i) => ({
        ...(raw.LESSONS as object[])[0],
        number: i + 1,
        title: ['Lesson A', 'Lesson B', 'Lesson C'][i],
        lessonId,
      })),
    }
    const initialFile = item('original.json', original)
    const { id, subjectGrade } = (await writePlanFixture(payload, [initialFile])).bundles[0]
    const originalOfficial = (await officialOf(id))!
    const admin = await createUserVerified(payload, {
      email: `${MARK.toLowerCase()}retire-admin-${group}@example.com`,
      password: 'test1234',
      name: `${MARK}Retirement administrator`,
      roles: ['siteAdmin'],
    })
    const teacher = await createUserVerified(payload, {
      email: `${MARK.toLowerCase()}retire-teacher-${group}@example.com`,
      password: 'test1234',
      name: `${MARK}Teacher`,
      assignments: [{ subjectGrade, role: 'editor' }],
    })
    const makeOfficial = (version: number) =>
      payload.update({
        collection: 'lesson-plans',
        id,
        data: { officialVersion: version },
        overrideAccess: false,
        user: admin,
        select: {},
      })
    const beforeVersions = ['1.0.0']
    let previousOfficial = originalOfficial
    if (!movesOfficial) {
      const saved = await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          ...rawToBundle(original),
          author: teacher.id,
          lessonPlan: id,
          subjectGrade,
          semver: '1.0.1',
          sourceVersion: originalOfficial,
        } as never,
      })
      await makeOfficial(saved.id)
      previousOfficial = saved.id
      beforeVersions.push('1.0.1')
    }
    const makeDeck = (lessonNumber: number) =>
      payload.create({
        collection: 'decks',
        data: {
          lessonPlan: id,
          subjectGrade,
          substrandId,
          lessonNumber,
          title: `${MARK}Presentation ${lessonNumber}`,
          importFingerprint: `presentation-${lessonNumber}`,
        },
      })
    const [removedDeck, keptDeck] = [await makeDeck(2), await makeDeck(3)]
    const pdf = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
    const file = await payload.create({
      collection: 'supporting-files',
      data: { lessonPlan: id, lessonNumber: 2, title: `${MARK}Quick check`, kind: 'quick-check' },
      file: { name: 'quick-check.pdf', mimetype: 'application/pdf', data: pdf, size: pdf.length },
      context: { importingSupportingFiles: true },
      overrideAccess: true,
    })
    const revised = {
      ...original,
      LESSONS: [original.LESSONS[0], { ...original.LESSONS[2], number: 2 }],
    }
    const upload = await readAresUpload([
      new File([JSON.stringify(revised)], 'revised.json'),
      ...(movesOfficial
        ? [
            new File([new Uint8Array(pdf)], `${original.META.filePrefix}_L2_QuickCheck.pdf`),
            new File(
              [
                JSON.stringify({
                  quizSchemaVersion: '1.0.0',
                  meta: {
                    unitId: original.META.unitId,
                    subject: `${MARK}Biology`,
                    grade: GRADE,
                    substrandId,
                    substrandName: `${MARK}${substrandId} name`,
                    filePrefix: original.META.filePrefix,
                  },
                  lessons: revised.LESSONS.map(({ lessonId, number, title }) => ({
                    lessonId,
                    number,
                    title,
                  })),
                }),
              ],
              `${original.META.filePrefix}_quiz.json`,
            ),
          ]
        : []),
    ])
    const choices: UploadChoices = {
      destinations: {},
      replaceAll: true,
      replace: [],
      planUpdate: 'replace',
    }
    const req = await createLocalReq({ user: admin }, payload)
    const check = () => checkAresUpload(req, upload.inputs, upload.digest, choices)
    const checked = await check()
    const [row, nextFile] = checked.report.rows
    if (!movesOfficial) {
      expect(row.detail).toContain(
        "A teacher's version is Official, so this comes in as version 2.0.0 for the subject-grade administrator.",
      )
      expect(checked.report.planUpdateCheckTokens).toBeUndefined()
    }
    const when = movesOfficial ? '' : ' when a version without this lesson becomes Official'
    expect(row).toMatchObject({ status: 'replace', individual: true, retirement: true })
    expect(row.warnings).toContain(
      `This release retires Lesson 2, Lesson B (${lessonIds[1]}). Its presentation and 1 supporting file will be hidden${when}.`,
    )
    if (movesOfficial) expect(nextFile).toMatchObject({ status: 'new', requires: [row.id] })
    expect(selectedRows(checked.report.rows, choices).size).toBe(0)
    expect(
      (await checkPlanUpload({ payload }, [item('revised.json', revised)])).official[0]?.retirement,
    ).toBeDefined()
    const removedDocuments = async () =>
      (await readRemovedDocuments(payload, admin)).filter(({ planId }) => planId === id)
    expect(await versionsOf(id)).toEqual(beforeVersions)
    expect(await officialOf(id)).toBe(previousOfficial)
    expect(await removedDocuments()).toEqual([])

    choices.replace = [row.id]
    const teacherReq = await createLocalReq({ user: teacher }, payload)
    const form = new FormData()
    form.set('action', 'import')
    form.set('choices', JSON.stringify(choices))
    teacherReq.formData = async () => form
    await expect(uploadAresFilesEndpoint.handler(teacherReq)).rejects.toMatchObject({
      status: 403,
    })
    expect(await versionsOf(id)).toEqual(beforeVersions)

    await commitAresUpload(checked, selectedRows(checked.report.rows, choices), check)
    const incomingNumber = movesOfficial ? '1.0.0' : '2.0.0'
    expect(await versionsOf(id)).toEqual([...beforeVersions, incomingNumber])
    const readVersion = (id: number) =>
      payload.findByID({
        collection: 'lesson-bundle-versions',
        id,
        depth: 0,
      })
    const previous = await readVersion(previousOfficial)
    const readDeck = (id: number) => payload.findByID({ collection: 'decks', id, depth: 0 })
    const readTeacherFile = () =>
      payload.findByID({
        collection: 'supporting-files',
        id: file.id,
        depth: 0,
        user: teacher,
        overrideAccess: false,
        disableErrors: true,
      })
    if (!movesOfficial) {
      expect(await officialOf(id)).toBe(previousOfficial)
      expect(await removedDocuments()).toEqual([])
      const toPromote = (
        await payload.find({
          collection: 'lesson-bundle-versions',
          where: { lessonPlan: { equals: id }, semver: { equals: '2.0.0' } },
          depth: 0,
        })
      ).docs[0]
      const attachedDeck = await readDeck(removedDeck.id)
      const attachedFile = (await readTeacherFile())!
      expect(deckOnPlanVersion(attachedDeck, previous)?.lessonNumber).toBe(2)
      expect(attachedLessonNumber(attachedFile, previous)).toBe(2)
      expect(deckOnPlanVersion(attachedDeck, toPromote)).toBeNull()
      expect(attachedLessonNumber(attachedFile, toPromote)).toBeNull()
      expect(deckOnPlanVersion(await readDeck(keptDeck.id), previous)?.lessonNumber).toBe(3)
      // Making a retained version with the retired lesson Official keeps its files in place.
      await makeOfficial(originalOfficial)
      expect(await removedDocuments()).toEqual([])
      expect((await readTeacherFile())?.lessonNumber).toBe(2)
      await makeOfficial(previousOfficial)
      await makeOfficial(toPromote.id)
    }
    const current = await readVersion((await officialOf(id))!)
    expect(current.lessons?.map(({ lessonId }) => lessonId)).toEqual([lessonIds[0], lessonIds[2]])
    expect(deckOnPlanVersion(await readDeck(removedDeck.id), previous)).toBeNull()
    expect(deckOnPlanVersion(await readDeck(removedDeck.id), current)).toBeNull()
    expect(deckOnPlanVersion(await readDeck(keptDeck.id), current)?.lessonNumber).toBe(2)
    expect(deckOnPlanVersion(await readDeck(keptDeck.id), previous)?.lessonNumber).toBe(3)
    expect(
      (
        await payload.find({
          collection: 'supporting-files',
          where: { lessonPlan: { equals: id }, lessonNumber: { equals: 2 } },
          depth: 0,
        })
      ).docs,
    ).toEqual(movesOfficial ? [expect.objectContaining({ lessonKey: `ares:${lessonIds[2]}` })] : [])
    expect(await readTeacherFile()).toBeNull()
    expect(await removedDocuments()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: removedDeck.id, collection: 'decks', lessonRemoved: true }),
        expect.objectContaining({
          id: file.id,
          collection: 'supporting-files',
          lessonRemoved: true,
        }),
      ]),
    )
    const plan = await payload.findByID({ collection: 'lesson-plans', id, depth: 0 })
    expect(plan.aresUnitId).toBe(original.META.unitId)
    expect(plan.aresLessons?.map(({ lessonId, retired }) => [lessonId, retired])).toEqual([
      [lessonIds[0], false],
      [lessonIds[1], true],
      [lessonIds[2], false],
    ])
    const repeated = await checkPlanUpload({ payload }, [initialFile])
    if (movesOfficial) {
      expect(repeated.official[0]?.reason).toMatch(
        /^This is the plan that was replaced on .+\. Nothing was imported\.$/,
      )
    } else {
      expect(repeated.official).toMatchObject([{ decision: 'alreadyHere' }])
    }
    const renamed = {
      ...original,
      LESSONS: original.LESSONS.map((lesson) => ({ ...lesson, title: `New ${lesson.title}` })),
    }
    const rejected = await checkPlanUpload({ payload }, [item('renamed.json', renamed)])
    expect(rejected.base.rejected[0].error).toContain(`${lessonIds[1]} was retired in this unit`)
    const revived = await checkPlanUpload({ payload }, [
      { ...initialFile, release: { id: 'revival', date: '2026-12-08' } },
    ])
    if (movesOfficial) {
      expect(revived.official[0]?.reason).toBe(repeated.official[0]?.reason)
    } else {
      expect(revived.base.rejected[0].error).toContain(`${lessonIds[1]} was retired in this unit`)
    }
    expect(await versionsOf(id)).toEqual([...beforeVersions, incomingNumber])
  })

  it('the atomic CLI binds R2 IDs to identical saved content and refuses conflicting changes', async () => {
    const legacy = rawBundle('97.r2', 'CLI identity')
    const [created] = await ingestItems(payload, [item('legacy.json', legacy)])
    const official = await officialOf(created.id)
    const identity = {
      ...legacy,
      schemaVersion: '1.2.0',
      META: { ...(legacy.META as object), unitId: 'ARES-U-00000097' },
      LESSONS: (legacy.LESSONS as object[]).map((row) => ({ ...row, lessonId: 'ARES-L-00000097' })),
    }
    const [bound] = await ingestItems(payload, [item('r2.json', identity)])
    expect(bound).toMatchObject({ id: created.id, action: 'identified', semver: '1.0.0' })
    expect(await ingestItems(payload, [item('r2.json', identity)])).toEqual([])
    await expect(
      ingestItems(payload, [
        item('valid.json', rawBundle('97.r2-valid', 'Valid peer')),
        item('conflict.json', {
          ...identity,
          LESSONS: identity.LESSONS.map((row) => ({ ...row, lessonId: 'ARES-L-00000098' })),
        }),
      ]),
    ).rejects.toThrow('conflict.json: ARES ID conflict')
    expect(await officialOf(created.id)).toBe(official)
    expect(await versionsOf(created.id)).toEqual(['1.0.0'])
    expect(
      (
        await payload.count({
          collection: 'lesson-plans',
          where: { title: { equals: `${MARK}Valid peer` } },
        })
      ).totalDocs,
    ).toBe(0)
  })

  it('first command-line ingest creates a new plan at 1.0.0 Official without an uploader', async () => {
    const [r] = await ingestItems(payload, [item('a.json', rawBundle('97.1', 'First'))])
    expect(r.action).toBe('created')
    expect(r.semver).toBe('1.0.0')
    expect(r.official).toBe(true)
    expect(await officialOf(r.id)).not.toBeNull()
    expect(
      await payload.findByID({ collection: 'lesson-plans', id: r.id, depth: 0 }),
    ).toMatchObject({ officialChangeSource: 'upload', officialChangedBy: null })
  })

  it('a NEW plan pre-warms its Official artifacts (docx+pdf jobs enqueued in the ingest transaction)', async () => {
    const [r] = await ingestItems(payload, [item('pw.json', rawBundle('97.6', 'Prewarm'))])
    expect(r.action).toBe('created')
    const versionId = await officialOf(r.id)
    expect(versionId).not.toBeNull()
    expect(await enqueuedKindsFor(payload, versionId as number)).toEqual(new Set(['docx', 'pdf']))
  })

  it('re-upload of the same sub-strand attaches as 2.0.0, Not Official, Official pointer unmoved', async () => {
    const planId = (await ingestItems(payload, [item('b1.json', rawBundle('97.2', 'V1'))]))[0].id
    const officialBefore = await officialOf(planId)

    const [r2] = await ingestItems(payload, [item('b2.json', rawBundle('97.2', 'V2 revised'))])

    expect(r2.action).toBe('revised')
    expect(r2.id).toBe(planId) // same plan, not a duplicate
    expect(r2.semver).toBe('2.0.0')
    expect(r2.official).toBe(false)
    expect(await versionsOf(planId)).toEqual(['1.0.0', '2.0.0']) // old version retained
    expect(await officialOf(planId)).toBe(officialBefore) // pointer NOT moved

    // A third upload majors again.
    const [r3] = await ingestItems(payload, [item('b3.json', rawBundle('97.2', 'V3'))])
    expect(r3.semver).toBe('3.0.0')
    expect(await officialOf(planId)).toBe(officialBefore) // still unmoved
  })

  it.each(['atomic CLI', 'confirmed upload'] as const)(
    'loads ancestry once for a multi-plan revision through %s',
    async (entry) => {
      const prefix = entry === 'atomic CLI' ? '97.211' : '97.212'
      const raws = [rawBundle(`${prefix}.a`, 'Batch A'), rawBundle(`${prefix}.b`, 'Batch B')]
      const plans = await ingestItems(
        payload,
        raws.map((raw, i) => item(`batch-${i}.json`, raw)),
      )
      const firstIds = await Promise.all(plans.map((plan) => officialOf(plan.id)))
      await ingestItems(payload, [item('batch-a-second.json', raws[0])])
      const second = (
        await payload.find({
          collection: 'lesson-bundle-versions',
          where: {
            and: [{ lessonPlan: { equals: plans[0].id } }, { semver: { equals: '2.0.0' } }],
          },
          depth: 0,
        })
      ).docs[0]
      const predecessors = [second.id, firstIds[1]!]
      for (const [i, plan] of plans.entries()) {
        await payload.create({
          collection: 'lesson-bundle-versions',
          data: {
            ...rawToBundle(raws[i] as never),
            lessonPlan: plan.id,
            subjectGrade: plan.subjectGrade,
            semver: i === 0 ? '2.0.9' : '1.0.9',
            sourceVersion: predecessors[i],
          } as never,
        })
      }
      const incoming = raws.map((raw, i) => {
        const changed = structuredClone(raw)
        ;(changed.LESSONS as Record<string, unknown>[])[0].overview = 'New release prose'
        return item(`batch-${i}.json`, changed)
      })
      const find = payload.find.bind(payload)
      const ancestryReads: { transactionID: unknown; user: unknown }[] = []
      const spy = vi.spyOn(payload, 'find').mockImplementation(((
        args: Parameters<Payload['find']>[0],
      ) => {
        if (
          args.collection === 'lesson-bundle-versions' &&
          args.select &&
          'author' in args.select &&
          'sourceVersion' in args.select &&
          'mergedFrom' in args.select &&
          'meta' in args.select
        ) {
          ancestryReads.push({ transactionID: args.req?.transactionID, user: args.req?.user })
        }
        return find(args)
      }) as typeof payload.find)
      try {
        const results =
          entry === 'atomic CLI'
            ? await ingestItems(payload, incoming)
            : await (async () => {
                const preview = await checkPlanUpload({ payload }, incoming)
                expect(confirmationRequired(preview.official, undefined)).toBe(true)
                expect(ancestryReads).toHaveLength(0)
                return (
                  await writePrepared(payload, preview.prepared, {
                    confirmOfficial: planCheckToken(preview),
                  })
                ).bundles
              })()
        expect(results.map((r) => [r.id, r.semver, r.official])).toEqual([
          [plans[0].id, '3.0.0', entry === 'confirmed upload'],
          [plans[1].id, '2.0.0', entry === 'confirmed upload'],
        ])
        if (entry === 'confirmed upload') {
          // Repeating the upload skips both plans and must not add an ancestry read.
          const repeated = await writePlanFixture(payload, incoming)
          expect(repeated.official.map(({ decision }) => decision)).toEqual([
            'alreadyHere',
            'alreadyHere',
          ])
          expect(repeated.bundles).toEqual([])
        }
        for (const [i, result] of results.entries()) {
          const version = (
            await payload.find({
              collection: 'lesson-bundle-versions',
              where: {
                and: [{ lessonPlan: { equals: result.id } }, { semver: { equals: result.semver } }],
              },
              depth: 0,
            })
          ).docs[0]
          expect(relId(version.sourceVersion)).toBe(predecessors[i])
          expect(version.lineage).toEqual(i === 0 ? [firstIds[0], second.id] : [firstIds[1]])
          expect(await officialOf(result.id)).toBe(
            entry === 'confirmed upload' ? version.id : firstIds[i],
          )
        }
        expect(ancestryReads).toHaveLength(1)
        expect(ancestryReads[0].transactionID).toBeDefined()
        expect(ancestryReads[0].user).toBeNull()
      } finally {
        spy.mockRestore()
      }
    },
  )

  it('links releases past teacher patches and combines teacher prose with new release resources', async () => {
    const raw = rawBundle('97.201', 'Release ancestry')
    const [{ id: planId }] = await ingestItems(payload, [item('release1.json', raw)])
    const firstId = (await officialOf(planId))!
    const first = await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: firstId,
      depth: 0,
    })
    const teacher = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(raw as never),
        lessonPlan: planId,
        subjectGrade: relId(first.subjectGrade),
        semver: '1.0.9',
        sourceVersion: firstId,
        lessons: asRows(rawToBundle(raw as never).lessons).map((l) => ({
          ...l,
          teacherReflection: 'Teacher reflection.',
        })),
      } as never,
    })
    const nextRaw = structuredClone(raw)
    const lesson = (nextRaw.LESSONS as Record<string, unknown>[])[0]
    ;(lesson.slo as Record<string, string>).purpose = 'Updated release purpose.'
    ;(lesson.resourceLinks as Record<string, Record<string, unknown>>).predict.fallback_search_url =
      'http://ares.local/modules/new-release'
    await ingestItems(payload, [item('release2.json', nextRaw)])
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { and: [{ lessonPlan: { equals: planId } }, { semver: { equals: '2.0.0' } }] },
      depth: 0,
    })
    const next = docs[0]
    expect(relId(next.sourceVersion)).toBe(firstId)
    expect(next.lineage).toEqual([firstId])
    expect(await officialOf(planId)).toBe(firstId)
    // Real lookup with access, not a manually supplied engine base.
    const user = await createUserVerified(payload, {
      name: `${MARK}Release reader`,
      email: `${MARK}release-reader@example.com`,
      password: 'ReleaseReader-Str0ng!',
      roles: ['siteAdmin'],
    })
    const base = await findCommonAncestor({ payload } as PayloadRequest, user, teacher, next)
    expect(base?.id).toBe(firstId)
    const combined = planCombine({ a: teacher, b: next, base })
    expect(combined).toMatchObject({ ok: true, ancestry: 'three-way', start: 'b', conflicts: [] })
    if (!combined.ok) throw new Error(JSON.stringify(combined))
    const applied = applyCapture(next as unknown as Record<string, unknown>, combined.overlay)
      .doc as unknown as typeof next
    expect(applied.lessons![0].teacherReflection).toBe('Teacher reflection.')
    expect(applied.lessons![0].slo!.purpose).toBe('Updated release purpose.')
    expect(applied.lessons![0].resourceLinks).toEqual(next.lessons![0].resourceLinks)
    // A teacher patch on the new release must not become the next ingest's predecessor.
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(nextRaw as never),
        lessonPlan: planId,
        subjectGrade: relId(first.subjectGrade),
        semver: '2.0.1',
        sourceVersion: next.id,
      } as never,
    })
    const skipped = await writePlanFixture(payload, [item('unchanged.json', nextRaw)])
    expect(skipped.official).toMatchObject([{ decision: 'alreadyHere' }])
    expect(skipped.bundles).toHaveLength(0)
    await ingestItems(payload, [item('release3.json', nextRaw)])
    const third = (
      await payload.find({
        collection: 'lesson-bundle-versions',
        where: {
          and: [{ lessonPlan: { equals: planId } }, { semver: { equals: '3.0.0' } }],
        },
        depth: 0,
      })
    ).docs[0]
    expect(relId(third.sourceVersion)).toBe(next.id)
    expect(third.lineage).toEqual([firstId, next.id])
    expect(await officialOf(planId)).toBe(firstId)
    await deleteUserFixture(payload, user.id)
  })

  it('the real migration repairs legacy releases and teacher descendants without changing snapshots', async () => {
    const raw = rawBundle('97.202', 'Legacy ancestry')
    const [{ id: planId }] = await ingestItems(payload, [item('legacy1.json', raw)])
    const first = (await officialOf(planId))!
    await ingestItems(payload, [item('legacy2.json', raw)])
    const second = (
      await payload.find({
        collection: 'lesson-bundle-versions',
        where: {
          and: [{ lessonPlan: { equals: planId } }, { semver: { equals: '2.0.0' } }],
        },
        depth: 0,
      })
    ).docs[0]
    const teacher = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(raw as never),
        lessonPlan: planId,
        subjectGrade: relId(second.subjectGrade),
        semver: '2.0.1',
        sourceVersion: second.id,
      } as never,
    })
    // Simulate the pre-change database: unlinked second release, descendant retaining a deleted id.
    const db = drizzleOf(payload)
    await db.execute(
      sql`UPDATE lesson_bundle_versions SET source_version_id = NULL WHERE id = ${second.id}`,
    )
    await db.execute(
      sql`DELETE FROM lesson_bundle_versions_numbers WHERE parent_id IN (${second.id}, ${teacher.id}) AND path = 'lineage'`,
    )
    await db.execute(sql`INSERT INTO lesson_bundle_versions_numbers (number, "order", parent_id, path)
      VALUES (${second.id}, 1, ${teacher.id}, 'lineage'), (999999, 2, ${teacher.id}, 'lineage')`)
    const read = (id: number) =>
      payload.findByID({ collection: 'lesson-bundle-versions', id, depth: 0 })
    const before = await read(teacher.id)
    const releaseBefore = await read(second.id)
    const args = { db, payload } as unknown as Parameters<typeof backfillReleases>[0]
    await backfillReleases(args)
    expect(relId((await read(second.id)).sourceVersion)).toBe(first)
    const after = await read(teacher.id)
    expect(after.lineage).toEqual([first, second.id, 999999])
    expect({ ...after, lineage: null }).toEqual({ ...before, lineage: null })
    expect(await officialOf(planId)).toBe(first)
    const releaseAfter = await read(second.id)
    expect({ ...releaseAfter, sourceVersion: null, lineage: null }).toEqual({
      ...releaseBefore,
      sourceVersion: null,
      lineage: null,
    })
    await backfillReleases(args)
    expect(await read(second.id)).toEqual(releaseAfter)
    expect(await read(teacher.id)).toEqual(after)
    // Batch rollback must succeed without erasing provenance subsequent saves may depend on.
    await expect(retainReleaseAncestry()).resolves.toBeUndefined()
    expect(await read(second.id)).toEqual(releaseAfter)
    expect(await read(teacher.id)).toEqual(after)
    expect(await officialOf(planId)).toBe(first)
  })

  it('does not re-import the latest ARES release after a teacher changes its prose', async () => {
    const raw = rawBundle('97.301', 'Repeat behind teacher save')
    const [plan] = await ingestItems(payload, [item('release.json', raw)])
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(raw as never),
        lessonPlan: plan.id,
        subjectGrade: plan.subjectGrade,
        semver: '1.0.1',
        lessons: asRows(rawToBundle(raw as never).lessons).map((l) => ({
          ...l,
          teacherReflection: 'My notes',
        })),
      } as never,
    })
    const report = await writePlanFixture(payload, [item('release.json', raw)])
    expect(report.bundles).toEqual([])
    expect(report.official).toMatchObject([{ decision: 'alreadyHere' }])
    expect(await versionsOf(plan.id)).toEqual(['1.0.0', '1.0.1'])
  })

  it('a teacher save with matching incoming prose cannot suppress an ARES release', async () => {
    const raw = rawBundle('97.302', 'Teacher coincidence')
    const [plan] = await ingestItems(payload, [item('release.json', raw)])
    const changed = structuredClone(raw)
    ;(changed.LESSONS as Record<string, unknown>[])[0].overview = 'New release prose'
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(changed as never),
        lessonPlan: plan.id,
        subjectGrade: plan.subjectGrade,
        semver: '1.0.1',
      } as never,
    })
    const report = await checkPlanUpload({ payload }, [item('release.json', changed)])
    // Preview is read-only, but must identify a release awaiting confirmation, not skip the file.
    expect(report.official).toMatchObject([{ decision: 'new' }])
  })

  it('a batch with two files for the SAME sub-strand fails pre-flight (writes nothing)', async () => {
    await expect(
      ingestItems(payload, [
        item('dup1.json', rawBundle('97.3', 'D1')),
        item('dup2.json', rawBundle('97.3', 'D2')),
      ]),
    ).rejects.toThrow(/duplicate/i)
    // Nothing was written for 97.3.
    const { totalDocs } = await payload.count({
      collection: 'lesson-bundle-versions',
      where: { 'meta.substrand_id': { equals: '97.3' } },
      overrideAccess: true,
    })
    expect(totalDocs).toBe(0)
  })

  it('a PADDED sub-strand id still matches its own re-upload (audit F-C40-001)', async () => {
    // The lookup key is trimmed while META is stored losslessly, so an exact-equality query never
    // found the padded record and every re-upload made a duplicate plan.
    const first = (await ingestItems(payload, [item('p1.json', rawBundle(' 97.11 ', 'Pad V1'))]))[0]
    const [again] = await ingestItems(payload, [item('p2.json', rawBundle(' 97.11 ', 'Pad V2'))])
    expect(again.action).toBe('revised')
    expect(again.id).toBe(first.id)
    expect(again.semver).toBe('2.0.0')
    // …and the trimmed spelling is the same identity.
    const [plain] = await ingestItems(payload, [item('p3.json', rawBundle('97.11', 'Pad V3'))])
    expect(plain.id).toBe(first.id)
  })

  it('a sub-strand id that merely CONTAINS another is a different plan', async () => {
    const short = (await ingestItems(payload, [item('c1.json', rawBundle('97.12', 'Short'))]))[0]
    const long = (await ingestItems(payload, [item('c2.json', rawBundle('97.123', 'Long'))]))[0]
    expect(long.action).toBe('created')
    expect(long.id).not.toBe(short.id)
  })

  it('empty substrand_id always creates a new plan (cannot dedupe)', async () => {
    const a = (await ingestItems(payload, [item('e1.json', rawBundle('', 'No id one'))]))[0]
    const b = (await ingestItems(payload, [item('e2.json', rawBundle('', 'No id two'))]))[0]
    expect(a.action).toBe('created')
    expect(b.action).toBe('created')
    expect(a.id).not.toBe(b.id) // two distinct plans, no false match
  })

  it('ambiguous match (two plans share a sub-strand) fails pre-flight', async () => {
    // Force the legacy-duplicate state directly: two plans, same (subjectGrade, substrand_id).
    const { docs: sgs } = await payload.find({
      collection: 'subject-grades',
      // Scoped to this suite's subject: an in-range grade is not unique in a shared database.
      where: { and: [{ subject: { equals: subjectId } }, { grade: { equals: GRADE } }] },
      overrideAccess: true,
      limit: 1,
    })
    const sgId = sgs[0].id
    for (const t of ['dupA', 'dupB']) {
      const plan = await payload.create({
        collection: 'lesson-plans',
        data: { title: `${MARK}${t}`, subjectGrade: sgId },
        overrideAccess: true,
      })
      await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          lessonPlan: plan.id,
          subjectGrade: sgId,
          semver: '1.0.0',
          title: `${MARK}${t} v1`,
          meta: { subject: `${MARK}Biology`, grade: GRADE, substrand_id: '97.9' },
          // A direct Local-API create bypasses ingest, so apply its external-map → child-rows
          // conversion; the generatable hook validates the stored five-row form.
          lessons: rawToBundle(rawBundle('97.9', 't') as never).lessons,
        } as never,
        overrideAccess: true,
      })
    }
    await expect(
      ingestItems(payload, [item('ambig.json', rawBundle('97.9', 'Ambiguous'))]),
    ).rejects.toThrow(/matches 2 existing/i)
  })
})

/**
 * ARES contract R1 (schemaVersion 1.1.0, 2026-11-26): rubric rows gain `belowExpectations`. Both versions
 * are accepted during upstream's transition; a plan stored under 1.0.0 keeps three levels, and its 1.1.0
 * re-release arrives as an ordinary new major release carrying the fourth level.
 */
describe('contract R0 and R1 side by side', () => {
  const withRubric = (
    raw: Record<string, unknown>,
    version: string,
    row: Record<string, string>,
  ) => ({
    ...raw,
    schemaVersion: version,
    FINAL_EXPLANATION: {
      subjectLabel: 'Biology',
      instructions: 'Explain.',
      sections: [{ title: 'S', prompt: 'P', exemplar: 'E' }],
      rubric: [row],
    },
  })
  const row3 = { criterion: 'Clarity', excellent: '4', proficient: '3', developing: '2' }
  const rubricOf = async (versionId: number) =>
    (
      (await payload.findByID({
        collection: 'lesson-bundle-versions',
        id: versionId,
        depth: 0,
        overrideAccess: true,
      })) as { finalExplanation?: { rubric?: Record<string, unknown>[] } }
    ).finalExplanation?.rubric ?? []

  it('stores a 1.0.0 plan with three levels, then its 1.1.0 release with the fourth', async () => {
    const [r0] = await ingestItems(payload, [
      item('r0.json', withRubric(rawBundle('97.40', 'Rubric'), '1.0.0', row3)),
    ])
    expect(r0.semver).toBe('1.0.0')
    const v1 = (await officialOf(r0.id)) as number
    expect((await rubricOf(v1))[0]?.belowExpectations ?? null).toBeNull()

    const [r1] = await ingestItems(payload, [
      item(
        'r1.json',
        withRubric(rawBundle('97.40', 'Rubric'), '1.1.0', { ...row3, belowExpectations: '1' }),
      ),
    ])
    expect(r1.id).toBe(r0.id)
    expect(r1.semver).toBe('2.0.0')
    const { docs } = await payload.find({
      collection: 'lesson-bundle-versions',
      where: { lessonPlan: { equals: r0.id }, semver: { equals: '2.0.0' } },
      depth: 0,
      overrideAccess: true,
    })
    expect((await rubricOf(docs[0]!.id))[0]?.belowExpectations).toBe('1')
  })

  it('rejects a 1.1.0 file whose rubric rows lack the fourth level', async () => {
    await expect(
      ingestItems(payload, [
        item('bad.json', withRubric(rawBundle('97.41', 'Bad'), '1.1.0', row3)),
      ]),
    ).rejects.toThrow(/belowExpectations: required field missing/)
  })
})

describe('partial web ingest', () => {
  it('re-uploading a corrected batch skips previous imports and then becomes a successful no-op', async () => {
    const first = rawBundle('97.90', 'Unchanged first')
    const links = (first.LESSONS as { resourceLinks: Record<string, unknown> }[])[0].resourceLinks
    ;(links.predict as Record<string, unknown>).video = null
    const last = rawBundle('97.91', 'Unchanged last')
    const fixed = rawBundle('97.92', 'Fixed file')
    const initial = await writePlanFixture(payload, [
      item('first.json', first),
      item('fixed.json', {}),
      item('last.json', last),
    ])
    expect(initial.bundles).toHaveLength(2)
    expect(initial.base.rejected).toHaveLength(1)
    const files = [item('first.json', first), item('fixed.json', fixed), item('last.json', last)]
    const corrected = await writePlanFixture(payload, files)
    expect(corrected.bundles.map((r) => r.file)).toEqual(['fixed.json'])
    expect(corrected.base.rejected).toEqual([])
    expect(corrected.official).toMatchObject([
      {
        file: 'first.json',
        decision: 'alreadyHere',
        reason: 'You already have this exact plan (version 1.0.0). Nothing changes.',
      },
      {
        file: 'last.json',
        decision: 'alreadyHere',
        reason: 'You already have this exact plan (version 1.0.0). Nothing changes.',
      },
    ])
    const before = await payload.count({ collection: 'lesson-bundle-versions' })
    const repeated = await writePlanFixture(payload, files)
    expect(repeated.bundles).toEqual([])
    expect(repeated.base.rejected).toEqual([])
    expect(repeated.official.map(({ decision }) => decision)).toEqual(Array(3).fill('alreadyHere'))
    expect(await payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
    for (const result of [...initial.bundles, ...corrected.bundles]) {
      expect(await versionsOf(result.id)).toEqual(['1.0.0'])
    }
  })

  it('allocates beyond teacher versions without using them for duplicate detection, and retains dev CLI revisions', async () => {
    const original = rawBundle('97.93', 'Latest version')
    const [plan] = await ingestItems(payload, [item('latest.json', original)])
    // Include 2.0.0 so a lexical sort would incorrectly choose it over 10.0.0.
    await ingestItems(payload, [item('latest.json', original)])
    const changed = rawBundle('97.93', 'Latest version')
    ;(changed.LESSONS as Record<string, unknown>[])[0].overview = 'Changed prose'
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(changed as never),
        lessonPlan: plan.id,
        subjectGrade: plan.subjectGrade,
        semver: '10.0.0',
      } as never,
    })
    const same = await checkPlanUpload({ payload }, [item('latest.json', changed)])
    expect(confirmationRequired(same.official, undefined)).toBe(true)
    const confirmed = await writePrepared(payload, same.prepared, {
      confirmOfficial: planCheckToken(same),
    })
    expect(confirmed.bundles[0].semver).toBe('11.0.0')
    const preview = await checkPlanUpload({ payload }, [item('latest.json', original)])
    expect(preview.official[0]?.olderContent).toBe('2.0.0')
    const revision = await writePrepared(payload, preview.prepared, {
      confirmOfficial: planCheckToken(preview),
    })
    expect(revision.bundles[0]).toMatchObject({
      action: 'revised',
      semver: '12.0.0',
      official: true,
    })
    const [cli] = await ingestItems(payload, [item('latest.json', original)])
    expect(cli.semver).toBe('13.0.0')
    expect(await versionsOf(plan.id)).toEqual([
      '1.0.0',
      '2.0.0',
      '10.0.0',
      '11.0.0',
      '12.0.0',
      '13.0.0',
    ])
    const official = await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: (await officialOf(plan.id))!,
    })
    expect(official.semver).toBe('12.0.0')
  })

  it('serializes concurrent identical web imports without making an extra version', async () => {
    const raw = rawBundle('97.94', 'Concurrent same file')
    const reports = await Promise.all([
      writePlanFixture(payload, [item('same.json', raw)]),
      writePlanFixture(payload, [item('same.json', raw)]),
    ])
    const imported = reports.flatMap((r) => r.bundles)
    expect(imported).toHaveLength(1)
    expect(await versionsOf(imported[0].id)).toEqual(['1.0.0'])
  })

  it('imports all valid files around parse, contract and taxonomy failures', async () => {
    const noTaxonomy = rawBundle('97.81', 'Unknown subject')
    ;(noTaxonomy.META as Record<string, unknown>).subject = 'Missing subject for ZIP test'
    const noGrade = rawBundle('97.86', 'Missing grade')
    ;(noGrade.META as Record<string, unknown>).grade = GRADE + 1
    const drift = rawBundle('97.82', 'Contract failure')
    drift.schemaVersion = 'invalid'
    const files = [
      item('zip/first.json', rawBundle('97.80', 'First valid')),
      {
        name: 'zip/broken.json',
        extract: () => {
          throw new Error('Malformed JSON')
        },
      },
      item('zip/taxonomy.json', noTaxonomy),
      item('zip/grade.json', noGrade),
      item('zip/contract.json', drift),
      item('zip/last.json', rawBundle('97.83', 'Last valid')),
    ]
    // Missing taxonomy (SPEC §7, amended 2026-10-21): the first round asks and writes nothing,
    // listing both missing items beside the other rejections.
    const before = await payload.count({ collection: 'lesson-bundle-versions' })
    const asked = await checkPlanUpload({ payload }, files)
    expect(asked.base.missing.map((m) => [m.subject, m.grade, m.newSubject, m.files])).toEqual([
      ['Missing subject for ZIP test', GRADE, true, ['zip/taxonomy.json']],
      [`${MARK}Biology`, GRADE + 1, false, ['zip/grade.json']],
    ])
    expect(await payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)

    // Declining both imports the valid files and rejects the two that needed taxonomy.
    const result = await writePlanFixture(payload, files, [])
    expect(result.bundles.map((r) => r.file)).toEqual(['zip/first.json', 'zip/last.json'])
    expect(result.created).toEqual([])
    expect(result.base.rejected.map((r) => r.file)).toEqual([
      'zip/broken.json',
      'zip/contract.json',
      'zip/taxonomy.json',
      'zip/grade.json',
    ])
    expect(result.base.rejected.find((r) => r.file === 'zip/grade.json')?.error).toBe(
      `Not created: you chose not to create ${MARK}Biology — Grade ${GRADE + 1}.`,
    )
    for (const r of result.bundles) expect(await versionsOf(r.id)).toEqual(['1.0.0'])
  })

  it('rejects all files sharing an identity and imports unrelated files', async () => {
    const result = await writePlanFixture(payload, [
      item('a.json', rawBundle('97.84', 'Duplicate A')),
      item('b.json', rawBundle('97.84', 'Duplicate B')),
      item('c.json', rawBundle('97.84', 'Duplicate C')),
      item('good.json', rawBundle('97.85', 'Independent')),
    ])
    expect(result.bundles.map((r) => r.file)).toEqual(['good.json'])
    expect(result.base.rejected.map((r) => r.file).sort()).toEqual(['a.json', 'b.json', 'c.json'])
  })

  it('aborts before writing when a database lookup fails after another valid file', async () => {
    const before = await payload.count({ collection: 'lesson-bundle-versions' })
    const original = payload.find.bind(payload)
    const lookup = vi
      .spyOn(payload, 'find')
      .mockImplementationOnce(original) // Subject
      .mockImplementationOnce(original) // Subject-grade
      .mockImplementationOnce(original) // First file's plan lookup
      .mockRejectedValueOnce(new Error('Database lookup unavailable')) // Second file; taxonomy cached
    try {
      await expect(
        writePlanFixture(payload, [
          item('first.json', rawBundle('97.86', 'Prepared but not written')),
          item('second.json', rawBundle('97.87', 'Database failure')),
        ]),
      ).rejects.toThrow('Database lookup unavailable')
    } finally {
      lookup.mockRestore()
    }
    expect(await payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
  })

  it('reports all-invalid input without creating any versions', async () => {
    const before = await payload.count({ collection: 'lesson-bundle-versions' })
    const report = await writePlanFixture(payload, [item('bad.json', {})])
    expect(report.bundles).toEqual([])
    expect(report.base.rejected).toHaveLength(1)
    expect(await payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
  })
})

describe('ARES releases with locked confirmation', () => {
  const releaseItem = (id: string, text: string, releaseId: string, date: string): IngestItem => ({
    ...item('lesson.json', rawBundle(id, text)),
    setId: 'set',
    release: { id: releaseId, date },
  })
  const upload = async (files: IngestItem[], uploaderId?: number) => {
    const checked = await checkPlanUpload({ payload }, files)
    const confirmOfficial = confirmationRequired(checked.official)
      ? planCheckToken(checked)
      : undefined
    const written = checked.prepared.length
      ? await writePrepared(payload, checked.prepared, { confirmOfficial, uploaderId })
      : { bundles: [], created: [] }
    return { ...checked, ...written }
  }
  const plan = (id: number) => payload.findByID({ collection: 'lesson-plans', id, depth: 0 })
  it('records the uploader for a new plan', async () => {
    const uploader = await createUserVerified(payload, {
      name: `${MARK}Uploader attribution`,
      email: `${MARK.toLowerCase()}attribution@example.com`,
      password: 'test1234',
      roles: ['siteAdmin'],
    })
    const created = await upload(
      [releaseItem('97.upload-attribution', 'A', 'Nov', '2026-11-14')],
      uploader.id,
    )
    expect(created.bundles[0]).toMatchObject({ action: 'created', official: true })
    expect(relId((await plan(created.bundles[0].id)).officialChangedBy)).toBe(uploader.id)
  })
  it('records the uploader when an upload moves the Official', async () => {
    const first = await upload([releaseItem('97.upload-move', 'A', 'Nov', '2026-11-14')])
    const uploader = await createUserVerified(payload, {
      name: `${MARK}Moving uploader`,
      email: `${MARK.toLowerCase()}moving-uploader@example.com`,
      password: 'test1234',
      roles: ['siteAdmin'],
    })
    const moved = await upload(
      [releaseItem('97.upload-move', 'B', 'Dec', '2026-12-02')],
      uploader.id,
    )
    expect(moved.bundles[0]).toMatchObject({ outcome: 'officialMoved', official: true })
    expect(relId((await plan(first.bundles[0].id)).officialChangedBy)).toBe(uploader.id)
  })
  it.each(['replace', 'add-version'] as const)(
    'imports a third release with %s while keeping the teacher’s saved version intact',
    async (planUpdate) => {
      const replacing = planUpdate === 'replace'
      const key = replacing ? '97.replace-upload' : '97.add-upload'
      const firstFile = releaseItem(key, 'First plan', 'First', '2026-11-14')
      const { id, subjectGrade } = (await upload([firstFile])).bundles[0]
      const first = await officialOf(id)
      const oldFile = releaseItem(key, 'Second plan', 'Second', '2026-12-02')
      await upload([oldFile])
      const old = await plan(id)
      const teacher = await createUserVerified(payload, {
        email: `${MARK.toLowerCase()}${planUpdate}-teacher@example.com`,
        password: 'test1234',
        name: `${MARK}Teacher`,
        assignments: [{ subjectGrade, role: 'editor' }],
      })
      const saved = await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          ...rawToBundle(rawBundle(key, 'Teacher plan')),
          lessonPlan: id,
          subjectGrade,
          semver: '2.0.1',
          sourceVersion: relId(old.officialVersion),
          author: teacher.id,
        } as never,
      })
      const version = (id: number) =>
        payload.findByID({ collection: 'lesson-bundle-versions', id, depth: 0 })
      const beforeSave = await version(saved.id)
      const files = [releaseItem(key, 'Third plan', 'Third', '2026-12-12')]
      const ann = await createUserVerified(payload, {
        name: 'Ann',
        email: `${MARK}${planUpdate}-ann@example.com`,
        password: 'ReleaseAdmin-Str0ng!',
        roles: ['siteAdmin'],
      })
      const options = { planUpdate, uploaderId: ann.id }
      const preview = await checkPlanUpload({ payload }, files)
      const semver = replacing ? '1.0.0' : '3.0.0'
      expect(preview.official[0]).toMatchObject({ previousSemver: '2.0.0', savedVersions: 1 })
      const token = planCheckToken(preview, planUpdate)
      await expect(
        writePrepared(payload, preview.prepared, {
          confirmOfficial: token,
          planUpdate: replacing ? 'add-version' : 'replace',
        }),
      ).rejects.toThrow('The Official preview changed before writing.')
      expect(await plan(id)).toEqual(old)
      expect(await versionsOf(id)).toEqual(['1.0.0', '2.0.0', '2.0.1'])

      const done = await writePrepared(payload, preview.prepared, {
        ...options,
        confirmOfficial: token,
      })
      expect(done.bundles).toMatchObject([{ id, semver, official: true }])
      const after = await plan(id)
      const official = await version(relId(after.officialVersion)!)
      expect(after).toMatchObject({ id, uid: old.uid, round: replacing ? 2 : 1 })
      expect(after).toMatchObject({
        officialChangeSource: 'upload',
        officialChangedBy: ann.id,
        officialChangedFrom: relId(old.officialVersion),
      })
      expect(official).toMatchObject({ semver, aresReleaseId: 'Third', replacedAt: null })
      expect(relId(official.sourceVersion)).toBe(relId(old.officialVersion))
      expect(await enqueuedKindsFor(payload, official.id)).toEqual(new Set(['docx', 'pdf']))
      expect(await version(saved.id)).toEqual(beforeSave)
      const archived = await version(relId(old.officialVersion)!)
      if (replacing) {
        expect(archived.replacedAt).toBeTruthy()
        expect((await version(first!)).replacedAt).toBe(archived.replacedAt)
        const noReturn = [
          oldFile,
          { ...oldFile, release: undefined },
          { ...oldFile, release: { id: 'Renamed', date: '2026-12-13' } },
          releaseItem(key, 'Changed old content', 'Second', '2026-12-13'),
        ]
        for (const file of noReturn) {
          const result = await writePlanFixture(payload, [file])
          expect(result.bundles).toEqual([])
          expect(result.official[0]?.reason ?? result.refused[0]?.message).toMatch(
            /^This is the plan that was replaced on .+\. Nothing was imported\.$/,
          )
        }
        expect(await plan(id)).toEqual(after)
        expect(await versionsOf(id)).toHaveLength(4)
      } else {
        expect(archived.replacedAt).toBeNull()
        expect((await version(first!)).replacedAt).toBeNull()
      }
      await deleteUserFixture(payload, teacher.id)
      await deleteUserFixture(payload, ann.id)
      const afterDeletion = await plan(id)
      expect(afterDeletion).toMatchObject({
        officialChangeSource: 'upload',
        officialChangedBy: null,
        officialChangedAt: after.officialChangedAt,
      })
      expect(officialUpdateNotice(afterDeletion, official, [])?.uploaderId).toBeNull()
    },
  )
  it('January may restore November content, then an old stick cannot replace it', async () => {
    const nov = releaseItem('97.401', 'A', 'Nov', '2026-11-14')
    const first = await upload([nov])
    const id = first.bundles[0].id
    const originalOfficial = await officialOf(id)
    const initial = await plan(id)
    expect(initial.officialChangedAt).toBeTruthy()
    expect(initial.officialChangedFrom).toBeNull()
    await upload([releaseItem('97.401', 'B', 'Dec', '2026-12-02')])
    const secondOfficial = await officialOf(id)
    expect(secondOfficial).not.toBe(originalOfficial)
    const jan = releaseItem('97.401', 'A', 'Jan', '2027-01-01')
    const preview = await checkPlanUpload({ payload }, [jan])
    expect(preview.official?.[0]).toMatchObject({ willMove: true, olderContent: null })
    const imported = await writePrepared(payload, preview.prepared, {
      confirmOfficial: planCheckToken(preview),
    })
    expect(imported.bundles[0]).toMatchObject({ semver: '3.0.0', official: true })
    const after = await plan(id)
    expect(relId(after.officialChangedFrom)).toBe(secondOfficial)
    expect(after.officialChangedBy).toBeNull()
    const version = await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: (await officialOf(id))!,
      depth: 0,
    })
    expect(version).toMatchObject({ aresReleaseId: 'Jan', aresReleaseDate: '2027-01-01' })
    expect(await enqueuedKindsFor(payload, version.id)).toEqual(new Set(['docx', 'pdf']))
    const old = await upload([releaseItem('97.401', 'old', 'Oct', '2026-10-01')])
    expect(old.official).toMatchObject([{ decision: 'olderNotImported' }])
    expect(await plan(id)).toEqual(after)
    expect(await versionsOf(id)).toEqual(['1.0.0', '2.0.0', '3.0.0'])
    expect((await upload([jan])).official).toMatchObject([{ decision: 'alreadyHere' }])
  })
  it('a conflicting release id refuses its entire set, while unrelated sets still import', async () => {
    await upload([releaseItem('97.402', 'A', 'Nov', '2026-11-14')])
    const result = await upload([
      releaseItem('97.402', 'conflict', 'Nov', '2026-11-14'),
      releaseItem('97.403', 'peer', 'Nov', '2026-11-14'),
      {
        ...releaseItem('97.404', 'other set', 'Other', '2026-11-14'),
        name: 'other.json',
        setId: 'other',
      },
    ])
    expect(result.refused).toHaveLength(1)
    expect(result.bundles).toHaveLength(1)
    expect(result.bundles[0].file).toBe('other.json')
    expect(
      (
        await payload.count({
          collection: 'lesson-bundle-versions',
          where: { 'meta.substrand_id': { equals: '97.403' } },
        })
      ).totalDocs,
    ).toBe(0)
  })
  it('waits behind a teacher Official; a later administrator move records its actual time and author', async () => {
    const first = await upload([releaseItem('97.405', 'A', 'Nov', '2026-11-14')])
    const id = first.bundles[0].id
    const teacher = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(rawBundle('97.405', 'teacher') as never),
        lessonPlan: id,
        subjectGrade: first.bundles[0].subjectGrade,
        semver: '1.0.1',
      } as never,
    })
    await payload.update({ collection: 'lesson-plans', id, data: { officialVersion: teacher.id } })
    // Model an earlier upload whose post-commit uploader write was missed. The next upload adds a
    // version but keeps the existing Official, so it must not claim authorship of that older move.
    await drizzleOf(payload).execute(sql`
      UPDATE lesson_plans SET official_change_source = 'upload', official_changed_by_id = NULL
      WHERE id = ${id}`)
    const uploader = await createUserVerified(payload, {
      name: `${MARK}Second uploader`,
      email: `${MARK.toLowerCase()}second-uploader@example.com`,
      password: 'test1234',
      roles: ['siteAdmin'],
    })
    const next = await upload([releaseItem('97.405', 'B', 'Dec', '2026-12-02')], uploader.id)
    expect(next.bundles[0]).toMatchObject({ official: false, outcome: 'officialKept' })
    expect(await officialOf(id)).toBe(teacher.id)
    expect((await plan(id)).officialChangedBy).toBeNull()
    const newRelease = (
      await payload.find({
        collection: 'lesson-bundle-versions',
        where: { lessonPlan: { equals: id } },
        sort: '-id',
        depth: 0,
      })
    ).docs[0]
    const user = await createUserVerified(payload, {
      name: `${MARK}Release admin`,
      email: `${MARK}release-admin@example.com`,
      password: 'ReleaseAdmin-Str0ng!',
      roles: ['siteAdmin'],
    })
    await payload.update({
      collection: 'lesson-plans',
      id,
      data: { officialVersion: newRelease.id, officialChangeSource: 'upload' },
      user,
    })
    const stamped = await plan(id)
    expect(relId(stamped.officialChangedBy)).toBe(user.id)
    expect(stamped.officialChangeSource).toBe('manual')
    expect(officialUpdateNotice(stamped, newRelease, [])).toBeNull()
    expect(relId(stamped.officialChangedFrom)).toBe(teacher.id)
    expect(Date.parse(stamped.officialChangedAt!)).toBeGreaterThanOrEqual(
      Date.parse(newRelease.createdAt),
    )
    // A forged audit record is ignored even through the trusted API.
    await payload.update({
      collection: 'lesson-plans',
      id,
      data: {
        officialChangedAt: '2000-01-01T00:00:00Z',
        officialChangedBy: null,
        officialChangeSource: 'upload',
      },
    })
    expect(await plan(id)).toMatchObject({
      officialChangedAt: stamped.officialChangedAt,
      officialChangedBy: user.id,
      officialChangeSource: 'manual',
    })
    await deleteUserFixture(payload, user.id)
    expect(officialUpdateNotice(await plan(id), newRelease, [])).toBeNull()
  })
  it('rejects a stale token after an Official change and writes no release', async () => {
    const first = await upload([releaseItem('97.406', 'A', 'Nov', '2026-11-14')])
    const id = first.bundles[0].id
    const files = [releaseItem('97.406', 'B', 'Dec', '2026-12-02')]
    const options = { planUpdate: 'replace' as const }
    const preview = await checkPlanUpload({ payload }, files)
    const teacher = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(rawBundle('97.406', 'teacher') as never),
        lessonPlan: id,
        subjectGrade: first.bundles[0].subjectGrade,
        semver: '1.0.1',
      } as never,
    })
    await payload.update({ collection: 'lesson-plans', id, data: { officialVersion: teacher.id } })
    const token = planCheckToken(preview, options.planUpdate)
    const refreshed = await checkPlanUpload({ payload }, files)
    expect(planCheckToken(refreshed, options.planUpdate)).not.toBe(token)
    await expect(
      writePrepared(payload, refreshed.prepared, { ...options, confirmOfficial: token }),
    ).rejects.toThrow('The Official preview changed before writing.')
    expect(await versionsOf(id)).toEqual(['1.0.0', '1.0.1'])
  })
  it('rechecks after locks: a waiting preview cannot silently become an Official move', async () => {
    const first = await upload([releaseItem('97.407', 'A', 'Nov', '2026-11-14')])
    const id = first.bundles[0].id
    const release = await officialOf(id)
    const teacher = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(rawBundle('97.407', 'Teacher') as never),
        lessonPlan: id,
        subjectGrade: first.bundles[0].subjectGrade,
        semver: '1.0.1',
      } as never,
    })
    await payload.update({ collection: 'lesson-plans', id, data: { officialVersion: teacher.id } })
    const originalFind = payload.find.bind(payload)
    let changed = false
    const spy = vi.spyOn(payload, 'find').mockImplementation((async (args: {
      collection: string
      select?: Record<string, boolean>
      req?: Partial<PayloadRequest>
    }) => {
      const result = await originalFind(args as never)
      if (
        !changed &&
        args.collection === 'lesson-bundle-versions' &&
        args.select?.aresReleaseId &&
        !args.req?.transactionID
      ) {
        changed = true
        // The read-only preview has already read the teacher pointer. Before writePrepared can
        // take its locks, another administrator restores the ARES Official.
        await payload.update({ collection: 'lesson-plans', id, data: { officialVersion: release } })
      }
      return result
    }) as never)
    try {
      const checked = await checkPlanUpload({ payload }, [
        releaseItem('97.407', 'B', 'Dec', '2026-12-02'),
      ])
      expect(changed).toBe(true)
      expect(checked.official[0]?.willMove).toBe(false)
      await expect(
        writePrepared(payload, checked.prepared, { planUpdate: 'replace' }),
      ).rejects.toThrow('The Official preview changed before writing.')
      expect(await versionsOf(id)).toEqual(['1.0.0', '1.0.1'])
    } finally {
      spy.mockRestore()
    }
  })
  it('rolls back a release, pointer, audit record and prewarm jobs together', async () => {
    const first = await upload([releaseItem('97.408', 'A', 'Nov', '2026-11-14')])
    const id = first.bundles[0].id
    const before = await plan(id)
    const files = [
      releaseItem('97.408', 'B', 'Dec', '2026-12-02'),
      { ...releaseItem('97.409', 'new', 'Dec', '2026-12-02'), name: 'last.json' },
    ]
    const options = { planUpdate: 'replace' as const }
    const preview = await checkPlanUpload({ payload }, files)
    const original = payload.create.bind(payload)
    const spy = vi
      .spyOn(payload, 'create')
      .mockImplementation(((args: { collection: string }) =>
        args.collection === 'lesson-plans'
          ? Promise.reject(new Error('last plan failed'))
          : original(args as never)) as never)
    try {
      await expect(
        writePrepared(payload, preview.prepared, {
          ...options,
          confirmOfficial: planCheckToken(preview, options.planUpdate),
        }),
      ).rejects.toThrow('last plan failed')
    } finally {
      spy.mockRestore()
    }
    expect(await plan(id)).toEqual(before)
    expect(await versionsOf(id)).toEqual(['1.0.0'])
    expect(
      await payload.findByID({
        collection: 'lesson-bundle-versions',
        id: relId(before.officialVersion)!,
        depth: 0,
      }),
    ).toMatchObject({ replacedAt: null })
  })
  it('serializes simultaneous same-release and conflicting-release imports without partial writes', async () => {
    const files = [releaseItem('97.410', 'A', 'Nov', '2026-11-14')]
    const same = await Promise.all([upload(files), upload(files)])
    expect(same.flatMap((r) => r.bundles)).toHaveLength(1)
    const outcomes = await Promise.allSettled([
      upload([releaseItem('97.411', 'A', 'Nov', '2026-11-14')]),
      upload([releaseItem('97.411', 'B', 'Nov', '2026-11-14')]),
    ])
    const bundles = outcomes.flatMap((outcome) =>
      outcome.status === 'fulfilled' ? outcome.value.bundles : [],
    )
    expect(bundles).toHaveLength(1)
    const refusals = outcomes.flatMap((outcome) =>
      outcome.status === 'fulfilled' ? outcome.value.refused : [outcome.reason],
    )
    expect(refusals).toHaveLength(1)
    expect(refusals[0]).toBeInstanceOf(LessonSetRefused)
  })
})

describe('R2 sub-strand renumbering', () => {
  const plan = (id: number) => payload.findByID({ collection: 'lesson-plans', id, depth: 0 })
  const version = (id: number) =>
    payload.findByID({ collection: 'lesson-bundle-versions', id, depth: 0 })
  const official = async (id: number) => version((await officialOf(id))!)

  async function confirmed(files: IngestItem[]) {
    const preview = await checkPlanUpload({ payload }, files)
    expect(preview.base.rejected).toEqual([])
    expect(confirmationRequired(preview.official, undefined)).toBe(true)
    const written = await writePrepared(payload, preview.prepared, {
      confirmOfficial: planCheckToken(preview),
    })
    return { ...written, base: preview.base }
  }

  it.each([
    { mode: 'a later upload', number: '9101', serial: '0009101' },
    { mode: 'the same upload', number: '9102', serial: '0009102' },
  ])('reuses a bound plan’s former number in $mode', async ({ mode, number, serial }) => {
    const old = item('original.json', namedPlan(`${number}.1`, 'Bound pressure', `${serial}1`))
    const { id } = (await writePlanFixture(payload, [old])).bundles[0]
    const original = await officialOf(id)
    const moved = item('moved.json', namedPlan(`${number}.2`, 'Bound pressure', `${serial}1`))
    const added = item('new.json', namedPlan(`${number}.1`, 'New unit', `${serial}2`))
    const together = mode === 'the same upload'
    const result = await confirmed(together ? [added, moved] : [moved])
    const {
      bundles,
      base: { rejected },
    } = together ? result : await writePlanFixture(payload, [added])
    expect(rejected).toEqual([])
    expect(bundles.find((row) => row.file === 'new.json')).toMatchObject({
      action: 'created',
      official: true,
      semver: '1.0.0',
    })
    const newId = bundles.find((row) => row.file === 'new.json')!.id
    expect(newId).not.toBe(id)
    expect((await official(newId)).meta).toMatchObject({
      substrand_id: `${number}.1`,
      unitId: `ARES-U-${serial}2`,
    })
    expect(await official(id)).toMatchObject({
      meta: { substrand_id: `${number}.2`, unitId: `ARES-U-${serial}1` },
      sourceVersion: original,
    })
    expect((await version(original!)).meta?.substrand_id).toBe(`${number}.1`)
  })

  it.each([
    { planUpdate: 'add-version' as const, number: '9103', serial: '0009103' },
    { planUpdate: 'replace' as const, number: '9104', serial: '0009104' },
  ])(
    'adopts unbound plans by name with $planUpdate and keeps saved work',
    async ({ planUpdate, number, serial }) => {
      const pressure = namedPlan(`${number}.1`, 'Pressure ' + number)
      const mechanical = namedPlan(`${number}.2`, 'Mechanical Properties of Materials ' + number)
      const [a, b] = await ingestItems(payload, [
        item('pressure.json', pressure),
        item('mechanical.json', mechanical),
      ])
      const aOld = (await officialOf(a.id))!
      const bOld = (await officialOf(b.id))!
      const saved = await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          ...rawToBundle(pressure),
          lessonPlan: a.id,
          subjectGrade: a.subjectGrade,
          semver: '1.0.1',
          sourceVersion: aOld,
        } as never,
      })
      const deck = await payload.create({
        collection: 'decks',
        data: {
          lessonPlan: a.id,
          subjectGrade: a.subjectGrade,
          substrandId: `${number}.1`,
          lessonNumber: 1,
          title: `${MARK}Pressure presentation`,
          importFingerprint: `pressure-presentation-${number}`,
        },
      })
      const incoming = [
        ['intro.json', namedPlan(`${number}.1`, 'Introduction to Physics ' + number, `${serial}2`)],
        ['pressure.json', namedPlan(`${number}.2`, 'Pressure ' + number, `${serial}1`)],
        [
          'mechanical.json',
          namedPlan(`${number}.3`, 'Mechanical Properties of Materials ' + number, `${serial}3`),
        ],
      ] as const
      const upload = await readAresUpload(
        incoming.map(([file, raw]) => new File([JSON.stringify(raw)], file)),
      )
      const req = await createLocalReq({}, payload)
      const choices: UploadChoices = {
        destinations: {},
        replace: [],
        replaceAll: false,
        planUpdate,
      }
      const check = () =>
        checkAresUpload(req, upload.inputs, upload.digest, choices, { folder: true })
      const checked = await check()
      const rows = checked.report.rows
      expect(rows.map(({ status }) => status)).toEqual(['new', 'replace', 'replace'])
      expect(rows[0].requires).toEqual([rows[1].id])
      expect(selectedRows(rows, choices)).toEqual(new Set())
      choices.replaceAll = true
      const tx = await commitAresUpload(checked, selectedRows(rows, choices), check)
      expect(tx.messages.bundles).toMatchObject([
        { action: 'created', official: true, semver: '1.0.0' },
        { id: a.id, action: 'revised', official: true },
        { id: b.id, action: 'revised', official: true },
      ])
      const intro = tx.messages.bundles[0].id
      expect([a.id, b.id]).not.toContain(intro)
      expect((await official(intro)).meta).toMatchObject({
        substrand_id: `${number}.1`,
        unitId: `ARES-U-${serial}2`,
      })
      for (const [id, old, sub, suffix] of [
        [a.id, aOld, 2, 1],
        [b.id, bOld, 3, 3],
      ]) {
        const unitId = `ARES-U-${serial}${suffix}`
        const lessonId = `ARES-L-${serial}${suffix}`
        expect(await plan(id)).toMatchObject({ aresUnitId: unitId, aresLessons: [{ lessonId }] })
        expect(await official(id)).toMatchObject({
          meta: { substrand_id: `${number}.${sub}`, unitId },
          lessons: [{ lessonId }],
          sourceVersion: old,
          semver: planUpdate === 'replace' ? '1.0.0' : '2.0.0',
        })
        expect((await version(old)).meta?.unitId).toBeFalsy()
      }
      expect(await version(saved.id)).toMatchObject({
        semver: '1.0.1',
        lessonPlan: a.id,
        sourceVersion: aOld,
      })
      const keptDeck = await payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
      expect(relId(keptDeck.lessonPlan)).toBe(a.id)
      for (const layout of [await official(a.id), await version(saved.id), await version(aOld)])
        expect(deckOnPlanVersion(keptDeck, layout)?.lessonNumber).toBe(1)
      expect(
        await payload.count({
          collection: 'lesson-plans',
          where: {
            title: { in: incoming.map(([, raw]) => (raw.META as { titleDoc?: string }).titleDoc!) },
          },
        }),
      ).toMatchObject({ totalDocs: 3 })
    },
  )

  it('refuses two current plans with the same name without writing', async () => {
    const originals = await ingestItems(payload, [
      item('one.json', namedPlan('9105.1', 'Duplicate pressure')),
      item('two.json', namedPlan('9105.2', 'Duplicate pressure')),
    ])
    const report = await writePlanFixture(payload, [
      item('incoming.json', namedPlan('9105.3', 'Duplicate pressure', '00091051')),
    ])
    expect(report.bundles).toEqual([])
    expect(report.base.rejected[0].error).toContain('matches 2 existing lesson plans')
    for (const { id } of originals) {
      expect((await plan(id)).aresUnitId).toBeFalsy()
      expect(await versionsOf(id)).toEqual(['1.0.0'])
    }
  })

  it.each(['missing', 'duplicate', 'older'] as const)(
    'refuses a reused number when the claim is %s',
    async (condition) => {
      const number = { missing: '9106', duplicate: '9107', older: '9108' }[condition]
      const unit = '000' + number + '1'
      const original = {
        ...item('original.json', namedPlan(`${number}.1`, 'Pressure ' + number)),
        release: { id: 'recent', date: '2026-12-08' },
      }
      const { id } = (await writePlanFixture(payload, [original])).bundles[0]
      const move = {
        ...item('move.json', namedPlan(`${number}.2`, 'Pressure ' + number, unit)),
        release: { id: 'older', date: '2026-12-01' },
      }
      const report = await writePlanFixture(payload, [
        item('new.json', namedPlan(`${number}.1`, 'New unit ' + number, '000' + number + '2')),
        ...(condition === 'duplicate'
          ? [move, { ...move, name: 'copy.json' }]
          : condition === 'older'
            ? [move]
            : []),
      ])
      expect(report.bundles).toEqual([])
      expect(report.base.rejected).toContainEqual({
        file: 'new.json',
        error: `The saved plan at sub-strand ${number}.1 has a different name. Check which plan belongs to this ARES unit ID before uploading again.`,
      })
      expect((await plan(id)).aresUnitId).toBeFalsy()
      expect(await versionsOf(id)).toEqual(['1.0.0'])
    },
  )

  it('ignores a number and a matching name that appear only on non-Official versions', async () => {
    const { id } = (
      await ingestItems(payload, [item('original.json', namedPlan('9109.1', 'Current pressure'))])
    )[0]
    await ingestItems(payload, [item('other.json', namedPlan('9109.1', 'Former pressure'))])
    // Put the current Official at a new number without binding the plan.
    const other = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(namedPlan('9109.2', 'Current pressure')),
        lessonPlan: id,
        subjectGrade: (await plan(id)).subjectGrade,
        semver: '2.0.1',
      } as never,
    })
    await payload.update({ collection: 'lesson-plans', id, data: { officialVersion: other.id } })
    const result = await writePlanFixture(payload, [
      item('new.json', namedPlan('9109.1', 'Former pressure', '00091091')),
    ])
    expect(result.base.rejected).toEqual([])
    expect(result.bundles).toMatchObject([{ action: 'created' }])
    expect(result.bundles[0].id).not.toBe(id)
    expect(await officialOf(id)).toBe(other.id)
  })

  it('asks again when a confirmed batch changes which new plan will be created', async () => {
    const { id } = (
      await ingestItems(payload, [item('pressure.json', namedPlan('9110.1', 'Token pressure'))])
    )[0]
    const original = await officialOf(id)
    const move = item('move.json', namedPlan('9110.2', 'Token pressure', '00091101'))
    const intro = (serial: string) => item('intro.json', namedPlan('9110.1', 'Token intro', serial))
    const preview = await checkPlanUpload({ payload }, [intro('00091102'), move])
    expect(confirmationRequired(preview.official, undefined)).toBe(true)
    const stale = await checkPlanUpload({ payload }, [move, intro('00091103')])
    expect(stale.base.rejected).toEqual([])
    expect(planCheckToken(stale)).not.toBe(planCheckToken(preview))
    await expect(
      writePrepared(payload, stale.prepared, { confirmOfficial: planCheckToken(preview) }),
    ).rejects.toThrow('The Official preview changed before writing.')
    expect(await officialOf(id)).toBe(original)
    expect(await versionsOf(id)).toEqual(['1.0.0'])
  })

  it('refuses a changed target even when the upload needs no Official approval', async () => {
    const { id, subjectGrade } = (
      await ingestItems(payload, [item('pressure.json', namedPlan('9111.1', 'Racing pressure'))])
    )[0]
    const save = async (name: string, semver: string) => {
      const saved = await payload.create({
        collection: 'lesson-bundle-versions',
        data: {
          ...rawToBundle(namedPlan('9111.1', name)),
          lessonPlan: id,
          subjectGrade,
          semver,
          sourceVersion: await officialOf(id),
        } as never,
      })
      await payload.update({ collection: 'lesson-plans', id, data: { officialVersion: saved.id } })
      return saved.id
    }
    await save('Racing pressure', '1.0.1')
    const checked = await checkPlanUpload({ payload }, [
      item('move.json', namedPlan('9111.2', 'Racing pressure', '00091111')),
    ])
    expect(checked.official).toMatchObject([{ plan: id, willMove: false }])
    const latest = await save('Renamed pressure', '1.0.2')
    await expect(writePrepared(payload, checked.prepared, {})).rejects.toThrow(
      'The plan for move.json changed',
    )
    expect(await officialOf(id)).toBe(latest)
    expect((await plan(id)).aresUnitId).toBeFalsy()
    expect(await versionsOf(id)).toEqual(['1.0.0', '1.0.1', '1.0.2'])
  })
})

describe('release metadata cannot be copied or forged', () => {
  it('uses ingest context only, and clears it from the live request after each create', async () => {
    const files: IngestItem[] = [
      {
        ...item('provenance.json', rawBundle('97.501', 'Provenance')),
        release: { id: 'Nov', date: '2026-11-14' },
      },
    ]
    const result = await writePlanFixture(payload, files)
    const plan = result.bundles[0]
    const original = await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: (await officialOf(plan.id))!,
      depth: 0,
    })
    const copy = await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(rawBundle('97.501', 'Teacher') as never),
        lessonPlan: plan.id,
        subjectGrade: plan.subjectGrade,
        semver: '1.0.1',
        aresReleaseId: 'forged',
        aresReleaseDate: '2099-01-01',
      } as never,
    })
    expect(copy.aresReleaseId).toBeNull()
    expect(copy.aresReleaseDate).toBeNull()
    await payload.update({
      collection: 'lesson-bundle-versions',
      id: original.id,
      data: { aresReleaseId: 'forged', aresReleaseDate: '2099-01-01' },
    })
    const kept = await payload.findByID({
      collection: 'lesson-bundle-versions',
      id: original.id,
      depth: 0,
    })
    expect(kept).toMatchObject({ aresReleaseId: 'Nov', aresReleaseDate: '2026-11-14' })
  })
})
