import { readFile, rename, writeFile } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import {
  commitTransaction,
  createLocalReq,
  initTransaction,
  killTransaction,
  type PayloadRequest,
} from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { manageRemovedDocumentEndpoint } from '../../src/endpoints/manageRemovedDocument'
import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import { uploadAresFilesEndpoint } from '../../src/endpoints/uploadAresFiles'
import { writeImportDeck } from '../../src/decks/importDeck'
import { deckArtIds } from '../../src/decks/spec'
import { fixtureDeck, importDeckFixture, uploadJson } from '../helpers/aresUpload'
import { makeOfficialEndpoint, saveAsNewEndpoint } from '../../src/endpoints/versionEdit'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import type { PlanUpdate } from '../../src/ingest/releaseDecision'
import { purgeDeletedItems } from '../../src/jobs/purgeDeletedItems'
import {
  discardHoldOf,
  listDeletedItems,
  storedDocs,
  supportingFilePath,
  type DeletedKind,
} from '../../src/lib/deletedItems'
import { deletedItemsRetentionDays } from '../../src/lib/deletedItemsRetention'
import { localLessonKey } from '../../src/lib/derivedLessonEffects'
import { relId } from '../../src/lib/relId'
import { txDb } from '../../src/lib/txDb'
import { down, up } from '../../src/migrations/20261217_223300_recently_deleted_replaced'
import * as details from '../../src/migrations/20261223_015041_recently_deleted_details'
import type { LessonBundleVersion } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import { formDoc, recoveryHarness } from '../helpers/editRecovery'
import {
  MARK,
  clearHeldItems,
  createUserVerified,
  minimalBundleContent,
  minimalResourceLinks,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { drawnHandout } from '../helpers/drawnHandout'
import { readDeckAidsFile, storeDeckAids, storeDeckSpec } from '../../src/decks/storage'

let fx: RoleFixture
const bytes = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))

const caller = (role: RoleKey = 'siteAdmin') =>
  createLocalReq({ user: { ...fx.users[role], collection: 'users' } }, fx.payload)

async function snapshot(collection: DeletedKind, id: number, req?: PayloadRequest) {
  const [doc] = await storedDocs(req ?? (await caller()), collection, { id: { equals: id } })
  return doc
}

async function held(title: string, version?: string) {
  const item = (await listDeletedItems(await caller())).find(
    (row) => row.title === title && (version === undefined || row.version === version),
  )
  expect(item).toBeDefined()
  return item!
}

async function restore(id: string) {
  const req = await caller()
  req.routeParams = { id }
  return recentlyDeletedEndpoints[1].handler(req)
}

async function createPlan(title: string) {
  return fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}${title}`, subjectGrade: fx.subjectGrade.id },
  })
}

async function createPlanWithOfficial(title: string) {
  const plan = await createPlan(title)
  const official = await createLessonVersion('1.0.0', plan.id, null)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: official.id },
  })
  return { plan, official }
}

async function createLessonVersion(
  semver: string,
  plan: number,
  parent: number | null,
  extra?: Partial<Pick<LessonBundleVersion, 'author' | 'lessonKeys' | 'mergedFrom'>> & {
    lessons?: ReturnType<typeof minimalBundleContent>['lessons']
  },
) {
  const content = minimalBundleContent()
  return fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      meta: { ...content.meta, substrand_id: `99.1.${plan}` },
      lessonPlan: plan,
      subjectGrade: fx.subjectGrade.id,
      author: fx.users.editor.id,
      sourceVersion: parent,
      title: `${MARK}Plan ${plan} version ${semver}`,
      semver,
      ...extra,
    } as never,
  })
}

async function createFile(title: string, plan: number, lessonNumber?: number) {
  return fx.payload.create({
    collection: 'supporting-files',
    user: fx.users.siteAdmin,
    data: { lessonPlan: plan, title, kind: 'quick-check', lessonNumber },
    file: { name: 'worksheet.pdf', mimetype: 'application/pdf', data: bytes, size: bytes.length },
  })
}

async function createDeckOnPlan(plan: number, title: string, lessonNumber = 1) {
  return fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: plan,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber,
      substrandId: `99.1.${plan}`,
      title: `${MARK}${title}`,
      importFingerprint: 'held-test',
    },
  })
}

async function createDeckVersion(
  deck: number,
  semver: string,
  sourceVersion?: number,
  author = fx.users.editor.id,
  handouts?: Record<string, unknown>,
) {
  return fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck,
      semver,
      subjectGrade: fx.subjectGrade.id,
      author,
      sourceVersion,
      spec: storeDeckSpec(pilotDeckSpec()),
      ...(handouts ? storeDeckAids(handouts) : {}),
    } as never,
  })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterAll(async () => {
  vi.restoreAllMocks()
  await fx?.teardown()
})

// Issue 1183: a held item can only go back under the same subject-grade ID.
it('keeps a subject and grade while Recently deleted can still restore its items', async () => {
  const subject = await fx.payload.create({
    collection: 'subjects',
    data: { name: `${MARK}Subject with held items` },
  })
  const grade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: subject.id, grade: 10 },
  })
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Only plan of its grade`, subjectGrade: grade.id },
  })
  const file = await createFile(`${MARK}Worksheet of the only plan`, plan.id)

  const remove = async (collection: 'lesson-plans' | 'supporting-files', id: number) =>
    fx.payload.delete({ collection, id, req: await caller() })
  const removeGrade = async () =>
    fx.payload.delete({ collection: 'subject-grades', id: grade.id, req: await caller() })
  const age = (id: string, days: number) =>
    drizzleOf(fx.payload).execute(sql`
      UPDATE recently_deleted SET deleted_at = deleted_at - make_interval(days => ${days}::int)
      WHERE id = ${id}
    `)
  const lastDay = ({ deletedAt }: { deletedAt: string }) =>
    new Intl.DateTimeFormat('en-KE', { dateStyle: 'medium', timeZone: 'Africa/Nairobi' }).format(
      Date.parse(deletedAt) + deletedItemsRetentionDays * 86_400_000,
    )

  // The older file is held with the plan: the message counts both and gives the later date.
  await remove('supporting-files', file.id)
  await age((await held(file.title)).id, 1)
  const original = await snapshot('lesson-plans', plan.id)
  await remove('lesson-plans', plan.id)
  const heldPlan = await held(plan.title)
  await expect(removeGrade()).rejects.toMatchObject({
    status: 409,
    message: `2 deleted items for this subject and grade can still be restored from Manage → Recently deleted, until ${lastDay(heldPlan)}. Restore them, or delete this subject and grade after that date.`,
  })

  // The refusal kept the way back.
  expect((await restore(heldPlan.id)).status).toBe(200)
  expect(await snapshot('lesson-plans', plan.id)).toEqual(original)

  // One expired item does not free the grade while the other can still be restored.
  await remove('lesson-plans', plan.id)
  await age((await held(plan.title)).id, deletedItemsRetentionDays + 1)
  const heldFile = await held(file.title)
  await expect(removeGrade()).rejects.toMatchObject({
    status: 409,
    message: `1 deleted item for this subject and grade can still be restored from Manage → Recently deleted, until ${lastDay(heldFile)}. Restore it, or delete this subject and grade after that date.`,
  })

  // Both rows are still there, only past the retention period.
  await age(heldFile.id, deletedItemsRetentionDays)
  await removeGrade()
  const { totalDocs } = await fx.payload.count({
    collection: 'subject-grades',
    where: { id: { equals: grade.id } },
  })
  expect(totalDocs).toBe(0)
})

