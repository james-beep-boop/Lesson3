import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readdir, rename, rm, stat, utimes, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { en } from '@payloadcms/translations/languages/en'
import type { PayloadRequest } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import { setupStepsEndpoints } from '../../src/endpoints/setupSteps'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { disks } from '../../src/ingest/aresUpload/freeSpace'
import {
  appendStagedPart,
  cancelAresUpload,
  checkTemporaryUpload,
  stagedZipStatus,
  startStagedZip,
  uploadById,
} from '../../src/ingest/aresUpload/stagedZip'
import { signSetup } from '../../src/ingest/aresUpload/tokens'
import type { PlanDestination, UploadContext } from '../../src/ingest/aresUpload/types'
import * as zipFile from '../../src/ingest/aresUpload/zipFile'
import { runSetupImport } from '../../src/ingest/schoolSetup/run'
import { incomingSources } from '../../src/ingest/schoolSetup/sources'
import { setupZip, setupZipSnapshot } from '../../src/ingest/schoolSetup/zipSnapshot'
import { recoverInterruptedJobs } from '../../src/jobs/interruptedJobs'
import { setupTeachingMaterialsTask } from '../../src/jobs/setupTeachingMaterials'
import { syncDirectory } from '../../src/lib/supportingFileStorage'
import type { SystemSetting } from '../../src/payload-types'
import { aresProperties, pdfDocument } from '../helpers/aresDocument'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

vi.mock('../../src/ingest/aresUpload/check', () => ({ checkAresUpload: vi.fn() }))
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof fs>()
  return { ...actual, copyFile: vi.fn(actual.copyFile) }
})
vi.mock('../../src/lib/supportingFileStorage', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/lib/supportingFileStorage')>()
  return { ...actual, syncDirectory: vi.fn(actual.syncDirectory) }
})

const owner = 1
const user = { collection: 'users', id: owner, roles: ['siteAdmin'], _verified: true }
const handler = (() => {
  const { handler } = setupTeachingMaterialsTask
  if (typeof handler !== 'function') throw new Error('Expected a setup task handler')
  return handler
})()
type JobInput = Parameters<typeof handler>[0]['input']

let directory: string
beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'setup-snapshot-'))
  vi.stubEnv('ARTIFACT_CACHE_DIR', directory)
  vi.stubEnv('SCHOOL_INCOMING_DIR', directory)
})
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(directory, { recursive: true, force: true })
})

