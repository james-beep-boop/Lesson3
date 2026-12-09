import { readFile, rename } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, initTransaction, killTransaction, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { recentlyDeletedEndpoints } from '../../src/endpoints/recentlyDeleted'
import { purgeDeletedItems } from '../../src/jobs/purgeDeletedItems'
import {
  listDeletedItems,
  storedDocs,
  supportingFilePath,
  type DeletedKind,
} from '../../src/lib/deletedItems'
import { drizzleOf } from '../helpers/db'
import { formDoc, recoveryHarness } from '../helpers/editRecovery'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { storeDeckSpec } from '../../src/decks/storage'

let fx: RoleFixture
const bytes = Buffer.from('%PDF-1.4\nHeld worksheet\n%%EOF')

const caller = async () =>
  createLocalReq({ user: { ...fx.users.siteAdmin, collection: 'users' } }, fx.payload)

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

async function createLessonVersion(semver: string, plan = fx.plan.id, parent = fx.version.id) {
  return fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...minimalBundleContent(),
      lessonPlan: plan,
      subjectGrade: fx.subjectGrade.id,
      author: fx.users.editor.id,
      sourceVersion: parent,
      title: `${MARK}Held lesson version ${semver}`,
      semver,
    } as never,
  })
}

async function createFile(title: string) {
  return fx.payload.create({
    collection: 'supporting-files',
    data: { lessonPlan: fx.plan.id, title, kind: 'quick-check' },
    file: { name: 'worksheet.pdf', mimetype: 'application/pdf', data: bytes, size: bytes.length },
  })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)

afterAll(async () => {
  vi.restoreAllMocks()
  await fx?.teardown()
})

it('restores a lesson version with its native fields and ancestry, leaving it Not Official', async () => {
  const version = await createLessonVersion('5.0.1')
  const before = await snapshot('lesson-bundle-versions', version.id)
  const { startFor, captureFor, countRows } = recoveryHarness(() => fx)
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
  expect((await snapshot('lesson-plans', fx.plan.id)).officialVersion).toBe(fx.version.id)
  await expect(restore(item.id)).rejects.toMatchObject({ status: 404 })
})

it('restores a whole plan, including the Official pointer, its presentation and file bytes', async () => {
  const candidate = await createLessonVersion('5.0.2')
  const deck = await fx.payload.create({
    collection: 'decks',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      lessonNumber: 1,
      substrandId: 'held-test',
      title: `${MARK}Held presentation`,
      importFingerprint: 'held-test',
    },
  })
  const official = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      author: fx.users.editor.id,
      semver: '1.0.0',
      spec: storeDeckSpec(pilotDeckSpec()),
    } as never,
  })
  await fx.payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: official.id },
  })
  const deckCandidate = await fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: deck.id,
      subjectGrade: fx.subjectGrade.id,
      author: fx.users.editor.id,
      sourceVersion: official.id,
      semver: '1.0.1',
      spec: storeDeckSpec(pilotDeckSpec()),
    } as never,
  })
  const deckVersionBefore = await snapshot('deck-versions', deckCandidate.id)
  await fx.payload.delete({
    collection: 'deck-versions',
    id: deckCandidate.id,
    req: await caller(),
  })
  expect((await restore((await held(deck.title, '1.0.1')).id)).status).toBe(200)
  expect(await snapshot('deck-versions', deckCandidate.id)).toEqual(deckVersionBefore)

  const deckWithPointer = await snapshot('decks', deck.id)
  await fx.payload.delete({ collection: 'decks', id: deck.id, req: await caller() })
  expect(await snapshot('deck-versions', official.id)).toBeUndefined()
  expect((await restore((await held(deck.title)).id)).status).toBe(200)
  expect(await snapshot('decks', deck.id)).toEqual(deckWithPointer)

  const file = await createFile(`${MARK}Held with plan`)
  const records = [
    ['lesson-plans', fx.plan.id],
    ['lesson-bundle-versions', fx.version.id],
    ['lesson-bundle-versions', candidate.id],
    ['decks', deck.id],
    ['deck-versions', official.id],
    ['deck-versions', deckCandidate.id],
    ['supporting-files', file.id],
  ] as const
  const original = await Promise.all(records.map(([collection, id]) => snapshot(collection, id)))
  const path = supportingFilePath(fx.payload, file.filename)
  await fx.payload.delete({ collection: 'lesson-plans', id: fx.plan.id, req: await caller() })
  for (const [collection, id] of records) expect(await snapshot(collection, id)).toBeUndefined()
  expect(await readFile(path)).toEqual(bytes)
  expect((await restore((await held(fx.plan.title)).id)).status).toBe(200)
  expect(await Promise.all(records.map(([collection, id]) => snapshot(collection, id)))).toEqual(
    original,
  )
})