// `scripts/roundtrip-regression.ts` cleans up after itself this way, on databases people use.
it('discards the hold of one record only, never another item in the same grade', async () => {
  const own = await createPlan('Own plan of a script')
  const ownVersion = await createLessonVersion('1.0.0', own.id, null)
  const other = await createPlan('Plan someone else deleted')
  const otherVersion = await createLessonVersion('1.0.0', other.id, null)
  const otherFile = await createFile(`${MARK}Worksheet someone else deleted`, other.id)
  for (const [collection, id] of [
    ['lesson-bundle-versions', ownVersion.id],
    ['lesson-plans', own.id],
    ['lesson-bundle-versions', otherVersion.id],
    ['supporting-files', otherFile.id],
    ['lesson-plans', other.id],
  ] as const) {
    await fx.payload.delete({ collection, id, req: await caller() })
  }
  // IDs repeat across collections: a presentation with the script's plan ID is another item.
  const sameId = `${MARK}Presentation with the same ID`
  await drizzleOf(fx.payload).execute(sql`
    INSERT INTO recently_deleted (id, kind, subject_grade, title, snapshot)
    VALUES (gen_random_uuid(), 'decks', ${fx.subjectGrade.id}, ${sameId},
      ${JSON.stringify({ decks: [{ id: own.id }] })}::jsonb)
  `)
  const others = [other.title, otherVersion.title, otherFile.title, sameId].sort()
  const titles = async () =>
    (await listDeletedItems(await caller()))
      .map(({ title }) => title)
      .filter((title) => [...others, own.title, ownVersion.title].includes(title))
      .sort()
  expect(await titles()).toEqual([...others, own.title, ownVersion.title].sort())

  expect(await discardHoldOf(fx.payload, 'lesson-bundle-versions', ownVersion.id)).toBe(1)
  expect(await discardHoldOf(fx.payload, 'lesson-plans', own.id)).toBe(1)
  expect(await titles()).toEqual(others)
  expect((await restore((await held(other.title)).id)).status).toBe(200)
})