function setup(changeOnLock = false) {
  let settings: Partial<SystemSetting> = {}
  let input: JobInput | undefined
  let failed = false
  let admin = true
  const writes = vi.fn()
  const lockedChecks = vi.fn()
  const execute = vi.fn(async () => ({ rows: [] }))
  const tx = vi.fn(async (_query: unknown) => ({ rows: [] }))
  const payload = {
    secret: 'setup-snapshot-test',
    config: { i18n: { fallbackLanguage: 'en', supportedLanguages: { en } } },
    findByID: async ({ collection }: { collection: string }) =>
      collection === 'payload-jobs' ? { hasError: failed } : admin ? user : { ...user, roles: [] },
    find: async () => ({ docs: [] }),
    findGlobal: async () => settings,
    updateGlobal: async ({ data }: { data: Partial<SystemSetting> }) => {
      settings = { ...settings, ...data }
      return settings
    },
    count: async () => ({ totalDocs: 0 }),
    jobs: {
      queue: vi.fn(async (data: { input: JobInput }) => {
        input = data.input
        return { id: 12 }
      }),
    },
    db: {
      drizzle: { execute },
      sessions: { setup: { db: { execute: tx } } },
      beginTransaction: async () => 'setup',
      commitTransaction: vi.fn(),
      rollbackTransaction: vi.fn(),
    },
    logger: { error: vi.fn(), warn: vi.fn() },
  } as unknown as PayloadRequest['payload']

  const plan: PlanDestination = {
    id: -1,
    official: null,
    subjectGrade: 1,
    subject: 'Chemistry',
    grade: 10,
    title: 'Acids',
    substrandId: '1.1',
    prefix: 'Acids',
    outputDir: 'Chemistry',
    lessons: [],
  }
  vi.mocked(checkAresUpload).mockImplementation(
    async (req, inputs, digest, _choices, { setup } = {}) => {
      const rows = inputs
        .filter(({ declared }) => declared === 'lesson-plan')
        .map(({ id }) => {
          setup?.matches(id, { kind: 'plan', plan })
          return {
            id,
            status: 'new' as const,
            kind: 'lesson-plan',
            sentence: 'New plan.',
            file: id,
          }
        })
      if (req.transactionID && rows.length) lockedChecks()
      const token = changeOnLock && req.transactionID ? `${digest}-conflict` : digest
      return {
        report: { rows, plans: [], missing: [], taxonomyDecided: true, checkToken: token },
        tokenFor: () => token,
        ctx: {
          req,
          plans: [],
          locks: { grades: [1], plans: [], decks: [] },
          write: rows.length ? [writes] : [],
        } as unknown as UploadContext,
      }
    },
  )

  const post = (body: object) =>
    setupStepsEndpoints[1].handler(
      Object.assign(
        new Request('http://localhost/api/setup', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(body),
        }),
        { payload, user: { ...user } },
      ) as unknown as PayloadRequest,
    )
  return {
    payload,
    writes,
    lockedChecks,
    tx,
    execute,
    post,
    queued: () => input!,
    revoke: () => {
      admin = false
    },
    clearConflict: () => {
      changeOnLock = false
    },
    run: async (jobInput = input!) => {
      try {
        return await handler({ input: jobInput, req: { payload }, job: { id: 12 } } as Parameters<
          typeof handler
        >[0])
      } catch (error) {
        failed = true
        throw error
      }
    },
  }
}

async function stage(bytes: Buffer) {
  return checkTemporaryUpload(
    owner,
    { files: [new File([new Uint8Array(bytes)], 'setup.zip')] },
    async (_zip, id) => id,
  )
}

async function stageInParts(bytes: Buffer) {
  const file = new File([new Uint8Array(bytes)], 'setup.zip', { lastModified: 1000 })
  vi.spyOn(disks, 'free').mockResolvedValue(Number.MAX_SAFE_INTEGER)
  const id = await startStagedZip(owner, file.name, file.size, file.lastModified)
  await appendStagedPart(owner, id, 0, file)
  return { file, id }
}

const releaseZip = (plan = setupReleaseFixture().plan) =>
  setupZipFixture([{ path: 'plan.json', data: plan, kind: 'lesson-plan' }], '2026-11-27')

async function review(post: ReturnType<typeof setup>['post'], phone: string) {
  const choice = { phone, selected: [phone] }
  const response = await post({ action: 'preview', ...choice })
  expect(response.status).toBe(200)
  const { token } = await response.json()
  return { action: 'use', ...choice, token }
}

const keptZips = () => readdir(join(directory, 'school-setup'))

/** What a stopped process loses: its registries, its open files and the sent ZIP. */
async function restart({ phone, zips }: Awaited<ReturnType<typeof accept>>) {
  for (const zip of zips) await zip.close()
  await rm(uploadById(phone)!.directory, { recursive: true })
  for (const registry of ['lesson3.aresUploads', 'lesson3.setupZipSnapshots'])
    Reflect.get(globalThis, Symbol.for(registry)).clear()
}

/** Send a ZIP, review it and accept it. The job waits. */
async function accept(
  post: ReturnType<typeof setup>['post'],
  afterReview?: (sent: string) => Promise<unknown>,
) {
  const phone = await stage(await releaseZip())
  const open = zipFile.openZipFile
  const zips: zipFile.ZipFile[] = []
  const opened = vi.spyOn(zipFile, 'openZipFile').mockImplementation(async (...args) => {
    const zip = await open(...args)
    zips.push(zip)
    return zip
  })
  const use = await review(post, phone)
  await afterReview?.(join(uploadById(phone)!.directory, '0'))
  expect((await post(use)).status).toBe(202)
  opened.mockRestore()
  return { phone, zips }
}

