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
  runBackgroundUpload,
} from '../../src/ingest/aresUpload/background'
import {
  checkedBackgroundUpload,
  queueBackgroundCheck,
  importWeights,
  queueBackgroundImport,
  type BackgroundUpload,
} from '../../src/ingest/aresUpload/backgroundJobs'
import { disks } from '../../src/ingest/aresUpload/freeSpace'
import { reviewGroups } from '../../src/ingest/aresUpload/reviewGroups'
import {
  appendStagedPart,
  cancelAresUpload,
  startStagedZip,
  type Upload,
} from '../../src/ingest/aresUpload/stagedZip'

vi.mock('payload', async (original) => ({
  ...(await original<typeof import('payload')>()),
  createLocalReq: async (
    { user }: { user: PayloadRequest['user'] },
    payload: PayloadRequest['payload'],
  ) => ({
    user,
    payload,
  }),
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
  user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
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

it('loads Official plans once per check job, including a new check of the same ZIP', async () => {
  const { calls, payload, request, uploadId, choices } = await stageDocuments()
  try {
    for (const source of [{ stagedZip: uploadId }, { uploadId }]) {
      calls.length = 0
      await queueBackgroundCheck(request, source, choices)
      await runBackgroundUpload(payload, uploadId)
      const { job, report } = checkedBackgroundUpload(1, uploadId)!
      expect(job.units).toHaveLength(2)
      expect(report.rows.map(({ status }) => status)).toEqual(['new', 'new'])
      expect(calls).toEqual(['plans'])
    }
  } finally {
    await cancelAresUpload(1, uploadId)
  }
})

it('shares the first Official plan read during import and reloads after each unit takes its locks', async () => {
  const { calls, payload, request, uploadId, choices } = await stageDocuments()
  try {
    await queueBackgroundCheck(request, { stagedZip: uploadId }, choices)
    await runBackgroundUpload(payload, uploadId)
    const checked = checkedBackgroundUpload(1, uploadId)!
    const selected = new Set(checked.report.rows.map(({ id }) => id))
    calls.length = 0
    await queueBackgroundImport(request, checked, choices, selected)
    await runBackgroundUpload(payload, uploadId)
    expect(checked.upload.background?.report?.imported).toEqual([...selected])
    expect(calls).toEqual([
      'plans',
      // The document IDs, the subject and grade, and the plan.
      'lock',
      'lock',
      'lock',
      'locked plans',
      'write',
      'lock',
      'lock',
      'lock',
      'locked plans',
      'write',
    ])
  } finally {
    await cancelAresUpload(1, uploadId)
  }
})

it('counts only the files it imports, the same number as the Import button', async () => {
  const { payload, request, uploadId, choices } = await stageDocuments()
  try {
    await queueBackgroundCheck(request, { stagedZip: uploadId }, choices)
    await runBackgroundUpload(payload, uploadId)
    const checked = checkedBackgroundUpload(1, uploadId)!
    // The check counted both files. The person imports one of them.
    expect(checked.job.total).toBe(2)
    const selected = new Set([checked.report.rows[0].id])
    await queueBackgroundImport(request, checked, choices, selected)
    const job = checked.upload.background!
    expect(job).toMatchObject({ action: 'import', done: 0, total: 1, counting: 'files' })
    await runBackgroundUpload(payload, uploadId)
    expect(job.report?.imported).toEqual([...selected])
    expect(job).toMatchObject({ done: 1, total: 1 })
  } finally {
    await cancelAresUpload(1, uploadId)
  }
})

async function stageDocuments() {
  const calls: string[] = []
  const user = { id: 1, roles: ['siteAdmin'], _verified: true }
  const prefixes = ['Biology_Cells', 'Biology_Plants']
  const payload = {
    secret: 'background-documents-test',
    logger: { error: vi.fn() },
    jobs: { queue: vi.fn() },
    findByID: async () => user,
    find: async ({ collection, req }: { collection: string; req: PayloadRequest }) => {
      if (collection === 'lesson-plans') {
        calls.push(req.transactionID ? 'locked plans' : 'plans')
        return {
          docs: prefixes.map((title, i) => ({
            id: i + 1,
            title,
            officialVersion: i + 1,
            subjectGrade: 1,
          })),
        }
      }
      if (collection === 'lesson-bundle-versions')
        return {
          docs: prefixes.map((filePrefix, i) => ({
            id: i + 1,
            meta: { subject: 'Biology', grade: 10, substrand_id: `1.${i + 1}`, filePrefix },
            lessons: [{ title: 'Introduction' }],
          })),
        }
      return { docs: [] }
    },
    create: async () => {
      calls.push('write')
      return {}
    },
    db: {
      beginTransaction: async () => 'test',
      commitTransaction: async () => {},
      rollbackTransaction: async () => {},
      sessions: { test: { db: { execute: async () => calls.push('lock') } } },
    },
  } as unknown as PayloadRequest['payload']
  const request = { user, payload } as PayloadRequest
  const zip = new JSZip()
  for (const prefix of prefixes) zip.file(`${prefix}_L1_StudentMaterials.pdf`, '%PDF-1.7')
  const archive = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'docs.zip')
  const uploadId = await startStagedZip(1, archive.name, archive.size)
  await appendStagedPart(1, uploadId, 0, archive)
  return { calls, payload, request, uploadId, choices: { destinations: {}, replace: [] } }
}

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

it('counts each selected file once in the import, in the first unit that writes it', () => {
  expect(
    importWeights(
      [{ ids: ['1', '2', 'shared'] }, { ids: ['3', 'shared'] }, { ids: ['4'] }],
      new Set(['2', '3', 'shared']),
    ),
  ).toEqual([2, 1, 0])
})