it('clears the held items of a test grade and hands their files to the cleanup job', async () => {
  const grade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 9 },
  })
  const plan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Plan of a cleared grade`, subjectGrade: grade.id },
  })
  const cleared = await createFile(`${MARK}Worksheet of a cleared grade`, plan.id)
  const kept = await createFile(
    `${MARK}Worksheet of another grade`,
    (await createPlan('Plan of another grade')).id,
  )
  for (const { id } of [cleared, kept]) {
    await fx.payload.delete({ collection: 'supporting-files', id, req: await caller() })
  }
  await fx.payload.delete({ collection: 'lesson-plans', id: plan.id, req: await caller() })

  await clearHeldItems(fx.payload, [grade.id])
  await fx.payload.delete({ collection: 'subject-grades', id: grade.id, req: await caller() })
  await purgeDeletedItems(fx.payload)
  await expect(readFile(supportingFilePath(fx.payload, cleared.filename))).rejects.toMatchObject({
    code: 'ENOENT',
  })
  expect(await readFile(supportingFilePath(fx.payload, kept.filename))).toEqual(bytes)
  await held(kept.title)
})

it('backfills held versions and lists only the items each role can restore', async () => {
  const req = await caller()
  const grade = fx.subjectGrade.id
  const { id: outsideGrade } = await fx.payload.create({
    collection: 'subject-grades',
    data: { grade: 11, subject: fx.subject.id },
  })
  const author = fx.users.editor.id
  const prefix = `${MARK}Held before migration: `
  const replacedAt = new Date().toISOString()
  const fixtures = [
    ['Own plan version', 'lesson-bundle-versions', grade, author, null],
    ['Own presentation version', 'deck-versions', grade, author, undefined],
    ['Version by someone else', 'deck-versions', grade, fx.users.siteAdmin.id, null],
    ['Version without an author', 'lesson-bundle-versions', grade, null, null],
    ['Supporting file', 'supporting-files', grade, author, undefined],
    ['Own version outside scope', 'lesson-bundle-versions', outsideGrade, author, null],
    ['File outside scope', 'supporting-files', outsideGrade, author, undefined],
    ['Whole plan', 'lesson-plans', grade, author, undefined],
    ['Whole presentation', 'decks', grade, author, undefined],
    ['Replaced plan version', 'lesson-bundle-versions', grade, author, replacedAt],
    ['Replaced presentation version', 'deck-versions', grade, author, replacedAt],
  ] as const

  expect(await initTransaction(req)).toBe(true)
  try {
    // Roll back the DDL and the fixtures together so other suites keep their held copies.
    const db = await txDb(req, { requireTransaction: true })
    const args = { db, payload: fx.payload, req } as Parameters<typeof up>[0]
    await down(args)
    for (const [title, kind, subjectGrade, owner, timestamp] of fixtures) {
      await db.execute(sql`
        INSERT INTO recently_deleted (id, kind, subject_grade, author, title, snapshot)
        VALUES (gen_random_uuid(), ${kind}, ${subjectGrade}, ${owner}, ${prefix + title},
          ${JSON.stringify({ [kind]: [{ id: 1, replacedAt: timestamp }] })}::jsonb)
      `)
    }
    await up(args)

    const backfilled = rowsOf<{ title: string; replaced: boolean }>(
      await db.execute(sql`
        SELECT title, replaced FROM recently_deleted WHERE title LIKE ${`${prefix}%`}
      `),
    )
    expect(Object.fromEntries(backfilled.map(({ title, replaced }) => [title, replaced]))).toEqual(
      Object.fromEntries(
        fixtures.map(([title, , , , timestamp]) => [prefix + title, timestamp != null]),
      ),
    )

    const scopedTitles = async (user: PayloadRequest['user']) =>
      (await listDeletedItems({ ...req, user }))
        .filter(({ title }) => title.startsWith(prefix))
        .map(({ title }) => title.slice(prefix.length))
        .sort()

    const own = ['Own plan version', 'Own presentation version']
    const administered = [
      ...own,
      'Supporting file',
      'Version by someone else',
      'Version without an author',
    ]
    expect(await scopedTitles((await caller('editor')).user)).toEqual(own.sort())
    expect(await scopedTitles((await caller('subjectAdmin')).user)).toEqual(administered.sort())
    expect(await scopedTitles(req.user)).toEqual(fixtures.map(([title]) => title).sort())
    expect(await scopedTitles((await caller('teacher')).user)).toEqual([])
  } finally {
    await killTransaction(req)
  }
})

it('fills in what the list shows for items held before the details migration', async () => {
  const req = await caller()
  const prefix = `${MARK}Held before details: `
  const held = [
    [
      'plan',
      'lesson-plans',
      {
        'lesson-plans': [
          {
            id: 1,
            aresUnitId: `${MARK}unit`,
            officialVersion: 900_000_013,
            officialChangedFrom: 900_000_012,
          },
        ],
        'lesson-bundle-versions': [
          { id: 900_000_010, semver: '1.0.0', sourceVersion: null },
          { id: 900_000_011, semver: '1.0.1', sourceVersion: 900_000_010 },
          { id: 900_000_012, semver: '1.0.2' },
          { id: 900_000_013, semver: '1.0.3' },
        ],
        decks: [{ id: 1, officialVersion: 900_000_021 }],
        'deck-versions': [
          { id: 900_000_020, semver: '1.0.0' },
          { id: 900_000_021, semver: '1.1.0' },
          { id: 900_000_022, semver: '1.1.1' },
        ],
      },
    ],
    [
      'presentation',
      'decks',
      {
        decks: [{ id: 1, officialVersion: 900_000_033 }],
        'deck-versions': [
          { id: 900_000_030, semver: '1.0.0' },
          { id: 900_000_031, semver: '1.1.0' },
          { id: 900_000_032, semver: '1.1.1' },
          // A replacement is based on the Official it replaced.
          { id: 900_000_033, semver: '1.0.0', sourceVersion: 900_000_031 },
        ],
      },
    ],
    [
      'previous Official',
      'lesson-bundle-versions',
      {
        'lesson-bundle-versions': [{ id: 900_000_001 }],
        previousOfficial: { official_version_id: 2, changed_at: null },
      },
    ],
    // IDs no live version has: only what each held copy says may mark it.
    ['version', 'deck-versions', { 'deck-versions': [{ id: 900_000_001, semver: '1.1.0' }] }],
    ['first upload', 'deck-versions', { 'deck-versions': [{ id: 900_000_002, semver: '1.0.0' }] }],
    ['file', 'supporting-files', { 'supporting-files': [{ id: 1, kind: 'answer-key' }] }],
  ] as const

  expect(await initTransaction(req)).toBe(true)
  try {
    const db = await txDb(req, { requireTransaction: true })
    const args = { db, payload: fx.payload, req } as Parameters<typeof up>[0]
    await details.down(args)
    for (const [title, kind, stored] of held) {
      await db.execute(sql`
        INSERT INTO recently_deleted (id, kind, subject_grade, title, snapshot)
        VALUES (gen_random_uuid(), ${kind}, ${fx.subjectGrade.id}, ${prefix + title},
          ${JSON.stringify(stored)}::jsonb)
      `)
    }
    await details.up(args)
    const rows = rowsOf(
      await db.execute(sql`
        SELECT title, versions, was_official, document_kind, ares_unit_id
        FROM recently_deleted WHERE title LIKE ${`${prefix}%`}
      `),
    )
    expect(
      Object.fromEntries(
        rows.map((row) => [
          String(row.title).slice(prefix.length),
          [row.versions, row.was_official, row.document_kind, row.ares_unit_id],
        ]),
      ),
    ).toEqual({
      plan: [4, false, null, `${MARK}unit`],
      presentation: [4, false, null, null],
      'previous Official': [null, true, null, null],
      version: [null, false, null, null],
      'first upload': [null, true, null, null],
      file: [null, false, 'answer-key', null],
    })
    // Whole items come back without the hook, so the versions inside them are marked here.
    const history = rowsOf<{ version: string }>(
      await db.execute(sql`SELECT version FROM official_history WHERE version LIKE '%:9000000__'`),
    )
    expect(history.map(({ version }) => version).sort()).toEqual([
      'deck-versions:900000002',
      'deck-versions:900000020',
      'deck-versions:900000021',
      'deck-versions:900000030',
      'deck-versions:900000031',
      'deck-versions:900000033',
      'lesson-bundle-versions:900000001',
      'lesson-bundle-versions:900000010',
      'lesson-bundle-versions:900000012',
      'lesson-bundle-versions:900000013',
    ])
  } finally {
    await killTransaction(req)
  }
})

it('restores a lesson version with its native fields and ancestry, leaving it Not Official', async () => {
  const { plan, official } = await createPlanWithOfficial('Plan with private drafts')
  const version = await createLessonVersion('5.0.1', plan.id, official.id)
  const before = await snapshot('lesson-bundle-versions', version.id)
  const { startFor, captureFor, countRows } = recoveryHarness(() => ({
    ...fx,
    plan,
    version: official,
  }))
  const session = await startFor(version.id)
  expect(
    (await captureFor(version.id, session.generation, session.revision, formDoc('My draft'))).ok,
  ).toBe(true)
  expect(await countRows(version.id)).toBe(1)
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: version.id,
    req: await caller(),
  })
  const item = await held(version.title, version.semver)
  expect(await snapshot('lesson-bundle-versions', version.id)).toBeUndefined()
  expect((await restore(item.id)).status).toBe(200)
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(before)
  expect(await countRows(version.id)).toBe(0)
  expect((await snapshot('lesson-plans', plan.id)).officialVersion).toBe(official.id)
  await expect(restore(item.id)).rejects.toMatchObject({ status: 404 })
})

// Issue 1052: saving never deletes the version being edited, even with a checked recovery token,
// and Recently deleted gets nothing.
it('keeps the source when saving as a new version and holds nothing', async () => {
  const { plan, official } = await createPlanWithOfficial('Plan for Save as new version')
  const version = await createLessonVersion('6.0.0', plan.id, official.id)
  const original = await snapshot('lesson-bundle-versions', version.id)
  const { startFor } = recoveryHarness(() => ({ ...fx, plan, version: official }))
  const token = await startFor(version.id, { sourceUpdatedAt: version.updatedAt })
  const form = new FormData()
  form.set(
    'data',
    JSON.stringify({
      ...version,
      lessons: version.lessons!.map((lesson) => ({ ...lesson, overview: 'A revised overview' })),
    }),
  )
  form.set('recoveryGeneration', String(token.generation))
  form.set('recoveryExpectedRevision', String(token.revision))
  const req = await caller('editor')
  req.formData = async () => form
  req.routeParams = { id: String(version.id) }
  req.query = {}
  const response = await saveAsNewEndpoint.handler(req)
  expect(response.status).toBe(200)
  const saved = (await response.json()).id as number

  expect((await snapshot('lesson-bundle-versions', saved)).sourceVersion).toBe(version.id)
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(original)
  expect(
    (await listDeletedItems(await caller())).some(({ title }) => title === version.title),
  ).toBe(false)
})

// Issue 1052: Make Official never deletes the previous Official. Deleting it afterwards on purpose
// still goes to Recently deleted and restores as Not Official.
it('keeps the previous Official on Make Official; a later delete holds it and restores it as Not Official', async () => {
  const { plan, official: previous } = await createPlanWithOfficial('Plan for Make Official')
  const original = await snapshot('lesson-bundle-versions', previous.id)
  const next = await createLessonVersion('6.1.0', plan.id, previous.id)
  const req = await caller('subjectAdmin')
  req.routeParams = { id: String(next.id) }
  req.query = {}
  const response = await makeOfficialEndpoint.handler(req)
  expect(response.status).toBe(200)
  expect(await response.json()).toEqual({ ok: true, officialVersion: next.id })

  expect(await snapshot('lesson-plans', plan.id)).toMatchObject({
    officialVersion: next.id,
    officialChangedFrom: previous.id,
  })
  expect(await snapshot('lesson-bundle-versions', previous.id)).toEqual(original)
  expect(
    (await listDeletedItems(await caller())).some(({ title }) => title === previous.title),
  ).toBe(false)

  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: previous.id,
    req: await caller('subjectAdmin'),
  })
  expect((await snapshot('lesson-plans', plan.id)).officialChangedFrom).toBeNull()
  const item = await held(previous.title, previous.semver)
  expect(item).toMatchObject({
    deletedBy: fx.users.subjectAdmin.name,
    subjectGrade: fx.subjectGrade.displayName,
    versions: null,
    wasOfficial: true,
  })
  expect((await restore(item.id)).status).toBe(200)
  expect(await snapshot('lesson-bundle-versions', previous.id)).toEqual(original)
  expect(await snapshot('lesson-plans', plan.id)).toMatchObject({
    officialVersion: next.id,
    officialChangedFrom: previous.id,
  })

  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: previous.id,
    req: await caller(),
  })
  const later = await createLessonVersion('6.1.1', plan.id, next.id)
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: later.id },
  })
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: next.id,
    req: await caller(),
  })
  const newerAudit = await snapshot('lesson-plans', plan.id)
  expect(newerAudit).toMatchObject({ officialVersion: later.id, officialChangedFrom: null })
  expect((await restore((await held(previous.title, previous.semver)).id)).status).toBe(200)
  expect(await snapshot('lesson-plans', plan.id)).toEqual(newerAudit)
})

it.each(['lesson-bundle-versions', 'deck-versions'] as const)(
  'marks every deleted version that was ever Official, and no other: %s',
  async (collection) => {
    const plan = await createPlan(`Plan for past Officials (${collection})`)
    const parent =
      collection === 'deck-versions' ? await createDeckOnPlan(plan.id, 'Past Officials') : plan
    const create = (semver: string) =>
      collection === 'deck-versions'
        ? createDeckVersion(parent.id, semver)
        : createLessonVersion(semver, plan.id, null)
    const makeOfficial = async (officialVersion: number) => {
      const args = { id: parent.id, data: { officialVersion } }
      await (collection === 'deck-versions'
        ? fx.payload.update({ collection: 'decks', ...args })
        : fx.payload.update({ collection: 'lesson-plans', ...args }))
    }
    const remove = async ({ id }: { id: number }, semver: string) => {
      await fx.payload.delete({ collection, id, req: await caller() })
      return held(
        collection === 'deck-versions' ? parent.title : `${MARK}Plan ${plan.id} version ${semver}`,
        semver,
      )
    }

    const first = await create('7.0.0')
    const second = await create('7.0.1')
    const third = await create('7.0.2')
    const never = await create('7.0.3')
    for (const { id } of [first, second, third]) await makeOfficial(id)

    // Two changes of Official ago, one change ago, and never.
    const oldest = await remove(first, '7.0.0')
    expect(oldest.wasOfficial).toBe(true)
    expect((await remove(second, '7.0.1')).wasOfficial).toBe(true)
    expect((await remove(never, '7.0.3')).wasOfficial).toBe(false)
    // Still known after a restore.
    expect((await restore(oldest.id)).status).toBe(200)
    expect((await remove(first, '7.0.0')).wasOfficial).toBe(true)
  },
)

describe.each(['lesson plan', 'presentation'] as const)(
  'uploading a %s with a held version',
  (kind) => {
    async function seed(scenario: string) {
      const presentation = kind === 'presentation'
      const collection: DeletedKind = presentation ? 'deck-versions' : 'lesson-bundle-versions'
      const parents = presentation ? 'decks' : 'lesson-plans'
      const title = `${MARK}Held upload ${kind} ${scenario}`
      const plan = presentation ? (await createPlanWithOfficial(title)).plan : undefined
      const { meta, lessons } = minimalBundleContent()
      async function review(release: string, planUpdate: PlanUpdate = 'add-version') {
        const file = presentation
          ? uploadJson('L1.spec.json', {
              ...pilotDeckSpec(),
              lesson_title_short: title,
              lesson_oneliner: release,
            })
          : uploadJson('plan.json', {
              schemaVersion: '1.0.0',
              META: {
                ...meta,
                subject: fx.subject.name,
                grade: fx.subjectGrade.grade,
                substrand_id: `99.1480.${scenario}`,
                titleDoc: title,
              },
              UNIT: null,
              LESSONS: [
                {
                  ...lessons[0],
                  number: 1,
                  overview: release,
                  resourceLinks: minimalResourceLinks(),
                },
              ],
              FINAL_EXPLANATION: null,
              SUMMARY_TABLE: null,
            })
        const req = await caller()
        const { inputs, digest } = await readAresUpload([file])
        const choices = {
          destinations: plan ? { [inputs[0].id]: { plan: plan.id, lesson: 1 } } : {},
          replace: [],
          replaceAll: true,
          planUpdate,
        }
        const check = () => checkAresUpload(req, inputs, digest, choices)
        const checked = await check()
        return {
          row: checked.report.rows[0],
          commit: (afterRecheck?: () => Promise<void>) =>
            commitAresUpload(checked, selectedRows(checked.report.rows, choices), async () => {
              const current = await check()
              await afterRecheck?.()
              return current
            }),
        }
      }
      const first = await (await review('First release')).commit()
      const parent = plan
        ? (await fixtureDeck(fx.payload, plan.id, 1)).id
        : first.messages.bundles[0].id
      const current = () => snapshot(parents, parent)
      const currentVersion = async () =>
        snapshot(collection, relId((await current()).officialVersion)!)
      const original = await currentVersion()
      await (await review('Second release')).commit()
      const second = await currentVersion()
      expect(second).toMatchObject({ semver: '2.0.0' })
      await fx.payload.update({
        collection: parents,
        id: parent,
        data: { officialVersion: original.id },
      })
      const removeSecond = () =>
        fx.payload.delete({ collection, id: second.id, user: fx.users.siteAdmin })
      await removeSecond()
      const hold = await held(presentation ? title : (second.title as string), '2.0.0')
      return { collection, current, currentVersion, hold, parent, removeSecond, review, second }
    }

    it('adds 3.0.0, restores 2.0.0 and can start a new round', async () => {
      const { collection, currentVersion, hold, removeSecond, review, second } =
        await seed('restore')
      const add = await review('Third release')
      expect(add.row).toMatchObject({ planUpdate: { nextVersion: '3.0.0' } })
      await add.commit()
      const third = await currentVersion()
      expect(third).toMatchObject({ semver: '3.0.0', round: 1 })
      expect((await restore(hold.id)).status).toBe(200)
      expect(await snapshot(collection, second.id)).toMatchObject({ semver: '2.0.0', round: 1 })
      expect(await currentVersion()).toMatchObject({ id: third.id })

      await removeSecond()
      const replace = await review('Replacement release', 'replace')
      expect(replace.row.detail).toContain('with a new version 1.0.0')
      await replace.commit()
      expect(await currentVersion()).toMatchObject({ semver: '1.0.0', round: 2 })
      const next = await review('Release after Replace')
      expect(next.row).toMatchObject({ planUpdate: { nextVersion: '2.0.0' } })
      await next.commit()
      expect(await currentVersion()).toMatchObject({ semver: '2.0.0', round: 2 })
    }, 120_000)

    it.each(['before the locked recheck', 'after the locked recheck'] as const)(
      'refuses a stale review when the hold is purged %s and frees the number',
      async (when) => {
        const { collection, current, currentVersion, parent, review, second } = await seed(when)
        const release = 'Release after the deleted one'
        const checked = await review(release)
        expect(checked.row).toMatchObject({ planUpdate: { nextVersion: '3.0.0' } })
        const purge = async () => {
          expect(await discardHoldOf(fx.payload, collection, second.id)).toBe(1)
        }
        const count = () =>
          fx.payload.count({
            collection,
            where: { [kind === 'presentation' ? 'deck' : 'lessonPlan']: { equals: parent } },
          })
        const before = await current()
        const countBefore = await count()
        if (when === 'before the locked recheck') await purge()
        await expect(
          checked.commit(when === 'after the locked recheck' ? purge : undefined),
        ).rejects.toThrow('Check the files again.')
        expect(await count()).toEqual(countBefore)
        expect(await current()).toEqual(before)

        const fresh = await review(release)
        expect(fresh.row).toMatchObject({ planUpdate: { nextVersion: '2.0.0' } })
        await fresh.commit()
        expect(await currentVersion()).toMatchObject({ semver: '2.0.0', round: 1 })
      },
      120_000,
    )
  },
)

it('keeps the whole presentation on replacement and holds nothing (issue 772)', async () => {
  const { plan, official: planVersion } = await createPlanWithOfficial(
    'Plan for presentation replacement',
  )
  const raw = (title: string) => ({ ...pilotDeckSpec(), lesson_title_short: title })
  const importPresentation = (title: string, role: RoleKey, replace = false) =>
    importDeckFixture(
      async (form) => {
        const req = await caller(role)
        Object.assign(req, { headers: new Headers(), formData: async () => form })
        return uploadAresFilesEndpoint.handler(req)
      },
      [uploadJson('L1.spec.json', raw(title))],
      plan.id,
      replace ? { planUpdate: 'replace', replaceAll: true } : {},
      fx.password,
    )
  const title = `${MARK}Original upload`
  const replacementTitle = `${MARK}Replacement upload`
  expect((await importPresentation(title, 'subjectAdmin')).imported).toHaveLength(1)
  const deck = await fixtureDeck(fx.payload, plan.id, 1)
  const { id } = deck
  const original = await snapshot('decks', id)
  const officialId = relId(original.officialVersion)!
  const official = await snapshot('deck-versions', officialId)
  const saved = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: id,
      subjectGrade: fx.subjectGrade.id,
      author: fx.users.editor.id,
      sourceVersion: officialId,
      semver: '1.0.1',
      spec: storeDeckSpec({ ...pilotDeckSpec(), lesson_oneliner: 'A saved teaching note.' }),
    } as never,
  })
  const savedBefore = await snapshot('deck-versions', saved.id)

  const before = new Set((await listDeletedItems(await caller())).map((item) => item.id))
  const req = await caller()
  expect(await initTransaction(req)).toBe(true)
  try {
    // The endpoint owns its transaction. Exercise its shared writer in a transaction we can roll back.
    const spec = raw(replacementTitle)
    await writeImportDeck(
      req,
      {
        lessonPlan: plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: planVersion.meta!.substrand_id!,
        lessonNumber: 1,
      },
      { title: replacementTitle, raw: spec, lessonNumber: 1, artIds: deckArtIds(spec) },
      { deck, update: 'replace' },
    )
    expect(await snapshot('decks', id, req)).toMatchObject({ id, round: 2 })
  } finally {
    await killTransaction(req)
  }
  expect(await snapshot('decks', id)).toEqual(original)
  expect(await snapshot('deck-versions', officialId)).toEqual(official)
  expect(await snapshot('deck-versions', saved.id)).toEqual(savedBefore)

  // A replacement deletes nothing: the presentation stays, its import is replaced (kept out of
  // sight), the person's version is untouched, and Recently deleted has nothing new.
  const replacement = await importPresentation(replacementTitle, 'siteAdmin', true)
  expect(replacement.rows).toMatchObject([{ status: 'replace' }])
  expect(replacement.imported).toHaveLength(1)
  expect(await snapshot('decks', id)).toMatchObject({ uid: original.uid, round: 2 })
  expect(await snapshot('deck-versions', officialId)).toMatchObject({
    replacedAt: expect.any(String),
  })
  expect(await snapshot('deck-versions', saved.id)).toEqual(savedBefore)
  expect((await listDeletedItems(await caller())).filter((item) => !before.has(item.id))).toEqual(
    [],
  )
})

it('holds a presentation and a supporting file deleted from Manage after their lessons are removed', async () => {
  const { plan } = await createPlanWithOfficial('Plan with removed documents')
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: plan.id,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber: 1,
      substrandId: 'removed-test',
      title: `${MARK}Removed presentation`,
      importFingerprint: 'removed-test',
    },
  })
  const file = await createFile(`${MARK}Removed supporting file`, plan.id)
  const db = drizzleOf(fx.payload)
  await db.execute(
    sql`UPDATE decks SET lesson_number = NULL, lesson_key = 'removed' WHERE id = ${deck.id}`,
  )
  await db.execute(
    sql`UPDATE supporting_files SET lesson_number = NULL, lesson_key = 'removed' WHERE id = ${file.id}`,
  )
  for (const [collection, doc, role] of [
    ['decks', deck, 'siteAdmin'],
    ['supporting-files', file, 'subjectAdmin'],
  ] as const) {
    const before = await snapshot(collection, doc.id)
    const remove = async (req: PayloadRequest) => {
      req.routeParams = { id: String(doc.id) }
      req.query = { plan: String(plan.id) }
      const response = await manageRemovedDocumentEndpoint(collection, 'delete').handler(req)
      expect(response.status).toBe(200)
    }
    const req = await caller(role)
    expect(await initTransaction(req)).toBe(true)
    try {
      await remove(req)
      expect(await snapshot(collection, doc.id, req)).toBeUndefined()
      expect(await listDeletedItems(req)).toContainEqual(
        expect.objectContaining({ title: doc.title, kind: collection }),
      )
    } finally {
      await killTransaction(req)
    }
    expect(await snapshot(collection, doc.id)).toEqual(before)
    expect((await listDeletedItems(await caller())).some(({ title }) => title === doc.title)).toBe(
      false,
    )

    await remove(await caller(role))
    expect(await snapshot(collection, doc.id)).toBeUndefined()
    const item = await held(doc.title)
    expect(item).toMatchObject({ kind: collection, deletedBy: fx.users[role].name })
    expect((await restore(item.id)).status).toBe(200)
    expect(await snapshot(collection, doc.id)).toEqual(before)
  }
})

it('holds and restores whole plans from a bulk delete using one transaction for every row', async () => {
  const { plan, official: planOfficial } = await createPlanWithOfficial(
    'First plan in the bulk delete',
  )
  const candidate = await createLessonVersion('5.0.2', plan.id, planOfficial.id)
  const deck = await createDeckOnPlan(plan.id, 'Held presentation')
  const official = await createDeckVersion(deck.id, '1.0.0')
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: official.id },
  })
  const deckCandidate = await createDeckVersion(
    deck.id,
    '1.0.1',
    official.id,
    undefined,
    drawnHandout,
  )
  const deckVersionBefore = await snapshot('deck-versions', deckCandidate.id)
  const derivedDeck = await createDeckVersion(deck.id, '1.0.2', deckCandidate.id)
  const derivedDeckBefore = await snapshot('deck-versions', derivedDeck.id)
  await fx.payload.delete({
    collection: 'deck-versions',
    id: deckCandidate.id,
    req: await caller(),
  })
  expect((await snapshot('deck-versions', derivedDeck.id)).sourceVersion).toBeNull()
  expect((await restore((await held(deck.title, '1.0.1')).id)).status).toBe(200)
  expect(await snapshot('deck-versions', deckCandidate.id)).toEqual(deckVersionBefore)
  expect(
    JSON.stringify(readDeckAidsFile((await snapshot('deck-versions', deckCandidate.id))!)),
  ).toBe(JSON.stringify(drawnHandout))
  expect(await snapshot('deck-versions', derivedDeck.id)).toEqual(derivedDeckBefore)

  const deckWithPointer = await snapshot('decks', deck.id)
  await fx.payload.delete({ collection: 'decks', id: deck.id, req: await caller() })
  expect(await snapshot('deck-versions', official.id)).toBeUndefined()
  expect((await restore((await held(deck.title)).id)).status).toBe(200)
  expect(await snapshot('decks', deck.id)).toEqual(deckWithPointer)

  const file = await createFile(`${MARK}Held with plan`, plan.id)
  const { plan: otherPlan, official: otherVersion } = await createPlanWithOfficial(
    'Second plan in the bulk delete',
  )
  const records = [
    ['lesson-plans', plan.id],
    ['lesson-plans', otherPlan.id],
    ['lesson-bundle-versions', planOfficial.id],
    ['lesson-bundle-versions', otherVersion.id],
    ['lesson-bundle-versions', candidate.id],
    ['decks', deck.id],
    ['deck-versions', official.id],
    ['deck-versions', deckCandidate.id],
    ['deck-versions', derivedDeck.id],
    ['supporting-files', file.id],
  ] as const
  const original = await Promise.all(records.map(([collection, id]) => snapshot(collection, id)))
  const path = supportingFilePath(fx.payload, file.filename)
  const req = await caller()
  expect(await initTransaction(req)).toBe(true)
  const transactionID = await req.transactionID
  const { db } = fx.payload
  const findDocs = db.find.bind(db)
  const deleteDoc = db.deleteOne.bind(db)
  const deleted: [string, unknown][] = []
  // Check before reaching Postgres so losing the transaction fails here instead of waiting on
  // a row lock held by the outer delete. This also catches relationship reads on the pool.
  const find = vi.spyOn(db, 'find').mockImplementation(async (args) => {
    expect(await args.req?.transactionID).toBe(transactionID)
    return findDocs(args)
  })
  const deleteOne = vi.spyOn(db, 'deleteOne').mockImplementation(async (args) => {
    expect(await args.req?.transactionID).toBe(transactionID)
    deleted.push([args.collection, args.where])
    return deleteDoc(args)
  })
  try {
    const result = await fx.payload.delete({
      collection: 'lesson-plans',
      where: { id: { in: [plan.id, otherPlan.id] } },
      req,
    })
    expect(result.errors).toEqual([])
    expect(result.docs.map(({ id }) => id)).toEqual(expect.arrayContaining([plan.id, otherPlan.id]))
    expect(deleted).toHaveLength(records.length)
    expect(deleted).toEqual(
      expect.arrayContaining(
        records.map(([collection, id]) => [collection, { id: { equals: id } }]),
      ),
    )
    expect(req.transactionID).toBe(transactionID)
    const holds = (await listDeletedItems(req)).filter(({ title }) =>
      [plan.title, otherPlan.title, file.title, deck.title].includes(title),
    )
    expect(holds.map(({ title }) => title).sort()).toEqual([plan.title, otherPlan.title].sort())
    await commitTransaction(req)
  } finally {
    deleteOne.mockRestore()
    find.mockRestore()
    await killTransaction(req)
  }
  for (const [collection, id] of records) expect(await snapshot(collection, id)).toBeUndefined()
  expect(await readFile(path)).toEqual(bytes)
  expect((await restore((await held(plan.title)).id)).status).toBe(200)
  expect((await restore((await held(otherPlan.title)).id)).status).toBe(200)
  expect(await Promise.all(records.map(([collection, id]) => snapshot(collection, id)))).toEqual(
    original,
  )
})

it('refuses a reused version number and a missing parent without consuming the hold', async () => {
  const { plan, official } = await createPlanWithOfficial('Plan with a version number clash')
  const version = await createLessonVersion('5.0.3', plan.id, official.id)
  const original = await snapshot('lesson-bundle-versions', version.id)
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: version.id,
    req: await caller(),
  })
  const item = await held(version.title, version.semver)
  const clash = await createLessonVersion(version.semver, plan.id, official.id)
  await expect(restore(item.id)).rejects.toMatchObject({ status: 409, message: /version number/ })
  expect(await snapshot('lesson-bundle-versions', clash.id)).toBeDefined()
  expect(await snapshot('lesson-bundle-versions', version.id)).toBeUndefined()
  await fx.payload.delete({ collection: 'lesson-bundle-versions', id: clash.id })
  await fx.payload.delete({ collection: 'lesson-plans', id: plan.id, req: await caller() })
  await expect(restore(item.id)).rejects.toMatchObject({
    status: 409,
    message: /lesson plan first/,
  })
  expect((await restore((await held(plan.title)).id)).status).toBe(200)
  expect((await restore(item.id)).status).toBe(200)
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(original)
})

it('restores a version and its merge link when another legacy plan uses the same sub-strand', async () => {
  const { plan, official } = await createPlanWithOfficial('First plan in a shared sub-strand')
  const { official: otherOfficial } = await createPlanWithOfficial(
    'Second plan in a shared sub-strand',
  )
  await drizzleOf(fx.payload).execute(sql`UPDATE lesson_bundle_versions
    SET meta_substrand_id = ${official.meta?.substrand_id} WHERE id = ${otherOfficial.id}`)
  const version = await createLessonVersion('1.0.1', plan.id, official.id)
  const merged = await createLessonVersion('1.0.2', plan.id, official.id, {
    mergedFrom: version.id,
  })
  const original = await snapshot('lesson-bundle-versions', version.id)
  const mergedBefore = await snapshot('lesson-bundle-versions', merged.id)
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: version.id,
    req: await caller(),
  })
  expect((await snapshot('lesson-bundle-versions', merged.id)).mergedFrom).toBeNull()
  expect((await restore((await held(version.title, version.semver)).id)).status).toBe(200)
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(original)
  expect(await snapshot('lesson-bundle-versions', merged.id)).toEqual(mergedBefore)
})

it('restores saved versions and the Official change record when their original user is gone', async () => {
  const author = await createUserVerified(fx.payload, {
    email: `${MARK.toLowerCase()}removed-author@example.com`,
    name: `${MARK}Removed author`,
    password: fx.password,
  })
  const { plan, official } = await createPlanWithOfficial('Plan with a removed author')
  const candidate = await createLessonVersion('1.0.1', plan.id, official.id, { author: author.id })
  const deck = await createDeckOnPlan(plan.id, 'Presentation with a removed author')
  const deckOfficial = await createDeckVersion(deck.id, '1.0.0', undefined, author.id)
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: deckOfficial.id },
  })
  await drizzleOf(fx.payload).execute(sql`UPDATE lesson_plans
    SET official_changed_by_id = ${author.id} WHERE id = ${plan.id}`)
  const planBefore = await snapshot('lesson-plans', plan.id)
  const lessonBefore = await snapshot('lesson-bundle-versions', candidate.id)
  const deckBefore = await snapshot('deck-versions', deckOfficial.id)
  expect(planBefore.officialChangedBy).toBe(author.id)
  expect(lessonBefore.author).toBe(author.id)
  expect(deckBefore.author).toBe(author.id)
  await fx.payload.delete({ collection: 'lesson-plans', id: plan.id, req: await caller() })
  await fx.payload.delete({ collection: 'users', id: author.id, req: await caller() })
  expect((await restore((await held(plan.title)).id)).status).toBe(200)
  expect(await snapshot('lesson-plans', plan.id)).toEqual({
    ...planBefore,
    officialChangedBy: null,
  })
  expect(await snapshot('lesson-bundle-versions', candidate.id)).toEqual({
    ...lessonBefore,
    author: null,
  })
  expect(await snapshot('deck-versions', deckOfficial.id)).toEqual({ ...deckBefore, author: null })
})

it('keeps the eligible holds and reports the Official versions refused in a bulk delete', async () => {
  const { plan, official } = await createPlanWithOfficial('Plan for partial bulk deletion')
  const candidate = await createLessonVersion('1.0.1', plan.id, official.id)
  const deck = await createDeckOnPlan(plan.id, 'Presentation for partial bulk deletion')
  const deckOfficial = await createDeckVersion(deck.id, '1.0.0')
  const deckCandidate = await createDeckVersion(deck.id, '1.0.1', deckOfficial.id)
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: deckOfficial.id },
  })
  for (const [collection, officialId, candidateId, title] of [
    ['lesson-bundle-versions', official.id, candidate.id, candidate.title],
    ['deck-versions', deckOfficial.id, deckCandidate.id, deck.title],
  ] as const) {
    const result = await fx.payload.delete({
      collection,
      where: { id: { in: [officialId, candidateId] } },
      req: await caller('subjectAdmin'),
      overrideAccess: false,
      depth: 0,
    })
    expect(result.errors).toEqual([
      expect.objectContaining({ id: officialId, message: expect.stringContaining('Official') }),
    ])
    expect(result.docs.map(({ id }) => id)).toEqual([candidateId])
    expect(await snapshot(collection, officialId)).toBeDefined()
    expect(await snapshot(collection, candidateId)).toBeUndefined()
    expect(await held(title, '1.0.1')).toMatchObject({ kind: collection })
  }
})

it('discards hold markers after rollback when a reused request meets an Official refusal', async () => {
  const { plan, official } = await createPlanWithOfficial('Plan for a delete retry')
  const candidate = await createLessonVersion('1.0.1', plan.id, official.id)
  const req = await caller()
  expect(await initTransaction(req)).toBe(true)
  try {
    await fx.payload.delete({
      collection: 'lesson-bundle-versions',
      id: candidate.id,
      req,
      depth: 0,
    })
  } finally {
    await killTransaction(req)
  }
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: candidate.id },
  })

  const result = await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    where: { id: { in: [official.id, candidate.id] } },
    req,
    depth: 0,
  })
  expect(result.errors).toEqual([
    expect.objectContaining({ id: candidate.id, message: expect.stringContaining('Official') }),
  ])
  expect(result.docs.map(({ id }) => id)).toEqual([official.id])
  expect(await snapshot('lesson-bundle-versions', candidate.id)).toBeDefined()
  expect(await held(official.title, official.semver)).toMatchObject({
    kind: 'lesson-bundle-versions',
  })
})

it.each(['ancestors first', 'descendants first'] as const)(
  'restores source and merge relationships with %s',
  async (order) => {
    const { plan, official } = await createPlanWithOfficial(`Plan for lineage, ${order}`)
    const ancestor = await createLessonVersion('1.0.1', plan.id, official.id)
    const merged = await createLessonVersion('1.0.2', plan.id, official.id)
    const child = await createLessonVersion('1.0.3', plan.id, ancestor.id, {
      mergedFrom: merged.id,
    })
    const deck = await createDeckOnPlan(plan.id, `Presentation for lineage, ${order}`)
    const deckAncestor = await createDeckVersion(deck.id, '1.0.1')
    const deckChild = await createDeckVersion(deck.id, '1.0.2', deckAncestor.id)
    const lessonVersions = [ancestor, merged, child]
    const deckVersions = [deckAncestor, deckChild]

    for (const [collection, versions] of [
      ['lesson-bundle-versions', lessonVersions],
      ['deck-versions', deckVersions],
    ] as const) {
      const before = await Promise.all(versions.map(({ id }) => snapshot(collection, id)))
      const reverse = [...versions].reverse()
      // Force both interleavings of the holds and physical deletes within one transaction.
      const deleteOrder = order === 'ancestors first' ? versions : reverse
      const req = await caller()
      await initTransaction(req)
      try {
        for (const { id } of deleteOrder) {
          await fx.payload.delete({ collection, id, req, depth: 0 })
        }
        await commitTransaction(req)
      } finally {
        await killTransaction(req)
      }
      for (const version of deleteOrder) {
        const title = 'title' in version ? version.title : deck.title
        expect((await restore((await held(title, version.semver)).id)).status).toBe(200)
      }
      expect(await Promise.all(versions.map(({ id }) => snapshot(collection, id)))).toEqual(before)
    }
  },
)

it('rolls back a bulk delete when a nested operation fails', async () => {
  const { plan, official } = await createPlanWithOfficial('Bulk delete plan with a nested failure')
  const version = await createLessonVersion('5.0.6', plan.id, official.id)
  const otherPlan = await createPlan('Bulk delete plan without a nested failure')
  const records = [
    ['lesson-plans', plan.id],
    ['lesson-plans', otherPlan.id],
    ['lesson-bundle-versions', official.id],
    ['lesson-bundle-versions', version.id],
  ] as const
  const before = await Promise.all(records.map(([collection, id]) => snapshot(collection, id)))
  const removeMany = fx.payload.db.deleteMany.bind(fx.payload.db)
  let failed = false
  const failure = vi.spyOn(fx.payload.db, 'deleteMany').mockImplementation((args) => {
    if (
      args.collection === 'payload-preferences' &&
      JSON.stringify(args.where).includes(`collection-lesson-bundle-versions-${version.id}"`)
    ) {
      failed = true
      return Promise.reject(new Error('Could not remove version preferences'))
    }
    return removeMany(args)
  })
  try {
    await expect(
      fx.payload.delete({
        collection: 'lesson-plans',
        where: { id: { in: [plan.id, otherPlan.id] } },
        req: await caller(),
      }),
    ).rejects.toMatchObject({ status: 409 })
  } finally {
    failure.mockRestore()
  }
  expect(failed).toBe(true)
  expect(await Promise.all(records.map(([collection, id]) => snapshot(collection, id)))).toEqual(
    before,
  )
  const items = await listDeletedItems(await caller())
  expect(items.some(({ title }) => title === otherPlan.title || title === plan.title)).toBe(false)
})