it('refuses a reused version number and a missing parent without consuming the hold', async () => {
  const version = await createLessonVersion('5.0.3')
  const original = await snapshot('lesson-bundle-versions', version.id)
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: version.id,
    req: await caller(),
  })
  const item = await held(version.title, version.semver)
  const clash = await createLessonVersion(version.semver)
  await expect(restore(item.id)).rejects.toMatchObject({ status: 409, message: /version number/ })
  expect(await snapshot('lesson-bundle-versions', clash.id)).toBeDefined()
  expect(await snapshot('lesson-bundle-versions', version.id)).toBeUndefined()
  await fx.payload.delete({ collection: 'lesson-bundle-versions', id: clash.id })
  await fx.payload.delete({ collection: 'lesson-plans', id: fx.plan.id, req: await caller() })
  await expect(restore(item.id)).rejects.toMatchObject({
    status: 409,
    message: /lesson plan first/,
  })
  await restore((await held(fx.plan.title)).id)
  expect((await restore(item.id)).status).toBe(200)
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(original)
})

it('rolls back a bulk delete when a nested operation fails', async () => {
  const version = await createLessonVersion('5.0.6')
  const before = await snapshot('lesson-bundle-versions', version.id)
  const otherPlan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}Bulk delete other plan`, subjectGrade: fx.subjectGrade.id },
  })
  const removeMany = fx.payload.db.deleteMany.bind(fx.payload.db)
  const failure = vi.spyOn(fx.payload.db, 'deleteMany').mockImplementation((args) => {
    if (
      args.collection === 'payload-preferences' &&
      JSON.stringify(args.where).includes(`collection-lesson-bundle-versions-${version.id}"`)
    ) {
      return Promise.reject(new Error('Could not remove version preferences'))
    }
    return removeMany(args)
  })
  try {
    await expect(
      fx.payload.delete({
        collection: 'lesson-plans',
        where: { id: { in: [fx.plan.id, otherPlan.id] } },
        req: await caller(),
      }),
    ).rejects.toMatchObject({ status: 409 })
  } finally {
    failure.mockRestore()
  }
  expect(await snapshot('lesson-bundle-versions', version.id)).toEqual(before)
  expect(await snapshot('lesson-plans', otherPlan.id)).toBeDefined()
  const items = await listDeletedItems(await caller())
  expect(items.some(({ title }) => title === otherPlan.title || title === fx.plan.title)).toBe(
    false,
  )
})

it('refuses an occupied worldwide identity and a new upload for the same ARES unit', async () => {
  const version = await createLessonVersion('5.0.4')
  const original = await snapshot('lesson-bundle-versions', version.id)
  await fx.payload.delete({
    collection: 'lesson-bundle-versions',
    id: version.id,
    req: await caller(),
  })
  const item = await held(version.title, version.semver)
  const other = await createLessonVersion('5.0.5')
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

  const unit = 'ARES-U-00000693'
  await db.execute(sql`UPDATE lesson_plans SET ares_unit_id = ${unit} WHERE id = ${fx.plan.id}`)
  const before = await snapshot('lesson-plans', fx.plan.id)
  await fx.payload.delete({ collection: 'lesson-plans', id: fx.plan.id, req: await caller() })
  const whole = await held(fx.plan.title)
  const replacement = await fx.payload.create({
    collection: 'lesson-plans',
    data: { title: `${MARK}New upload`, subjectGrade: fx.subjectGrade.id },
  })
  try {
    await db.execute(
      sql`UPDATE lesson_plans SET ares_unit_id = ${unit} WHERE id = ${replacement.id}`,
    )
    await expect(restore(whole.id)).rejects.toMatchObject({ status: 409, message: /ARES unit/ })
    expect(await snapshot('lesson-plans', fx.plan.id)).toBeUndefined()
    expect((await snapshot('lesson-plans', replacement.id)).aresUnitId).toBe(unit)
  } finally {
    await fx.payload.delete({ collection: 'lesson-plans', id: replacement.id })
  }
  expect((await restore(whole.id)).status).toBe(200)
  expect(await snapshot('lesson-plans', fx.plan.id)).toEqual(before)
})

it('rolls back a file deletion with its bytes intact, then restores and finally purges it', async () => {
  const file = await createFile(`${MARK}Worksheet for purge`)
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
