/**
 * Issues 1177 and 1479: a document ID belongs to one kind of document of one plan. An upload can
 * add document IDs to the saved release it matches. What is written (six
 * columns of one version), what happens to that version's cached files, and the migration that
 * recomputes older fingerprints. Which uploads match is pinned in `tests/unit/documentIdUpload.spec.ts`
 * and the web upload with its Word download in `tests/http/aresUpload.http.spec.ts`.
 */
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, beforeEach, expect, it, vi } from 'vitest'

import config from '../../src/payload.config.js'
import sample from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import {
  deleteExportArtifacts,
  isExportReady,
  produceArtifacts,
  versionScope,
} from '../../src/generator/exportArtifacts.js'
import {
  readCachedVersionSections,
  renderVersionSectionsCached,
} from '../../src/generator/htmlSectionsCache.js'
import { checkPlanUpload, ingestItems, writePrepared } from '../../src/ingest/index.js'
import { importLessons } from '../../src/ingest/importLessons'
import { INSTALLED } from '../../src/ingest/schoolSetup/plan'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import { runSetupImport } from '../../src/ingest/schoolSetup/run'
import { incomingSources } from '../../src/ingest/schoolSetup/sources'
import { rawToBundle } from '../../src/ingest/toBundle.js'
import { jobMatchesVersion } from '../../src/jobs/generateVersionArtifact.js'
import { listDeletedItems } from '../../src/lib/deletedItems'
import { releaseFingerprint } from '../../src/lib/identity/releaseFingerprint.js'
import { relId } from '../../src/lib/relId.js'
import { splitTechnicalDetails } from '../../src/lib/technicalDetails'
import { rowsOf } from '../../src/lib/txDb.js'
import { up as recomputeFingerprints } from '../../src/migrations/20261223_181000_document_id_fingerprints.js'
import { drizzleOf } from '../helpers/db.js'
import {
  createUserVerified,
  enqueuedKindsFor,
  MARK,
  MARK_BASE,
  purgeMarked,
} from '../helpers/fixtures.js'
import { planCheckToken, writePlanFixture } from '../helpers/planIngest.js'
import { setupZipFixture } from '../helpers/setupZip'

const GRADE = 10
const KINDS = ['docx', 'pdf'] as const
const { documents: sampleDocuments, ...sampleMeta } = sample.META
let payload: Payload
let subjectGrade: number
let serial = 0
let ids: string
let documents: typeof sampleDocuments

/** ARES IDs use Crockford base 32. The numeric suffix is valid for every unit in this suite. */
const documentIdsFor = (unit: string) =>
  Object.fromEntries(
    Object.keys(sampleDocuments).map((kind, index) => [kind, `ARES-D-147${unit}${index}`]),
  ) as typeof sampleDocuments

/** The sample unit under this suite's subject, with unit and lesson IDs of its own for each test. */
function plan(
  schemaVersion: '1.1.0' | '1.2.0' | '1.3.0',
  documentIds: object = documents,
  unit = ids,
) {
  const { unitId: _unit, ...meta } = sampleMeta
  return {
    ...sample,
    schemaVersion,
    META: {
      ...meta,
      subject: `${MARK}Mathematics`,
      grade: GRADE,
      substrand_id: `97.${unit}`,
      substrand_name: `${MARK}Indices ${unit}`,
      titleDoc: `${MARK}Indices ${unit}`,
      ...(schemaVersion === '1.1.0' ? {} : { unitId: `ARES-U-${unit}0000` }),
      ...(schemaVersion === '1.3.0' ? { documents: documentIds } : {}),
    },
    LESSONS: sample.LESSONS.map(({ lessonId: _lesson, ...row }, i) => ({
      ...row,
      ...(schemaVersion === '1.1.0'
        ? {}
        : { lessonId: `ARES-L-${unit}${String(i).padStart(4, '0')}` }),
    })),
  }
}