it('refuses an occupied worldwide identity and a new upload for the same ARES unit', async () => {
  const { plan, official } = await createPlanWithOfficial('Plan with an ARES identity clash')
  const version = await createLessonVersion('5.0.4', plan.id, official.id)
  const original = await snapshot('lesson-bundle-versions', version.id)
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: version.id,
    req: await caller(),
  })
  const item = await held(version.title, version.semver)
  const other = await createLessonVersion('5.0.5', plan.id, official.id)
  const db = drizzleOf(fx.payload)
  await db.execute(
    sql`UPDATE lesson_bundle_versions SET uid = ${version.uid} WHERE id = ${other.id}`,
  )
  await expect(restore(item.id)).rejects.toMatchObject({ status: 409, message: /identity/ })
  expect(await snapshot('lesson-bundle-versions', version.id)).toBeUndefined()
  expect((await snapshot('lesson-bundle-versions', other.id)).uid).toBe(version.uid)
  await db.execute(sql`UPDATE lesson_bundle_versions SET uid = ${other.uid} WHERE id = ${other.id}`)
  expect((await restore(item.id)).status).toBe(200)
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(original)

  const unit = `ARES-U-${String(plan.id).padStart(8, '0')}`
  await db.execute(sql`UPDATE lesson_plans SET ares_unit_id = ${unit} WHERE id = ${plan.id}`)
  const before = await snapshot('lesson-plans', plan.id)
  await fx.payload.delete({ collection: 'lesson-plans', id: plan.id, req: await caller() })
  const whole = await held(plan.title)
  expect(whole).toMatchObject({ versions: 3, conflict: null })
  const replacement = await createPlan('New upload')
  try {
    await db.execute(
      sql`UPDATE lesson_plans SET ares_unit_id = ${unit} WHERE id = ${replacement.id}`,
    )
    // The list says so before anyone tries, in the words the refused restore uses.
    expect((await held(plan.title)).conflict).toMatch(/ARES unit/)
    await expect(restore(whole.id)).rejects.toMatchObject({ status: 409, message: /ARES unit/ })
    expect(await snapshot('lesson-plans', plan.id)).toBeUndefined()
    expect((await snapshot('lesson-plans', replacement.id)).aresUnitId).toBe(unit)
  } finally {
    await fx.payload.delete({ collection: 'lesson-plans', id: replacement.id })
  }
  expect((await restore(whole.id)).status).toBe(200)
  expect(await snapshot('lesson-plans', plan.id)).toEqual(before)
})