function observeZips() {
  const open = zipFile.openZipFile
  const digest = vi.fn()
  const close = vi.fn()
  const read = vi.fn()
  vi.spyOn(zipFile, 'openZipFile').mockImplementation(async (...args) => {
    const zip = await open(...args)
    return {
      ...zip,
      digest: () => {
        digest()
        return zip.digest()
      },
      close: () => {
        close()
        return zip.close()
      },
      read: (...args) => {
        read()
        return zip.read(...args)
      },
    }
  })
  return { digest, close, read }
}

it.each(['overwritten in place', 'replaced'])(
  'refuses a mutable ZIP %s with the same name, length and mtime after review',
  async (change) => {
    const { post, payload, writes } = setup()
    const path = join(directory, 'incoming.zip')
    // The two ZIPs have the same report. Even a change to a skipped file must change the token.
    const archive = (value: string) =>
      setupZipFixture(
        [{ path: 'plan.buildlog.json', data: Buffer.from(value), kind: 'lesson-plan' }],
        '2026-11-27',
      )
    await writeFile(path, await archive('a'))
    const timestamp = new Date('2026-11-27T12:00:00Z')
    await utimes(path, timestamp, timestamp)
    const original = await stat(path)
    const sources = (await incomingSources()).map(({ id }) => id)
    const response = await post({ action: 'preview', selected: sources })
    const { token } = await response.json()
    const target = change === 'replaced' ? join(directory, 'replacement') : path
    await writeFile(target, await archive('b'))
    await utimes(target, timestamp, timestamp)
    if (target !== path) await rename(target, path)
    const changed = await stat(path)
    expect(changed.size).toBe(original.size)
    expect(changed.mtimeMs).toBe(original.mtimeMs)
    expect(changed.ino === original.ino).toBe(change === 'overwritten in place')

    await expect(post({ action: 'use', selected: sources, token })).rejects.toMatchObject({
      status: 409,
    })
    await expect(
      runSetupImport({ payload } as PayloadRequest, {
        owner,
        sources,
        selected: sources,
        review: token,
      }),
    ).rejects.toMatchObject({ status: 409 })
    expect(payload.jobs.queue).not.toHaveBeenCalled()
    expect(writes).not.toHaveBeenCalled()
  },
)

it('uses one verified index through the endpoint and the locked worker check and closes it', async () => {
  const { post, payload, queued, run, tx, lockedChecks, writes } = setup()
  const { digest, close, read } = observeZips()
  const phone = await stage(await releaseZip())
  const staged = uploadById(phone)!.directory
  try {
    const use = await review(post, phone)
    const reads = read.mock.calls.length
    expect(reads).toBeGreaterThan(0)
    await expect(post({ ...use, token: 'invalid' })).rejects.toMatchObject({ status: 409 })
    expect((await post(use)).status).toBe(202)
    const { selection } = queued()
    for (const wrong of [
      { ...selection, owner: owner + 1 },
      { ...selection, ticket: 'other-run' },
      { ...selection, ticket: randomUUID() },
      { ...selection, phone: { ...selection.phone!, snapshot: 'other-snapshot' } },
    ]) {
      await expect(
        run({ selection: wrong, signature: signSetup(payload, wrong) }),
      ).rejects.toMatchObject({ status: 409 })
    }
    await expect(run({ ...queued(), signature: 'invalid' })).rejects.toThrow(
      'Invalid setup selection',
    )
    expect(writes).not.toHaveBeenCalled()
    expect(close).not.toHaveBeenCalled()
    tx.mockClear()
    await run()
    expect(lockedChecks).toHaveBeenCalledOnce()
    for (const sql of ['pg_advisory_xact_lock', 'FOR UPDATE']) {
      const lock = tx.mock.calls.findIndex(([query]) => JSON.stringify(query).includes(sql))
      expect(lock).toBeGreaterThanOrEqual(0)
      expect(tx.mock.invocationCallOrder[lock]).toBeLessThan(
        lockedChecks.mock.invocationCallOrder[0],
      )
    }
    expect(writes).toHaveBeenCalledOnce()
    expect(digest).toHaveBeenCalledOnce()
    expect(read).toHaveBeenCalledTimes(reads)
    expect(close).toHaveBeenCalledOnce()
    await expect(stat(staged)).rejects.toMatchObject({ code: 'ENOENT' })
    expect(await keptZips()).toEqual([])
    await expect(post(use)).rejects.toMatchObject({ status: 409 })
  } finally {
    await cancelAresUpload(owner, phone).catch(() => {})
  }
})