const item = (raw: object, name = 'indices.json', label?: string) => ({
  name,
  label,
  extract: () => raw as Record<string, unknown>,
})
const upload = (raw: object) => writePlanFixture(payload, [item(raw)])
const db = () => drizzleOf(payload)
const row = async (table: 'lesson_plans' | 'lesson_bundle_versions', id: number) =>
  rowsOf(
    await db().execute(sql`SELECT * FROM ${sql.identifier(table)} WHERE id = ${id}`),
  )[0] as Record<string, unknown>
const stored = (id: number) =>
  payload.findByID({
    collection: 'lesson-bundle-versions',
    id,
    depth: 0,
    showHiddenFields: true,
  })
const officialOf = async (id: number) =>
  relId((await payload.findByID({ collection: 'lesson-plans', id, depth: 0 })).officialVersion)!
const versionCount = async (planId: number) =>
  (
    await payload.count({
      collection: 'lesson-bundle-versions',
      where: { lessonPlan: { equals: planId } },
    })
  ).totalDocs

async function created(raw: object) {
  const { base, bundles } = await upload(raw)
  expect(base.rejected).toEqual([])
  expect(bundles).toMatchObject([{ action: 'created' }])
  return { planId: bundles[0].id, versionId: await officialOf(bundles[0].id) }
}

type RawPlan = ReturnType<typeof plan>
const revised = (raw: RawPlan, edition: string): RawPlan => ({
  ...raw,
  META: { ...raw.META, titleDoc: `${raw.META.titleDoc} ${edition}` },
})

async function writeRevision(raw: RawPlan, mode: 'add-version' | 'replace') {
  const checked = await checkPlanUpload({ payload }, [item(raw)])
  expect(checked.base.rejected).toEqual([])
  expect(checked.official).toMatchObject([{ decision: 'new', willMove: true }])
  const { bundles } = await writePrepared(payload, checked.prepared, {
    planUpdate: mode,
    confirmOfficial: planCheckToken(checked, mode),
  })
  expect(bundles).toMatchObject([{ action: 'revised', official: true }])
  return officialOf(bundles[0].id)
}

async function adminRequest() {
  const user = await createUserVerified(payload, {
    email: `${MARK.toLowerCase()}document-ids-${ids}@example.com`,
    name: `${MARK}Document IDs ${ids}`,
    password: 'test1234',
    roles: ['siteAdmin'],
  })
  return createLocalReq({ user }, payload)
}

/** A person's version made from `source`, which copies its content but not its fingerprint. */
const savedCopy = async (planId: number, source: number, semver = '1.0.1') =>
  (
    await payload.create({
      collection: 'lesson-bundle-versions',
      data: {
        ...rawToBundle(plan('1.2.0') as never),
        lessonPlan: planId,
        subjectGrade,
        semver,
        sourceVersion: source,
      } as never,
    })
  ).id

/** Where the files of the version as it is now are cached. */
const scopeOf = async (versionId: number) => versionScope(versionId, (await stored(versionId)).meta)

/** Cached files of the version as it is now, and no job waiting to make them. */
async function warm(versionId: number) {
  const { docs } = await payload.find({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'generateVersionArtifact' } },
    pagination: false,
    depth: 0,
  })
  const waiting = docs.filter((job) => jobMatchesVersion(job, versionId)).map(({ id }) => id)
  if (waiting.length)
    await payload.delete({ collection: 'payload-jobs', where: { id: { in: waiting } } })
  const scope = await scopeOf(versionId)
  for (const kind of KINDS) {
    const spec = { scope, kind }
    const files = { lessonSequence: Buffer.from('a file') } as never
    await produceArtifacts(spec, files, 'Indices', async (docx) => docx)
  }
}
const cached = async (versionId: number) => {
  const scope = await scopeOf(versionId)
  return Promise.all(KINDS.map((kind) => isExportReady({ scope, kind })))
}
/** The files made before the version had document IDs: with its unit and lesson IDs, or without any. */
async function oldFiles(versionId: number) {
  const { unitId } = (await stored(versionId)).meta!
  return Promise.all(
    KINDS.map(
      async (kind) =>
        (await isExportReady({ scope: versionScope(versionId), kind })) ||
        (await isExportReady({ scope: versionScope(versionId, { unitId }), kind })),
    ),
  )
}
async function dropFiles(versionId: number) {
  const scope = await scopeOf(versionId)
  await Promise.all(KINDS.map((kind) => deleteExportArtifacts({ scope, kind })))
}

