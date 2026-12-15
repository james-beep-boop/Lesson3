/**
 * Issue 908: the background check's "… N of M files" counts the same files as the review's "Found
 * N files": no folders and no Mac system files, and a picture several presentations use once.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import type { PayloadRequest } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { pilotV2Release } from '../helpers/pilotV2Fixture'
import { deckArtIds } from '../../src/decks/spec'
import {
  checkLarge,
  fileWeights,
  type BackgroundUpload,
} from '../../src/ingest/aresUpload/background'
import { disks } from '../../src/ingest/aresUpload/freeSpace'
import { reviewGroups } from '../../src/ingest/aresUpload/reviewGroups'
import type { Upload } from '../../src/ingest/aresUpload/stagedZip'

// No database: the server holds no lesson plans yet.
vi.mock('../../src/ingest/aresUpload/plans', async (original) => ({
  ...(await original<typeof import('../../src/ingest/aresUpload/plans')>()),
  loadOfficialPlans: async () => [],
}))

let directory: string
const realDisks = { ...disks }

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ares-upload-progress-'))
  disks.free = async () => Number.MAX_SAFE_INTEGER
})

afterAll(async () => {
  Object.assign(disks, realDisks)
  await rm(directory, { recursive: true, force: true })
})

const req = {
  user: { id: 1, roles: ['siteAdmin'] },
  payload: { secret: 'progress-test-secret', find: async () => ({ docs: [] }) },
} as unknown as PayloadRequest

/** Checks a ZIP as the background job does, and keeps every total the page was shown. */
async function check(zip: JSZip) {
  await writeFile(join(directory, '0'), await zip.generateAsync({ type: 'nodebuffer' }))
  const upload = {
    id: 'progress',
    owner: 1,
    directory,
    names: ['pkg.zip'],
    checked: false,
    busy: true,
    expiresAt: Date.now() + 60_000,
  } as unknown as Upload
  const shown: { phase: string; total: number }[] = []
  const job = new Proxy(
    {
      action: 'check',
      state: 'running',
      queuedAt: 0,
      phase: 'reading',
      done: 0,
      total: 0,
      counting: 'files',
      choices: { destinations: {}, replace: [] },
      zip: {},
    } as BackgroundUpload,
    {
      set(target, key, value) {
        Reflect.set(target, key, value)
        if (key === 'total') shown.push({ phase: target.phase, total: value })
        return true
      },
    },
  )
  try {
    await checkLarge(req, upload, job)
  } finally {
    await job.zip.file?.close()
  }
  return { job, shown }
}

it('counts the files the review finds, without folders or Mac system files', async () => {
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
    .png()
    .toBuffer()
  const biology = pilotV2Release()
  const [artId] = deckArtIds(biology[1].spec)
  const zip = new JSZip()
  const folder = 'pkg/Biology/SS2.1_Plant_Nutrition'
  zip.file(`${folder}/L01.spec.json`, JSON.stringify(biology[1].spec))
  zip.file(`${folder}/L01.aids.json`, JSON.stringify(biology[1].aids))
  zip.file(`${folder}/L09.spec.json`, JSON.stringify(biology[9].spec))
  zip.file(`${folder}/art/${artId}.png`, png)
  zip.file(`${folder}/L01.buildlog.json`, JSON.stringify({ steps: [] }))
  zip.file(`${folder}/L09.buildlog.json`, 'not JSON')
  zip.file('pkg/Biology/SS1.2_Cell_Division/L09.spec.json', '{ "slides": [')
  zip.folder('pkg/empty')
  for (const name of [
    `__MACOSX/${folder}/._L01.spec.json`,
    `__MACOSX/${folder}/art/._${artId}.png`,
    `${folder}/.DS_Store`,
  ])
    zip.file(name, 'junk')
  // The ZIP really holds folder entries and Mac files.
  const names = Object.keys(zip.files)
  expect(names.filter((name) => name.endsWith('/')).length).toBeGreaterThan(3)
  expect(names.filter((name) => name.includes('__MACOSX')).length).toBeGreaterThan(1)

  const { job, shown } = await check(zip)
  const found = job.report!.rows.length
  expect(found).toBe(7)
  expect(job.report!.systemJunkSkipped).toBe(3)
  expect(shown.map(({ phase }) => phase)).toEqual(['reading', 'checking'])
  for (const { total } of shown) expect(total).toBe(found)
  expect(job.done).toBe(found)
  // Build logs are skipped quietly; a presentation that couldn't be read is named.
  const rows = job.report!.rows
  expect(rows.filter((row) => row.skipped === 'build-log')).toHaveLength(2)
  expect(rows.filter((row) => row.unreadable)).toEqual([
    expect.objectContaining({
      status: 'refused',
      unreadable: 'Biology 1.2 Cell Division, Lesson 9',
    }),
  ])
  expect(rows.filter(({ sentence }) => sentence === "This file couldn't be read.")).toHaveLength(1)
})

it('pairs an unreadable presentation with its handout in a ZIP checked in the background', async () => {
  const biology = 'pkg/Biology/SS1.2_Cell_Division'
  const physics = 'pkg/Physics/SS1.1_Measurement'
  const { 9: ninth } = pilotV2Release()
  const aids = JSON.stringify(ninth.aids)
  const zip = new JSZip()
    .file(`${biology}/L09.spec.json`, '{ "slides": [')
    .file(`${biology}/L09.aids.json`, aids)
    .file(`${physics}/L09.aids.json`, aids)

  const { job } = await check(zip)
  const groups = reviewGroups(job.report!.rows)
  expect(groups.unreadable?.followers.map(({ file }) => file)).toEqual([
    `pkg.zip/${biology}/L09.aids.json`,
  ])
  expect(groups.others.map(({ file }) => file)).toEqual([`pkg.zip/${physics}/L09.aids.json`])
})

it('counts a file that several units check once', () => {
  const file = (id: string) => ({ id }) as never
  expect(
    fileWeights([
      { files: [file('1'), file('2'), file('shared')] },
      { files: [file('3'), file('shared')] },
      { files: [file('shared')] },
    ]),
  ).toEqual([3, 1, 0])
})