it('reads a document from the verified copy after the staged file has been replaced', async () => {
  const path = join(directory, 'phone.zip')
  const original = await pdfDocument(
    aresProperties({ documentId: 'ARES-D-HT121511', kind: 'StudentMaterials' }),
  )
  await writeFile(
    path,
    await setupZipFixture(
      [{ path: 'StudentMaterials.pdf', data: original, kind: 'supporting-file' }],
      '2026-11-27',
    ),
  )
  const snapshot = setupZipSnapshot('phone', 'phone.zip', path)
  try {
    const { inputs } = await snapshot.source.read()
    const document = inputs.find(({ document }) => document)?.document
    expect(document).toBeDefined()
    await rm(path)
    await writeFile(path, 'replacement')
    expect(await document!.read()).toEqual(original)
    // The private copy stays on disk, so a change to it must be refused.
    await writeFile(setupZip(snapshot.source.snapshot), 'changed')
    await expect(document!.read()).rejects.toThrow('The ZIP changed while it was being read')
  } finally {
    await snapshot.close()
  }
  await expect(snapshot.source.read()).rejects.toThrow('snapshot is closed')
})

it.each(['ENOSPC', 'EMFILE', 'EIO'])(
  'retries a preview after a temporary %s error',
  async (code) => {
    const { post } = setup()
    const { id: phone, file } = await stageInParts(await releaseZip())
    const error = Object.assign(new Error('Temporary ZIP read failure'), { code })
    if (code === 'ENOSPC') vi.mocked(fs.copyFile).mockRejectedValueOnce(error)
    else if (code === 'EMFILE') vi.spyOn(zipFile, 'openZipFile').mockRejectedValueOnce(error)
    else {
      const open = zipFile.openZipFile
      vi.spyOn(zipFile, 'openZipFile').mockImplementationOnce(async (...args) => {
        const zip = await open(...args)
        return {
          ...zip,
          read: async (entry, limit) => {
            if (entry.name === 'plan.json') throw Object.assign(error, { syscall: 'read' })
            return zip.read(entry, limit)
          },
        }
      })
    }
    try {
      const request = { action: 'preview', phone, selected: [phone] }
      const first = await post(request)
      expect(await first.json()).toMatchObject({
        sources: expect.arrayContaining([
          expect.objectContaining({ id: phone, error: "This ZIP couldn't be read." }),
        ]),
      })
      expect(stagedZipStatus(owner, null, file)).toMatchObject({ id: phone, received: file.size })
      const second = await post(request)
      const source = (await second.json()).sources.find(({ id }: { id: string }) => id === phone)
      expect(source).toMatchObject({ counts: { plan: 1 } })
      expect(source.error).toBeUndefined()
    } finally {
      await cancelAresUpload(owner, phone)
    }
  },
)