it('restores a supporting file to its renumbered lesson and parks a file whose lesson was removed', async () => {
  const plan = await createPlan('Plan with moved and removed lessons')
  const [lesson] = minimalBundleContent().lessons
  const otherLesson = { ...lesson, title: 'Lesson to remove' }
  const official = await createLessonVersion('1.0.0', plan.id, null, {
    lessons: [lesson, otherLesson],
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: official.id },
  })
  const moved = await createFile(`${MARK}Worksheet for the moved lesson`, plan.id, 1)
  const removed = await createFile(`${MARK}Worksheet for the removed lesson`, plan.id, 2)
  const movedKey = localLessonKey(official, 0)!
  const removedKey = localLessonKey(official, 1)!
  await drizzleOf(fx.payload).execute(
    sql`UPDATE supporting_files SET lesson_key = ${removedKey} WHERE id = ${removed.id}`,
  )
  const movedBefore = await snapshot('supporting-files', moved.id)
  const removedBefore = await snapshot('supporting-files', removed.id)
  expect(movedBefore.lessonKey).toBeNull()
  for (const file of [moved, removed]) {
    await fx.payload.delete({ collection: 'supporting-files', id: file.id, req: await caller() })
  }
  const next = await createLessonVersion('1.0.1', plan.id, official.id, {
    lessons: [{ ...lesson, title: 'New first lesson' }, lesson],
    lessonKeys: ['local:new-first-lesson', movedKey],
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: next.id },
  })
  expect((await restore((await held(moved.title)).id)).status).toBe(200)
  expect((await restore((await held(removed.title)).id)).status).toBe(200)
  expect(await snapshot('supporting-files', moved.id)).toEqual({
    ...movedBefore,
    lessonNumber: 2,
    lessonKey: movedKey,
  })
  expect(await snapshot('supporting-files', removed.id)).toEqual({
    ...removedBefore,
    lessonNumber: null,
  })
})