/** The six columns this feature may write. */
const withoutDocuments = (version: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(version).filter(([column]) => !column.startsWith('meta_documents_')),
  )

beforeAll(async () => {
  payload = await getPayload({ config })
  await purgeMarked(payload, MARK_BASE)
  const subject = await payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Mathematics` },
  })
  subjectGrade = (
    await payload.create({
      collection: 'subject-grades',
      data: { subject: subject.id, grade: GRADE },
    })
  ).id
}, 60_000)

beforeEach(() => {
  ids = `11${77 + serial++}`
  documents = documentIdsFor(ids)
})

afterAll(async () => {
  if (payload) await purgeMarked(payload, MARK)
})

it.each(['web upload', 'command line'])(
  'the %s writes only the six columns and replaces the files of that version',
  async (path) => {
    const { planId, versionId } = await created(plan('1.2.0'))
    const copy = await savedCopy(planId, versionId)
    await warm(versionId)
    await warm(copy)
    const before = {
      plan: await row('lesson_plans', planId),
      version: await row('lesson_bundle_versions', versionId),
      copy: await row('lesson_bundle_versions', copy),
    }
    const send = async (raw: object) =>
      path === 'web upload' ? (await upload(raw)).bundles : ingestItems(payload, [item(raw)])
    expect(await send(plan('1.3.0'))).toMatchObject([
      { id: planId, action: 'identified', semver: '1.0.0', official: true },
    ])

    expect((await stored(versionId)).meta?.documents).toEqual(documents)
    const after = await row('lesson_bundle_versions', versionId)
    expect(after).not.toEqual(before.version)
    expect(withoutDocuments(after)).toEqual(withoutDocuments(before.version))
    expect(await row('lesson_plans', planId)).toEqual(before.plan)
    expect(await row('lesson_bundle_versions', copy)).toEqual(before.copy)
    expect(await versionCount(planId)).toBe(2)

    // Only this version's files go, and it is Official, so they are prepared again.
    expect(await cached(versionId)).toEqual([false, false])
    expect(await oldFiles(versionId)).toEqual([false, false])
    expect(await cached(copy)).toEqual([true, true])
    expect(await enqueuedKindsFor(payload, versionId)).toEqual(new Set(KINDS))
    expect(await enqueuedKindsFor(payload, copy)).toEqual(new Set())

    // The same file again writes nothing and leaves the new files alone.
    await warm(versionId)
    expect(await send(plan('1.3.0'))).toEqual([])
    expect(await row('lesson_bundle_versions', versionId)).toEqual(after)
    expect(await cached(versionId)).toEqual([true, true])
    await dropFiles(versionId)
    await dropFiles(copy)
  },
)

it('drops the files of a release that is not Official without preparing them again', async () => {
  const { planId, versionId } = await created(plan('1.2.0'))
  const copy = await savedCopy(planId, versionId)
  await payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: copy } as never,
  })
  await warm(versionId)
  const { bundles } = await upload(plan('1.3.0'))
  expect(bundles).toMatchObject([{ action: 'identified', official: false }])
  expect((await stored(versionId)).meta?.documents).toEqual(documents)
  expect(await oldFiles(versionId)).toEqual([false, false])
  expect(await enqueuedKindsFor(payload, versionId)).toEqual(new Set())
})

it('refuses different document IDs and writes nothing', async () => {
  const { planId, versionId } = await created(plan('1.3.0'))
  await warm(versionId)
  const before = await row('lesson_bundle_versions', versionId)
  const other = plan('1.3.0', { ...documents, SummaryTable: 'ARES-D-00001177' })
  const { base, bundles } = await upload(other)
  expect(base.rejected).toEqual([
    {
      file: 'indices.json',
      error:
        'The document IDs do not match this saved release. Check the document IDs in the upstream file.',
    },
  ])
  expect(bundles).toEqual([])
  expect(await row('lesson_bundle_versions', versionId)).toEqual(before)
  expect(await versionCount(planId)).toBe(1)
  expect(await cached(versionId)).toEqual([true, true])
  await dropFiles(versionId)
})

it('adds document IDs with the unit and lesson IDs of a legacy version, and leaves out missing ones', async () => {
  const { planId, versionId } = await created(plan('1.1.0'))
  await warm(versionId)
  const only = { LessonSequence: documents.LessonSequence }
  const { bundles } = await upload(plan('1.3.0', only))
  expect(bundles).toMatchObject([{ id: planId, action: 'identified', semver: '1.0.0' }])
  const { meta, lessons } = await stored(versionId)
  expect(meta).toMatchObject({ unitId: `ARES-U-${ids}0000`, documents: only })
  expect(lessons?.every(({ lessonId }) => lessonId?.startsWith(`ARES-L-${ids}`))).toBe(true)
  expect(await row('lesson_bundle_versions', versionId)).toMatchObject({
    meta_documents_lesson_sequence: documents.LessonSequence,
    meta_documents_summary_table: null,
  })
  expect(await oldFiles(versionId)).toEqual([false, false])
  expect((await upload(plan('1.3.0', only))).bundles).toEqual([])
})

it('does not credit an identifier-only upload for an older Official', async () => {
  const { planId } = await created(plan('1.1.0'))
  const uploader = await createUserVerified(payload, {
    email: `${MARK.toLowerCase()}identifier-uploader@example.com`,
    name: `${MARK}Identifier uploader`,
    password: 'test1234',
    roles: ['siteAdmin'],
  })
  const checked = await checkPlanUpload({ payload }, [item(plan('1.3.0'))])
  expect(checked.prepared).toHaveLength(1)
  expect(
    (await writePrepared(payload, checked.prepared, { uploaderId: uploader.id })).bundles,
  ).toMatchObject([{ id: planId, action: 'identified', official: true }])
  expect(await row('lesson_plans', planId)).toMatchObject({ official_changed_by_id: null })
})

it('makes the files again when a legacy version gets only its unit and lesson IDs', async () => {
  // The lesson IDs find the "Related topic" notes in the Lesson Sequence (issue 1284).
  const { versionId } = await created(plan('1.1.0'))
  await warm(versionId)
  await renderVersionSectionsCached(payload, versionId)
  expect(await readCachedVersionSections(payload, versionId)).not.toBeNull()
  const without = versionScope(versionId)
  expect((await upload(plan('1.2.0'))).bundles).toMatchObject([{ action: 'identified' }])
  expect(await cached(versionId)).toEqual([false, false])
  expect(await isExportReady({ scope: without, kind: 'docx' })).toBe(false)
  expect(await readCachedVersionSections(payload, versionId)).toBeNull() // the lesson page
  expect(await enqueuedKindsFor(payload, versionId)).toEqual(new Set(KINDS))
}, 60_000)

it('refuses both files with a shared ID and still imports the other file', async () => {
  const first = plan('1.3.0', { LessonSequence: documents.LessonSequence })
  const second = plan('1.3.0', { LessonSequence: documents.LessonSequence }, '1471')
  const free = plan('1.3.0', { LessonSequence: documents.SummaryTable }, '1472')
  const { base, bundles } = await writePlanFixture(payload, [
    item(first, '1', 'first.json'),
    item(second, '2', 'second.json'),
    item(free, '3', 'free.json'),
  ])
  expect(base.rejected).toHaveLength(2)
  expect(base.rejected).toEqual(
    expect.arrayContaining([
      { file: '1', error: expect.stringContaining('“second.json” use the same document ID') },
      { file: '2', error: expect.stringContaining('“first.json” use the same document ID') },
    ]),
  )
  expect(bundles).toMatchObject([{ file: '3', action: 'created' }])
})

it.each(['folder import', 'school setup'] as const)(
  'the %s refuses both plans that claim an ID and imports an independent plan',
  async (method) => {
    const first = plan('1.3.0', { LessonSequence: documents.LessonSequence })
    const second = plan(
      '1.3.0',
      { LessonSequence: documents.SummaryTable, SummaryTable: documents.LessonSequence },
      `2${ids.slice(1)}`,
    )
    const free = plan('1.3.0', documentIdsFor(`3${ids.slice(1)}`), `3${ids.slice(1)}`)
    const files = [
      { path: 'first.json', data: first, kind: 'lesson-plan' },
      { path: 'second.json', data: second, kind: 'lesson-plan' },
      { path: 'unrelated.json', data: free, kind: 'lesson-plan' },
    ]
    const directory = await mkdtemp(join(tmpdir(), 'plan-document-conflicts-'))
    try {
      if (method === 'folder import') {
        for (const { path, data } of files)
          await writeFile(join(directory, path), JSON.stringify(data))
        const lines: string[] = []
        expect(
          await importLessons(payload, directory, {
            yes: true,
            ask: async () => true,
            print: (line) => lines.push(line),
          }),
        ).toBe(2)
        expect(lines).toEqual(
          expect.arrayContaining([
            expect.stringMatching(/first\.json: This file and “second\.json”/),
            expect.stringMatching(/second\.json: This file and “first\.json”/),
            expect.stringContaining('imported 1 file.'),
          ]),
        )
      } else {
        for (const [index, file] of files.entries())
          await writeFile(
            join(directory, file.path.replace('.json', '.zip')),
            await setupZipFixture([file], `2026-12-0${index + 1}`),
          )
        vi.stubEnv('SCHOOL_INCOMING_DIR', directory)
        const req = await adminRequest()
        const available = await incomingSources()
        const sources = available.map(({ id }) => id)
        const selected = [INSTALLED, ...sources]
        const review = await reviewTeachingMaterials(req, available, selected)
        const plans = review.report.rows.filter(({ kind }) => kind === 'lesson-plan')
        expect(plans).toMatchObject([
          {
            file: 'first.zip/first.json',
            status: 'refused',
            detail: expect.stringContaining('second.zip/second.json'),
          },
          {
            file: 'second.zip/second.json',
            status: 'refused',
            detail: expect.stringContaining('first.zip/first.json'),
          },
          { file: 'unrelated.zip/unrelated.json', status: 'new' },
        ])
        expect(review.selectedRows).toEqual(new Set([plans[2].id]))
        await runSetupImport(req, {
          owner: req.user!.id,
          sources,
          selected,
          review: review.report.checkToken,
        })
      }
      const { docs } = await payload.find({
        collection: 'lesson-plans',
        where: { aresUnitId: { in: files.map(({ data }) => data.META.unitId!) } },
        depth: 0,
      })
      expect(docs.map(({ aresUnitId }) => aresUnitId)).toEqual([free.META.unitId])
    } finally {
      vi.unstubAllEnvs()
      await rm(directory, { recursive: true, force: true })
    }
  },
  60_000,
)

it('keeps the same IDs through new versions and Replace and recognises an unchanged upload', async () => {
  const first = plan('1.3.0')
  const { planId, versionId } = await created(first)
  const second = await writeRevision(revised(first, 'second edition'), 'add-version')
  const replacement = revised(first, 'replacement')
  const third = await writeRevision(replacement, 'replace')
  expect(await officialOf(planId)).toBe(third)
  for (const id of [versionId, second, third])
    expect((await stored(id)).meta?.documents).toEqual(documents)
  expect(await stored(third)).toMatchObject({ round: 2, semver: '1.0.0' })
  const repeat = await upload(replacement)
  expect(repeat.base.rejected).toEqual([])
  expect(repeat.official).toMatchObject([{ decision: 'alreadyHere' }])
  expect(repeat.bundles).toEqual([])
  expect(await versionCount(planId)).toBe(3)
})

it('refuses a new version that swaps two IDs held in the same plan’s history', async () => {
  const { planId } = await created(plan('1.3.0'))
  await writeRevision(revised(plan('1.2.0'), 'second edition without document IDs'), 'add-version')
  const swap = revised(
    plan('1.3.0', {
      ...documents,
      LessonSequence: documents.SummaryTable,
      SummaryTable: documents.LessonSequence,
    }),
    'swapped IDs',
  )
  const { base, bundles } = await upload(swap)
  expect(bundles).toEqual([])
  expect(base.rejected).toEqual([
    {
      file: 'indices.json',
      error: expect.stringContaining('A different document in this lesson plan'),
    },
  ])
  expect(await versionCount(planId)).toBe(2)
})

it('imports the same content as another plan when it comes with fresh IDs', async () => {
  const first = plan('1.3.0')
  const { planId, versionId } = await created(first)
  const fresh = plan('1.3.0', documentIdsFor('1473'), '1473')
  const copy = {
    ...fresh,
    META: { ...first.META, unitId: fresh.META.unitId, documents: fresh.META.documents },
  }
  const other = await created(copy)
  expect(other.planId).not.toBe(planId)
  expect((await stored(other.versionId)).releaseFingerprint).toBe(
    (await stored(versionId)).releaseFingerprint,
  )
})

it('checks ownership again before writing a plan that passed review', async () => {
  const candidate = item(plan('1.3.0'))
  const checked = await checkPlanUpload({ payload }, [candidate])
  expect(checked.prepared).toHaveLength(1)
  await created(plan('1.3.0', documents, '1474'))
  await expect(
    writePrepared(payload, checked.prepared, { confirmOfficial: planCheckToken(checked) }),
  ).rejects.toThrow('A document in another saved lesson plan already uses this document ID')
})

it.each(['lesson-plans', 'lesson-bundle-versions'] as const)(
  'releases IDs when deleting from %s and refuses restore if they have been taken',
  async (collection) => {
    const first = plan('1.3.0')
    const { planId, versionId } = await created(first)
    if (collection === 'lesson-bundle-versions') {
      await writeRevision(revised(plan('1.2.0'), 'new edition without document IDs'), 'add-version')
    }
    const candidate = plan('1.3.0', { LessonSequence: documents.LessonSequence }, '1475')
    const req = await adminRequest()
    const checked = await checkPlanUpload(req, [item(candidate)])
    expect(checked.prepared).toEqual([])
    expect(checked.base.rejected).toHaveLength(1)
    const { plain, technical } = splitTechnicalDetails(checked.base.rejected[0].error)
    expect(plain).toContain('another saved lesson plan')
    expect(plain).toContain(
      collection === 'lesson-plans'
        ? first.META.titleDoc
        : `${first.META.titleDoc} new edition without document IDs`,
    )
    expect(plain).toContain('delete it and upload again')
    expect(plain).not.toContain(documents.LessonSequence)
    expect(technical).toContain(documents.LessonSequence)
    const unprivileged = await checkPlanUpload({ payload }, [item(candidate)])
    expect(unprivileged.base.rejected[0].error).not.toContain(first.META.titleDoc)

    await payload.delete({
      collection,
      id: collection === 'lesson-plans' ? planId : versionId,
      req,
    })
    const held = (await listDeletedItems(req)).find(
      (entry) => entry.kind === collection && entry.title === first.META.titleDoc,
    )
    expect(held).toBeDefined()
    const claimant = await created(candidate)
    req.routeParams = { id: held!.id }
    await expect(recentlyDeletedEndpoints[1].handler(req)).rejects.toMatchObject({
      status: 409,
      message: 'Another document now uses a document ID of this item.',
    })

    await payload.delete({ collection: 'lesson-plans', id: claimant.planId, req })
    expect((await recentlyDeletedEndpoints[1].handler(req)).status).toBe(200)
    expect((await stored(versionId)).meta?.documents).toEqual(documents)
  },
  30_000,
)

it('the migration recomputes fingerprints with document IDs, and every copy of them', async () => {
  const withIds = await created(plan('1.3.0'))
  const child = await savedCopy(withIds.planId, withIds.versionId)
  ids = `11${77 + serial++}`
  const without = await created(plan('1.2.0'))
  const correct = (await stored(withIds.versionId)).releaseFingerprint!
  const old = `ares-content-v1:sha256:${'e'.repeat(64)}`
  const heldOld = `ares-content-v1:sha256:${'d'.repeat(64)}`
  const untouched = `ares-content-v1:sha256:${'c'.repeat(64)}`

  // A database from before this change: the old fingerprint, on the version and as an ancestry key.
  await db().execute(sql`
    UPDATE lesson_bundle_versions SET release_fingerprint = ${old} WHERE id = ${withIds.versionId}`)
  await db().execute(sql`
    UPDATE lesson_bundle_versions SET source_version_key = ${old}, merged_from_key = ${old}
    WHERE id = ${child}`)
  await db().execute(sql`
    UPDATE lesson_bundle_versions_texts SET text = ${old}
    WHERE parent_id = ${child} AND path = 'lineageKeys' AND text = ${correct}`)
  // One without document IDs is not this migration's business, whatever it holds.
  await db().execute(sql`
    UPDATE lesson_bundle_versions SET release_fingerprint = ${untouched}
    WHERE id = ${without.versionId}`)
  // Recently deleted holds one release of its own, and a copy made from the live one. Someone typed
  // both old fingerprints into its text, which is theirs and must come back as it was.
  const heldRelease = {
    id: 999_001,
    ...rawToBundle(plan('1.3.0') as never),
    releaseFingerprint: heldOld,
  }
  const heldCopy = {
    id: 999_002,
    title: old,
    lessons: [{ overview: `Made from ${old}`, teacherReflection: heldOld }],
    changeNote: heldOld,
    sourceVersionKey: heldOld,
    mergedFromKey: old,
    lineageKeys: [old, heldOld],
  }
  const comments = [{ id: 1, body: old, releaseFingerprint: old }]
  const heldId = randomUUID()
  await db().execute(sql`
    INSERT INTO recently_deleted (id, kind, subject_grade, title, snapshot)
    VALUES (${heldId}, 'lesson-plans', ${subjectGrade}, ${`${MARK}Held`},
      ${JSON.stringify({ 'lesson-bundle-versions': [heldRelease, heldCopy], comments })}::jsonb)`)
  try {
    const before = {
      plan: await row('lesson_plans', withIds.planId),
      version: await row('lesson_bundle_versions', withIds.versionId),
      child: await row('lesson_bundle_versions', child),
      without: await row('lesson_bundle_versions', without.versionId),
    }
    const run = () =>
      recomputeFingerprints({ db: db(), payload } as unknown as Parameters<
        typeof recomputeFingerprints
      >[0])
    const check = async () => {
      expect(await row('lesson_plans', withIds.planId)).toEqual(before.plan)
      expect(await row('lesson_bundle_versions', withIds.versionId)).toEqual({
        ...before.version,
        release_fingerprint: correct,
      })
      expect(await row('lesson_bundle_versions', child)).toEqual({
        ...before.child,
        source_version_key: correct,
        merged_from_key: correct,
      })
      expect((await stored(child)).lineageKeys).toEqual([correct])
      expect(await row('lesson_bundle_versions', without.versionId)).toEqual(before.without)
      const [{ snapshot }] = rowsOf(
        await db().execute(sql`SELECT snapshot FROM recently_deleted WHERE id = ${heldId}`),
      ) as { snapshot: Record<string, object[]> }[]
      const heldNew = releaseFingerprint(heldRelease)
      expect(snapshot['lesson-bundle-versions']).toEqual([
        JSON.parse(JSON.stringify({ ...heldRelease, releaseFingerprint: heldNew })),
        {
          ...heldCopy,
          sourceVersionKey: heldNew,
          mergedFromKey: correct,
          lineageKeys: [correct, heldNew],
        },
      ])
      expect(snapshot.comments).toEqual(comments)
    }
    await run()
    await check()
    await run()
    await check()

    // The repaired version is recognised again: here already, with nothing to write.
    ids = String(Number(ids) - 1)
    expect((await upload(plan('1.2.0'))).official).toMatchObject([{ decision: 'alreadyHere' }])
  } finally {
    await db().execute(sql`DELETE FROM recently_deleted WHERE id = ${heldId}`)
  }
})