it.each(['a live conflict', 'a write error'])(
  'keeps the upload available after %s rolls back the import',
  async (failure) => {
    const conflict = failure === 'a live conflict'
    const { post, payload, run, lockedChecks, writes, clearConflict } = setup(conflict)
    const { digest, close } = observeZips()
    const { id: phone, file } = await stageInParts(await releaseZip())
    try {
      const previous = await review(post, phone)
      expect((await post(previous)).status).toBe(202)
      if (!conflict) writes.mockRejectedValueOnce(new Error('Write failed'))
      await expect(run()).rejects.toThrow(conflict ? 'Check the files again' : 'Write failed')
      expect(lockedChecks).toHaveBeenCalledOnce()
      expect(payload.db.rollbackTransaction).toHaveBeenCalledOnce()
      expect(writes).toHaveBeenCalledTimes(conflict ? 0 : 1)
      expect(digest).toHaveBeenCalledOnce()
      expect(close).toHaveBeenCalledOnce()
      expect(await keptZips()).toEqual([])
      expect(stagedZipStatus(owner, null, file)).toMatchObject({ id: phone, received: file.size })
      clearConflict()
      const next = await review(post, phone)
      expect(next.token).not.toBe(previous.token)
      await expect(post(previous)).rejects.toMatchObject({ status: 409 })
      expect((await post(next)).status).toBe(202)
      await run()
      expect(digest).toHaveBeenCalledTimes(2)
      expect(close).toHaveBeenCalledTimes(2)
      expect(stagedZipStatus(owner, null, file)).toBeUndefined()
    } finally {
      await cancelAresUpload(owner, phone).catch(() => {})
    }
  },
)

it('keeps the reviewed snapshot available to retry if queueing fails', async () => {
  const { post, payload, run } = setup()
  const { digest, close } = observeZips()
  const phone = await stage(await releaseZip())
  try {
    const use = await review(post, phone)
    vi.mocked(payload.jobs.queue).mockRejectedValueOnce(new Error('Could not queue import'))
    await expect(post(use)).rejects.toThrow('Could not queue import')
    expect(payload.db.rollbackTransaction).toHaveBeenCalledOnce()
    expect(close).not.toHaveBeenCalled()
    // Both the retry and a restart after it need the copy.
    expect(await keptZips()).toHaveLength(1)
    expect((await post(use)).status).toBe(202)
    await run()
    expect(digest).toHaveBeenCalledOnce()
    expect(close).toHaveBeenCalledOnce()
  } finally {
    await cancelAresUpload(owner, phone).catch(() => {})
  }
})

it('closes a cancelled snapshot and refuses its token for an identical upload in another run', async () => {
  const { post } = setup()
  const { close, digest } = observeZips()
  const bytes = await releaseZip()
  const phone = await stage(bytes)
  const staged = uploadById(phone)!.directory
  try {
    const use = await review(post, phone)
    expect((await post({ action: 'skip-materials' })).status).toBe(200)
    expect(close).toHaveBeenCalledOnce()
    expect(await keptZips()).toEqual([])
    await expect(stat(staged)).rejects.toMatchObject({ code: 'ENOENT' })
    await expect(post(use)).rejects.toMatchObject({ status: 409 })
    const next = await stage(bytes)
    try {
      const checked = await review(post, next)
      expect(checked.token).not.toBe(use.token)
      await expect(post({ ...checked, token: use.token })).rejects.toMatchObject({ status: 409 })
    } finally {
      await cancelAresUpload(owner, next)
    }
    expect(close).toHaveBeenCalledTimes(2)
    expect(digest).toHaveBeenCalledTimes(2)
  } finally {
    await cancelAresUpload(owner, phone).catch(() => {})
  }
})

it('installs from the kept copy when the app restarts before the job starts', async () => {
  const { post, queued, run, writes, lockedChecks } = setup()
  const phone = await accept(post)
  const { ticket } = queued().selection
  expect(await keptZips()).toEqual([ticket])
  await restart(phone)
  const { digest, close } = observeZips()
  let duringInstall: string[] = []
  writes.mockImplementationOnce(async () => {
    duringInstall = await keptZips()
  })
  await run()
  expect(writes).toHaveBeenCalledOnce()
  expect(duringInstall).toEqual([ticket])
  // The new process checks the copy once, also for the check under the locks.
  expect(lockedChecks).toHaveBeenCalledOnce()
  expect(digest).toHaveBeenCalledOnce()
  expect(close).toHaveBeenCalledOnce()
  expect(await keptZips()).toEqual([])
})