it('restores moved presentations by lesson identity and parks a presentation for a removed lesson', async () => {
  const plan = await createPlan('Plan with moved and removed presentation lessons')
  const [lesson] = minimalBundleContent().lessons
  const otherLesson = { ...lesson, title: 'Other lesson' }
  const official = await createLessonVersion('1.0.0', plan.id, null, {
    lessons: [lesson, otherLesson, { ...lesson, title: 'Removed lesson' }],
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: official.id },
  })
  const legacy = await createDeckOnPlan(plan.id, 'Moved legacy presentation')
  const keyed = await createDeckOnPlan(plan.id, 'Moved keyed presentation', 2)
  const removed = await createDeckOnPlan(plan.id, 'Presentation for a removed lesson', 3)
  const [legacyKey, keyedKey, removedKey] = [0, 1, 2].map((index) =>
    localLessonKey(official, index)!,
  )
  const db = drizzleOf(fx.payload)
  await db.execute(sql`UPDATE decks SET lesson_key = ${keyedKey} WHERE id = ${keyed.id}`)
  const decks = [legacy, keyed, removed]
  const holds = []
  for (const deck of decks) {
    await fx.payload.delete({ collection: 'decks', id: deck.id, req: await caller() })
    holds.push(await held(deck.title))
  }
  const next = await createLessonVersion('1.0.1', plan.id, official.id, {
    lessons: [otherLesson, { ...lesson, title: 'Replacement lesson' }, lesson],
    lessonKeys: [keyedKey, 'local:replacement', legacyKey],
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: next.id },
  })
  const replacement = await createDeckOnPlan(plan.id, 'Occupant at the new number', 3)
  await db.execute(sql`UPDATE decks SET lesson_key = NULL WHERE id = ${replacement.id}`)
  await expect(restore(holds[0].id)).rejects.toMatchObject({
    status: 409,
    message: 'This lesson already has a presentation.',
  })
  expect(await snapshot('decks', legacy.id)).toBeUndefined()
  expect(await held(legacy.title)).toEqual(holds[0])
  await fx.payload.delete({ collection: 'decks', id: replacement.id, req: await caller() })

  for (const hold of holds) expect((await restore(hold.id)).status).toBe(200)
  expect(await snapshot('decks', legacy.id)).toMatchObject({
    lessonNumber: 3,
    lessonKey: legacyKey,
  })
  expect(await snapshot('decks', keyed.id)).toMatchObject({ lessonNumber: 1, lessonKey: keyedKey })
  expect(await snapshot('decks', removed.id)).toMatchObject({
    lessonNumber: null,
    lessonKey: removedKey,
  })
})

