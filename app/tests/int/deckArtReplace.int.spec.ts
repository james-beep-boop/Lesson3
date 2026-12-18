/**
 * Deck pictures replaced by a newer upload stay on disk as held files once that upload commits.
 *
 * The HTTP spec cannot see the app's upload volume, so the disk checks live here: this drives the
 * upload checker and writer in-process, against the same file store they use. MARK-tagged; requires a DB.
 */
import { stat } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import { createLocalReq, type Payload } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { listDeletedItems } from '../../src/lib/deletedItems'
import { deckArtIds } from '../../src/decks/spec.js'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import { noUploadChoices } from '../helpers/aresUpload'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures.js'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const spec = pilotDeckSpec()

let fx: RoleFixture
let payload: Payload
const artIds = [...deckArtIds(spec)]

const png = (background: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background } })
    .png()
    .toBuffer()

/** Upload a ZIP holding the spec and one picture per art id, `colours[id]` or grey. */
async function upload(colours: Record<string, string> = {}) {
  const zip = new JSZip()
  zip.file('L1.spec.json', JSON.stringify(spec))
  for (const id of artIds) zip.file(`art/final/${id}.png`, await png(colours[id] ?? '#777777'))
  const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'pilot.zip')
  const req = await createLocalReq(
    { user: { ...fx.users.subjectAdmin, collection: 'users' } },
    payload,
  )
  const { inputs, digest } = await readAresUpload([file])
  const presentation = inputs.find(({ path }) => path === 'L1.spec.json')!
  const choices = {
    ...noUploadChoices,
    replaceAll: true,
    destinations: { [presentation.id]: { plan: fx.plan.id, lesson: 1 } },
  }
  const check = () => checkAresUpload(req, inputs, digest, choices)
  const checked = await check()
  expect(checked.report.rows.find(({ id }) => id === presentation.id)?.status).toMatch(
    /^(new|unchanged)$/,
  )
  await commitAresUpload(checked, selectedRows(checked.report.rows, choices), check)
}

async function pictures() {
  const { docs } = await payload.find({
    collection: 'supporting-files',
    where: { and: [{ lessonPlan: { equals: fx.plan.id } }, { kind: { equals: 'deck-art' } }] },
    sort: 'id',
    depth: 0,
    pagination: false,
  })
  const staticDir = payload.collections['supporting-files'].config.upload?.staticDir
  if (!staticDir) throw new Error('Supporting files have no upload folder.')
  return docs.map((doc) => ({ ...doc, path: join(staticDir, doc.filename!) }))
}

const onDisk = (path: string) =>
  stat(path).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return false
      throw error
    },
  )

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  expect(artIds.length).toBeGreaterThanOrEqual(3)
}, 60_000)

afterAll(async () => {
  if (!fx) return
  vi.restoreAllMocks()
  await payload.delete({
    collection: 'supporting-files',
    where: { lessonPlan: { equals: fx.plan.id } },
  })
  await fx.teardown()
})

it('holds replaced pictures and keeps their bytes', async () => {
  await upload()
  const first = await pictures()
  expect(first.map(({ title }) => title).sort()).toEqual([...artIds].sort())

  // Same bytes again: nothing new is stored and nothing is removed.
  await upload()
  expect(await pictures()).toEqual(first)

  // Change two of the pictures: each keeps exactly one row, under its new file.
  const [a, b] = artIds as [string, string]
  await upload({ [a]: '#2e7d32', [b]: '#1565c0' })
  const second = await pictures()
  expect(second.map(({ title }) => title).sort()).toEqual([...artIds].sort())
  for (const old of first) {
    const now = second.find(({ title }) => title === old.title)!
    const changed = old.title === a || old.title === b
    expect(now.id !== old.id).toBe(changed)
    expect(await onDisk(old.path)).toBe(true)
    expect(await onDisk(now.path)).toBe(true)
  }

  const req = await createLocalReq(
    { user: { ...fx.users.subjectAdmin, collection: 'users' } },
    payload,
  )
  expect((await listDeletedItems(req)).map(({ title }) => title)).toEqual(
    expect.arrayContaining([a, b]),
  )

  // A third change of the same picture replaces the second one as well.
  await upload({ [a]: '#c62828', [b]: '#1565c0' })
  const third = await pictures()
  expect(third.filter(({ title }) => title === a)).toHaveLength(1)
  expect(await onDisk(second.find(({ title }) => title === a)!.path)).toBe(true)
}, 60_000)

it('keeps the old pictures and their files when the upload rolls back', async () => {
  const before = await pictures()
  const [a, b, c] = artIds as [string, string, string]
  // The first replacement is stored, then the second one fails, as a full disk would.
  const create = payload.create.bind(payload)
  let stored = 0
  const spy = vi.spyOn(payload, 'create').mockImplementation(((args: { collection: string }) => {
    if (args.collection === 'supporting-files' && ++stored === 2) {
      return Promise.reject(new Error('No space left on device'))
    }
    return create(args as never)
  }) as never)
  await expect(upload({ [a]: '#6a1b9a', [b]: '#ef6c00', [c]: '#00838f' })).rejects.toThrow(
    'No space left on device',
  )
  spy.mockRestore()

  const after = await pictures()
  expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id))
  for (const picture of after) expect(await onDisk(picture.path)).toBe(true)
}, 60_000)

it('keeps the old picture when the adapter swallows a failed commit', async () => {
  const before = await pictures()
  const [a] = artIds as [string]
  // The commit resolves but nothing was committed, as when the connection drops before COMMIT.
  vi.spyOn(payload.db, 'commitTransaction').mockImplementationOnce((id) =>
    payload.db.rollbackTransaction(id),
  )
  await upload({ [a]: '#4e342e', [artIds[1]!]: '#1565c0' })
  vi.restoreAllMocks()

  const after = await pictures()
  expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id))
  for (const picture of after) expect(await onDisk(picture.path)).toBe(true)
}, 60_000)

it('finishes an interrupted cleanup on the next upload of the deck, even an identical one', async () => {
  const [a, b] = artIds as [string, string]
  const colours = { [a]: '#ad1457', [b]: '#1565c0' }
  const old = (await pictures()).find(({ title }) => title === a)!
  // Every cleanup delete fails, as when the process stops right after the commit.
  const stopped = vi.spyOn(payload, 'delete').mockRejectedValue(new Error('Process stopped'))
  await upload(colours)
  stopped.mockRestore()
  const kept = (await pictures()).filter(({ title }) => title === a)
  expect(kept.map(({ id }) => id)).toContain(old.id)
  expect(kept).toHaveLength(2)
  expect(await onDisk(old.path)).toBe(true)

  // The same ZIP again stores nothing new, but removes the picture the first upload replaced.
  await upload(colours)
  const now = (await pictures()).filter(({ title }) => title === a)
  expect(now.map(({ id }) => id)).toEqual(
    kept.filter(({ id }) => id !== old.id).map(({ id }) => id),
  )
  expect(await onDisk(old.path)).toBe(true)
}, 60_000)