it.each([
  ['overwritten', (sent: string) => writeFile(sent, 'replacement')],
  ['removed', (sent: string) => rm(sent)],
  [
    'replaced',
    async (sent: string) => {
      await writeFile(`${sent}.new`, await setupZipFixture([], '2026-12-01'))
      await rename(`${sent}.new`, sent)
    },
  ],
])('installs the reviewed ZIP after a restart when the sent file was %s', async (_, change) => {
  const { post, run, writes } = setup()
  await restart(await accept(post, change))
  await run()
  expect(writes).toHaveBeenCalledOnce()
})

it('copies and syncs the ZIP once, during the review and before any lock', async () => {
  const { post, tx, payload } = setup()
  vi.mocked(fs.copyFile).mockClear()
  vi.mocked(syncDirectory).mockClear()
  const phone = await stage(await releaseZip())
  try {
    const use = await review(post, phone)
    const [kept] = await keptZips()
    expect(fs.copyFile).toHaveBeenCalledOnce()
    // The file, its name in the folder, and the folder's own name on a new installation.
    const synced = [setupZip(kept), join(directory, 'school-setup'), directory]
    expect(vi.mocked(syncDirectory).mock.calls.map(([path]) => path)).toEqual(synced)
    expect(tx).not.toHaveBeenCalled()
    expect((await post(use)).status).toBe(202)
    expect(payload.jobs.queue).toHaveBeenCalledOnce()
    expect(fs.copyFile).toHaveBeenCalledOnce()
    expect(syncDirectory).toHaveBeenCalledTimes(synced.length)
  } finally {
    await rm(uploadById(phone)!.directory, { recursive: true, force: true })
    Reflect.get(globalThis, Symbol.for('lesson3.aresUploads')).clear()
  }
})

it('queues nothing for a caller who stopped being an administrator after the review', async () => {
  const { post, payload, revoke } = setup()
  const phone = await stage(await releaseZip())
  try {
    const use = await review(post, phone)
    revoke()
    await expect(post(use)).rejects.toMatchObject({ status: 403 })
    expect(payload.jobs.queue).not.toHaveBeenCalled()
  } finally {
    await cancelAresUpload(owner, phone)
  }
  expect(await keptZips()).toEqual([])
})

it.each(['changed', 'missing', 'unreadable'])(
  'refuses a kept copy that is %s after a restart',
  async (state) => {
    const { post, queued, run, writes } = setup()
    const phone = await accept(post)
    const kept = setupZip(queued().selection.ticket)
    await restart(phone)
    if (state === 'missing') await rm(kept)
    else {
      const other = structuredClone(setupReleaseFixture().plan)
      other.META.titleDoc = 'Another plan'
      await writeFile(kept, state === 'changed' ? await releaseZip(other) : 'cut off')
    }
    await expect(run()).rejects.toMatchObject({ status: 409 })
    expect(writes).not.toHaveBeenCalled()
    expect(await keptZips()).toEqual([])
  },
)

it('removes the kept copy when the install fails after a restart', async () => {
  const { post, run, writes } = setup()
  await restart(await accept(post))
  writes.mockRejectedValueOnce(new Error('Write failed'))
  await expect(run()).rejects.toThrow('Write failed')
  expect(await keptZips()).toEqual([])
})

it('removes only the kept copies without a waiting job at start-up', async () => {
  const { post, payload, queued, run, writes, execute } = setup()
  const phone = await accept(post)
  const { ticket } = queued().selection
  await restart(phone)
  await writeFile(setupZip(randomUUID()), 'its job is gone')
  // The online downloads are in the same folder.
  await mkdir(join(directory, 'school-setup', 'incoming'))
  const rows = (...found: object[]) => ({ rows: found }) as Awaited<ReturnType<typeof execute>>
  execute
    .mockResolvedValueOnce(rows())
    .mockResolvedValueOnce(rows())
    .mockResolvedValueOnce(rows({ ticket }))
  await recoverInterruptedJobs(payload)
  expect((await keptZips()).sort()).toEqual([ticket, 'incoming'].sort())
  await run()
  expect(writes).toHaveBeenCalledOnce()
  expect(await keptZips()).toEqual(['incoming'])
})