it('rolls back a file deletion with its bytes intact, then restores and finally purges it', async () => {
  const { plan } = await createPlanWithOfficial('Plan with a worksheet to purge')
  const file = await createFile(`${MARK}Worksheet for purge`, plan.id)
  const original = await snapshot('supporting-files', file.id)
  const path = supportingFilePath(fx.payload, file.filename)
  const req = await caller()
  await initTransaction(req)
  try {
    await fx.payload.delete({ collection: 'supporting-files', id: file.id, req })
    expect(await snapshot('supporting-files', file.id, req)).toBeUndefined()
    expect(await readFile(path)).toEqual(bytes)
  } finally {
    await killTransaction(req)
  }
  expect(await snapshot('supporting-files', file.id)).toEqual(original)
  expect((await listDeletedItems(await caller())).some((item) => item.title === file.title)).toBe(
    false,
  )

  await fx.payload.delete({ collection: 'supporting-files', id: file.id, req: await caller() })
  const heldFile = await held(file.title)
  await rename(path, `${path}.moved`)
  try {
    await expect(restore(heldFile.id)).rejects.toMatchObject({ status: 409, message: /missing/ })
    await writeFile(path, bytes.subarray(0, -1))
    await expect(restore(heldFile.id)).rejects.toMatchObject({ status: 409, message: /incomplete/ })
    expect(await snapshot('supporting-files', file.id)).toBeUndefined()
  } finally {
    await rename(`${path}.moved`, path)
  }
  const failedCommit = vi
    .spyOn(fx.payload.db, 'commitTransaction')
    .mockImplementationOnce((id) => fx.payload.db.rollbackTransaction(id))
  try {
    await expect(restore(heldFile.id)).rejects.toMatchObject({ status: 503 })
  } finally {
    failedCommit.mockRestore()
  }
  expect(await snapshot('supporting-files', file.id)).toBeUndefined()
  expect((await restore(heldFile.id)).status).toBe(200)
  expect(await snapshot('supporting-files', file.id)).toEqual(original)
  await fx.payload.delete({ collection: 'supporting-files', id: file.id, req: await caller() })
  const item = await held(file.title)
  await purgeDeletedItems(fx.payload)
  expect(await readFile(path)).toEqual(bytes)
  await drizzleOf(fx.payload).execute(sql`
    UPDATE recently_deleted SET deleted_at = now() - interval '31 days' WHERE id = ${item.id}
  `)
  await purgeDeletedItems(fx.payload)
  await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' })
  await expect(restore(item.id)).rejects.toMatchObject({ status: 404 })
})
