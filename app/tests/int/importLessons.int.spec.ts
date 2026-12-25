/** Execute the supported production entry through the actual Payload CLI (including exit codes). */
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFile } from 'node:child_process'
import { createWriteStream, openAsBlob } from 'node:fs'
import { mkdir, mkdtemp, readFile, readdir, rename, writeFile, rm } from 'node:fs/promises'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import JSZip from 'jszip'
import { createLocalReq } from 'payload'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { makeFullGrade } from '../../scripts/make-full-grade'
import { zipExpandedBytes } from '../../src/lib/client/resumableZip/zipExpandedBytes'
import { readDeckAids, readDeckSpec } from '../../src/decks/storage'
import {
  uploadAresFilesEndpoint,
  uploadAresFilesStatusEndpoint,
} from '../../src/endpoints/uploadAresFiles'
import type { BackgroundStatus } from '../../src/ingest/aresUpload/backgroundJobs'
import { ARES_PART_BYTES } from '../../src/ingest/aresUpload/limits'
import type { UploadChoices, UploadReport } from '../../src/ingest/aresUpload/types'
import { importLessons } from '../../src/ingest/importLessons'
import { sha256 } from '../../src/ingest/lessonManifest'
import { jobMatchesVersion } from '../../src/jobs/generateVersionArtifact'
import { listDeletedItems } from '../../src/lib/deletedItems'
import * as rateLimit from '../../src/lib/rateLimit'
import { relId } from '../../src/lib/relId'
import {
  clearHeldItems,
  deckPrewarmsSince,
  lastJobId,
  setupRoleFixture,
  MARK,
  minimalResourceLinks,
  purgeMarked,
  type RoleFixture,
} from '../helpers/fixtures'
let fx: RoleFixture
let root: string
const raw = () => ({
  schemaVersion: '1.0.0',
  META: {
    subject: fx.subject.name,
    grade: fx.subjectGrade.grade,
    substrand_id: '99.productionCLI',
    substrand_name: 'CLI',
    titleDoc: `${MARK}Production import`,
  },
  UNIT: null,
  LESSONS: [
    {
      number: 1,
      title: 'Lesson',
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
})
async function run(
  args: string[] = [],
  input = '',
  directory = root,
): Promise<{ code: number; stdout: string }> {
  return new Promise((resolve) => {
    const child = execFile(
      process.execPath,
      ['node_modules/payload/bin.js', 'run', 'scripts/import-lessons.ts', '--', directory, ...args],
      { env: { ...process.env, NODE_ENV: 'production' }, timeout: 30_000 },
      (error, stdout, stderr) => {
        resolve({
          code: error ? (typeof error.code === 'number' ? error.code : 1) : 0,
          stdout: stdout + stderr,
        })
      },
    )
    child.stdin?.end(input)
  })
}
beforeAll(async () => {
  root = await mkdtemp(path.join(tmpdir(), 'lesson-import-'))
  fx = await setupRoleFixture()
}, 60_000)
afterAll(async () => {
  await rm(root, { recursive: true, force: true })
  await fx?.teardown()
})
describe('supported CLI', () => {
  it('--yes imports once, repeats with exit 0 and never sends a message', async () => {
    await writeFile(path.join(root, 'lesson.json'), JSON.stringify(raw()))
    const messages = await fx.payload.count({ collection: 'messages' })
    const first = await run(['--yes'])
    expect(first, first.stdout).toMatchObject({ code: 0 })
    expect(first.stdout).toContain('imported 1 file.')
    const second = await run(['--yes'])
    expect(second, second.stdout).toMatchObject({ code: 0 })
    expect(second.stdout).toContain('unchanged')
    expect(await fx.payload.count({ collection: 'messages' })).toEqual(messages)
  }, 60_000)
  it('returns exit 2 for rejected files and 3 for a malformed manifest', async () => {
    await writeFile(path.join(root, 'bad.json'), '{')
    expect((await run(['--yes'])).code).toBe(2)
    await writeFile(path.join(root, 'LESSONS.json'), '{')
    expect((await run(['--yes'])).code).toBe(3)
    await rm(path.join(root, 'LESSONS.json'))
    await rm(path.join(root, 'bad.json'))
  }, 60_000)
  it('returns exit 4 when an Official update is declined, without writing', async () => {
    const changed = raw()
    changed.LESSONS[0].slo.purpose = 'New release'
    await writeFile(path.join(root, 'lesson.json'), JSON.stringify(changed))
    const before = await fx.payload.count({ collection: 'lesson-bundle-versions' })
    // A closed input stream is a declined/unconfirmed run; EOF must never authorize it.
    const result = await run([], 'n\n')
    expect(result, result.stdout).toMatchObject({ code: 4 })
    expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
  }, 60_000)
  it('rejects replacement approval if the file changes during confirmation', async () => {
    const file = path.join(root, 'lesson.json')
    const changed = raw()
    changed.LESSONS[0].slo.purpose = 'Proposed release'
    await writeFile(file, JSON.stringify(changed))
    const before = await fx.payload.count({ collection: 'lesson-bundle-versions' })
    const prompts: string[] = []
    const lines: string[] = []
    const code = await importLessons(fx.payload, root, {
      yes: false,
      ask: async (prompt, defaultYes) => {
        prompts.push(prompt)
        expect(defaultYes).toBe(false)
        changed.LESSONS[0].slo.purpose = 'Changed after the prompt'
        await writeFile(file, JSON.stringify(changed))
        return true
      },
      print: (line) => lines.push(line),
    })
    expect(prompts).toHaveLength(1)
    expect(prompts[0]).toContain('This becomes the new Official version')
    expect(code, lines.join('\n')).toBe(4)
    expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
  }, 60_000)
  it('keeps adding versions by default and starts a new round with --replace-plans', async () => {
    const directory = await mkdtemp(path.join(tmpdir(), 'lesson-import-replace-'))
    try {
      const content = raw()
      content.META.substrand_id = '99.replaceCLI'
      content.META.titleDoc = `${MARK}Folder replacement`
      const file = path.join(directory, 'plan.json')
      const plan = async () =>
        (
          await fx.payload.find({
            collection: 'lesson-plans',
            where: { title: { equals: content.META.titleDoc } },
            depth: 1,
          })
        ).docs[0]
      await writeFile(file, JSON.stringify(content))
      const first = await run(['--yes'], '', directory)
      expect(first, first.stdout).toMatchObject({ code: 0 })
      content.LESSONS[0].slo.purpose = 'Second release'
      await writeFile(file, JSON.stringify(content))
      const add = await run(['--yes'], '', directory)
      expect(add, add.stdout).toMatchObject({ code: 0 })
      expect(await plan()).toMatchObject({ round: 1, officialVersion: { semver: '2.0.0' } })
      content.LESSONS[0].slo.purpose = 'Rewritten release'
      await writeFile(file, JSON.stringify(content))
      const replace = await run(['--yes', '--replace-plans'], '', directory)
      expect(replace, replace.stdout).toMatchObject({ code: 0 })
      expect(await plan()).toMatchObject({ round: 2, officialVersion: { semver: '1.0.0' } })
    } finally {
      await rm(directory, { recursive: true, force: true })
    }
  }, 90_000)
  it('--yes adds a missing grade and refuses a similar subject name', async () => {
    const directory = path.join(root, 'taxonomy')
    await mkdir(directory)
    const exact = raw()
    exact.META.grade = 11
    const similar = raw()
    similar.META.subject += 's'
    await writeFile(path.join(directory, 'exact.json'), JSON.stringify(exact))
    await writeFile(path.join(directory, 'similar.json'), JSON.stringify(similar))
    const lines: string[] = []
    const code = await importLessons(fx.payload, directory, {
      yes: true,
      ask: async () => {
        throw new Error('Unexpected confirmation prompt')
      },
      print: (line) => lines.push(line),
    })
    expect(code, lines.join('\n')).toBe(2)
    expect(lines.some((line) => line.includes('imported'))).toBe(true)
    expect(lines.some((line) => line.includes('Similar subject names already exist'))).toBe(true)
    expect(
      await fx.payload.count({
        collection: 'subject-grades',
        where: { subject: { equals: fx.subject.id }, grade: { equals: 11 } },
      }),
    ).toEqual({ totalDocs: 1 })
    expect(
      await fx.payload.count({
        collection: 'subjects',
        where: { name: { equals: similar.META.subject } },
      }),
    ).toEqual({ totalDocs: 0 })
  }, 60_000)
})

const gradeMark = `${MARK}Folder grade`
const syntheticGrade = 10
const localRead = { pagination: false, depth: 0, overrideAccess: true } as const

async function paths(directory: string) {
  return (await readdir(directory, { recursive: true, withFileTypes: true }))
    .filter((entry) => entry.isFile())
    .map((entry) => path.join(entry.parentPath, entry.name))
    .sort()
}

async function grade(name: string, options = { units: 2, lessons: 3, pictureMb: 0.55 }) {
  const out = path.join(root, name)
  const totals = await makeFullGrade({ out, seed: `${MARK}${name}`, ...options })
  const plans = (await paths(out)).filter((file) => file.endsWith('_data.json'))
  for (const file of plans) {
    const bundle = JSON.parse(await readFile(file, 'utf8'))
    bundle.META.subject = fx.subject.name
    bundle.META.grade = syntheticGrade
    bundle.META.titleDoc = `${gradeMark} ${bundle.META.unitId}`
    await writeFile(file, JSON.stringify(bundle))
  }
  return { out, plans, totals }
}

async function webImport(out: string) {
  const files = await paths(out)
  const blobs = await Promise.all(
    files.map(async (file) => new File([await openAsBlob(file)], path.basename(file))),
  )
  async function call(action: string, values: Record<string, string> = {}) {
    const form = new FormData()
    form.set('action', action)
    for (const [key, value] of Object.entries(values)) form.set(key, value)
    if (action === 'check') {
      form.set('paths', JSON.stringify(files.map((file) => 'grade/' + path.relative(out, file))))
      for (const blob of blobs) form.append('files', blob)
    }
    const req = await createLocalReq(
      { user: { ...fx.users.siteAdmin, collection: 'users' } },
      fx.payload,
    )
    req.formData = async () => form
    const response = await uploadAresFilesEndpoint.handler(req)
    const result: UploadReport = await response.json()
    expect(response.status, JSON.stringify(result)).toBe(200)
    return result
  }
  const report = await call('check')
  expect(report.rows.filter(({ status }) => status !== 'new')).toEqual([
    expect.objectContaining({
      kind: 'quick-check-list',
      status: 'info',
      sentence: expect.stringContaining('It finds the lesson for 1 file'),
    }),
  ])
  const checked = { uploadId: report.uploadId!, checkToken: report.checkToken }
  const { confirmToken } = await call('select', checked)
  const result = await call('import', {
    ...checked,
    confirmToken: confirmToken!,
  })
  expect(result.imported).toHaveLength(files.length - 1)
}

async function zipFolder(out: string) {
  const zip = new JSZip()
  for (const file of await paths(out)) {
    // Read each file only when the ZIP reaches it.
    const contents = Readable.from(
      (async function* () {
        yield await readFile(file)
      })(),
    )
    zip.file(path.relative(out, file), contents, { binary: true, createFolders: false })
  }
  const target = `${out}.zip`
  const output = createWriteStream(target)
  const written = finished(output)
  zip.generateNodeStream({ streamFiles: true }).pipe(output)
  await written
  return target
}

async function siteAdminReq(urlSuffix?: string) {
  return createLocalReq(
    { urlSuffix, user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
}

/** Runs the queued background job for this upload, as the job runner would, and reads its result. */
async function runUploadJob(uploadId: string, state: BackgroundStatus['state'] = 'done') {
  const { docs } = await fx.payload.find({
    collection: 'payload-jobs',
    where: { taskSlug: { equals: 'aresUpload' }, completedAt: { exists: false } },
    ...localRead,
  })
  const jobs = docs.filter(({ input }) => (input as { uploadId?: string }).uploadId === uploadId)
  expect(jobs).toHaveLength(1)
  await fx.payload.jobs.runByID({ id: jobs[0].id })
  const req = await siteAdminReq(`/api/ares-upload?${new URLSearchParams({ uploadId })}`)
  const status: BackgroundStatus = await (await uploadAresFilesStatusEndpoint.handler(req)).json()
  expect(status.state, status.error).toBe(state)
  return status
}

/** Sends a ZIP in parts through the web endpoint and runs its queued checks and imports. */
async function stagedUpload(zipPath: string) {
  const zip = await openAsBlob(zipPath)
  async function call(fields: Record<string, string | Blob>, status = 200) {
    const form = new FormData()
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    const req = await siteAdminReq()
    req.formData = async () => form
    const response = await uploadAresFilesEndpoint.handler(req)
    const text = await response.text()
    expect(response.status, text).toBe(status)
    return text ? JSON.parse(text) : undefined
  }
  const { id } = await call({
    action: 'start-zip',
    name: 'grade.zip',
    size: String(zip.size),
    expandedSize: String(await zipExpandedBytes(zip)),
  })
  for (let offset = 0; offset < zip.size; offset += ARES_PART_BYTES) {
    const part = zip.slice(offset, offset + ARES_PART_BYTES)
    await call({ action: 'zip-part', stagedZip: id, offset: String(offset), part }, 204)
  }
  await call({ action: 'check', background: '1', stagedZip: id }, 202)
  return {
    id: id as string,
    report: (await runUploadJob(id)).report!,
    recheck: async (choices: UploadChoices) => {
      await call(
        { action: 'check', background: '1', uploadId: id, choices: JSON.stringify(choices) },
        202,
      )
      return (await runUploadJob(id)).report!
    },
    submit: async (report: UploadReport, choices?: UploadChoices) => {
      const checked = {
        uploadId: id,
        checkToken: report.checkToken,
        ...(choices ? { choices: JSON.stringify(choices) } : {}),
      }
      const { confirmToken } = await call({ action: 'select', ...checked })
      return () => call({ action: 'import', ...checked, confirmToken }, 202)
    },
  }
}

async function backgroundWebImport(zipPath: string) {
  const { id, report, submit } = await stagedUpload(zipPath)
  expect(report.rows.filter(({ status }) => status !== 'new')).toEqual([])
  await (
    await submit(report)
  )()
  return { report, receipt: (await runUploadJob(id)).report! }
}

async function snapshot() {
  const { payload } = fx
  const { docs: plans } = await payload.find({
    collection: 'lesson-plans',
    where: { title: { like: gradeMark } },
    sort: 'aresUnitId',
    ...localRead,
  })
  const data = []
  const deckVersionIds: number[] = []
  const planVersionIds: number[] = []
  const upload = payload.collections['supporting-files'].config.upload
  if (!upload) throw new Error('Missing supporting-file storage')
  for (const plan of plans) {
    const byPlan = { lessonPlan: { equals: plan.id } }
    const [versions, decks, pictures] = await Promise.all([
      payload.find({
        collection: 'lesson-bundle-versions',
        where: byPlan,
        sort: 'semver',
        ...localRead,
      }),
      payload.find({ collection: 'decks', where: byPlan, sort: 'lessonNumber', ...localRead }),
      payload.find({
        collection: 'supporting-files',
        where: byPlan,
        sort: ['title', 'lessonNumber'],
        ...localRead,
      }),
    ])
    const presentations = []
    for (const deck of decks.docs) {
      const { docs: saved } = await payload.find({
        collection: 'deck-versions',
        where: { deck: { equals: deck.id } },
        sort: 'semver',
        ...localRead,
      })
      deckVersionIds.push(...saved.map(({ id }) => id))
      presentations.push({
        lesson: deck.lessonNumber,
        title: deck.title,
        hash: deck.importFingerprint,
        versions: saved.map((version) => ({
          semver: version.semver,
          official: version.id === relId(deck.officialVersion),
          spec: readDeckSpec(version.spec),
          aids: readDeckAids(version.aids),
        })),
      })
    }
    planVersionIds.push(...versions.docs.map(({ id }) => id))
    data.push({
      title: plan.title,
      unit: plan.aresUnitId,
      versions: versions.docs.map((version) => ({
        semver: version.semver,
        official: version.id === relId(plan.officialVersion),
        hash: version.releaseFingerprint,
        lessons: version.lessons?.map(({ lessonId }) => lessonId),
      })),
      presentations,
      pictures: await Promise.all(
        pictures.docs.map(async ({ title, kind, lessonNumber, filename }) => ({
          title,
          kind,
          lessonNumber,
          hash: sha256(await readFile(path.join(upload.staticDir!, filename!))),
        })),
      ),
    })
  }
  return { data, deckVersionIds: deckVersionIds.sort((a, b) => a - b), planVersionIds }
}

async function importGrade(out: string) {
  const lines: string[] = []
  const code = await importLessons(fx.payload, out, {
    yes: true,
    ask: async () => {
      throw new Error('Unexpected confirmation prompt')
    },
    print: (line) => lines.push(line),
  })
  return { code, lines }
}

describe('full grade folder import', () => {
  beforeAll(async () => {
    // C1 starts at sub-strand 99.1. The role fixture already uses 99.1 in Grade 12.
    await fx.payload.create({
      collection: 'subject-grades',
      data: { subject: fx.subject.id, grade: syntheticGrade },
    })
  })

  afterEach(async () => {
    await purgeMarked(fx.payload, gradeMark)
  }, 120_000)

  it('matches the web upload and queues preparation for the same plans and presentations', async () => {
    const { out, plans, totals } = await grade('parity')
    const bundle = JSON.parse(await readFile(plans[0], 'utf8'))
    const paper = await readFile(
      new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url),
    )
    await writeFile(path.join(out, `${bundle.META.filePrefix}_L1_QuickCheck.pdf`), paper)
    const {
      unitId,
      subject,
      grade: unitGrade,
      substrand_id,
      substrand_name,
      filePrefix,
    } = bundle.META
    await writeFile(
      path.join(path.dirname(plans[0]), `${filePrefix}_quiz.json`),
      JSON.stringify({
        quizSchemaVersion: '1.0.0',
        meta: {
          unitId,
          subject,
          grade: unitGrade,
          substrandId: substrand_id,
          substrandName: substrand_name,
          filePrefix,
        },
        lessons: bundle.LESSONS,
      }),
    )
    const beforeWeb = await lastJobId(fx.payload)
    await webImport(out)
    const web = await snapshot()
    expect(web.data).toHaveLength(2)
    expect(web.deckVersionIds).toHaveLength(3)
    const attachments = web.data.flatMap(({ pictures }) => pictures)
    expect(attachments).toHaveLength(totals.pictures + 1)
    expect(attachments).toContainEqual(
      expect.objectContaining({ kind: 'quick-check', lessonNumber: 1, hash: sha256(paper) }),
    )
    expect(await deckPrewarmsSince(fx.payload, beforeWeb)).toEqual(web.deckVersionIds)

    await purgeMarked(fx.payload, gradeMark)
    const beforeFolder = await lastJobId(fx.payload)
    const result = await importGrade(out)
    expect(result.code, result.lines.join('\n')).toBe(0)
    expect(result.lines).toHaveLength(2)
    expect(result.lines.every((line) => line.includes('imported'))).toBe(true)
    const folder = await snapshot()
    expect(folder.data).toEqual(web.data)
    expect(await deckPrewarmsSince(fx.payload, beforeFolder)).toEqual(folder.deckVersionIds)
    const { docs: jobs } = await fx.payload.find({
      collection: 'payload-jobs',
      where: {
        taskSlug: { equals: 'generateVersionArtifact' },
        id: { greater_than: beforeFolder },
      },
      ...localRead,
    })
    for (const id of folder.planVersionIds) {
      const kinds = jobs
        .filter((job) => jobMatchesVersion(job, id))
        .map(({ input }) => (input as { kind?: string }).kind)
        .sort()
      expect(kinds).toEqual(['docx', 'pdf'])
    }
  }, 120_000)

  it('refuses a unit with a broken spec, imports the other unit and queues nothing on a rerun', async () => {
    const { out, plans } = await grade('broken')
    const broken = path.dirname(plans[0])
    await writeFile(path.join(broken, 'L1.spec.json'), '{')
    // Give the other unit an explicit lesson ID and remove the usual filename and title cues.
    const good = path.dirname(plans[1])
    const bundle = JSON.parse(await readFile(plans[1], 'utf8'))
    const specPath = path.join(good, 'L1.spec.json')
    const spec = JSON.parse(await readFile(specPath, 'utf8'))
    spec.lessonId = bundle.LESSONS[0].lessonId
    spec.unit_map_titles = ['Different title']
    await writeFile(specPath, JSON.stringify(spec))
    await rename(path.join(good, 'L1.aids.json'), path.join(good, 'lesson.aids.json'))
    await rename(specPath, path.join(good, 'lesson.presentation'))

    const first = await importGrade(out)
    expect(first.code, first.lines.join('\n')).toBe(2)
    expect(first.lines).toHaveLength(2)
    expect(first.lines.find((line) => line.includes('refused'))).toContain('L1.spec.json')
    const saved = await snapshot()
    expect(saved.data.map(({ unit }) => unit)).toEqual([bundle.META.unitId])
    expect(saved.data[0].presentations).toHaveLength(1)
    const before = await lastJobId(fx.payload)
    const second = await importGrade(out)
    expect(second.code, second.lines.join('\n')).toBe(2)
    expect(second.lines.filter((line) => line.includes('unchanged'))).toHaveLength(1)
    expect(await snapshot()).toEqual(saved)
    expect(await lastJobId(fx.payload)).toBe(before)
  }, 120_000)

  it('rolls back a replacement and queues no work if a picture changes after the check', async () => {
    const { out, plans } = await grade('rollback', { units: 1, lessons: 1, pictureMb: 0.55 })
    const first = await importGrade(out)
    expect(first.code, first.lines.join('\n')).toBe(0)
    const saved = await snapshot()
    const before = await lastJobId(fx.payload)

    const bundle = JSON.parse(await readFile(plans[0], 'utf8'))
    bundle.LESSONS[0].slo.purpose = 'Updated lesson'
    await writeFile(plans[0], JSON.stringify(bundle))
    const picture = (await paths(out)).find((file) => file.endsWith('.jpg'))!
    const updated = Buffer.concat([await readFile(picture), Buffer.from([0])])
    await writeFile(picture, updated)

    const lines: string[] = []
    const code = await importLessons(fx.payload, out, {
      yes: false,
      ask: async () => {
        updated[updated.length - 1] = 1
        await writeFile(picture, updated)
        return true
      },
      print: (line) => lines.push(line),
    })
    expect(code, lines.join('\n')).toBe(4)
    expect(await snapshot()).toEqual(saved)
    expect(await lastJobId(fx.payload)).toBe(before)
  }, 120_000)

  it('keeps the presentation when the server folder operator approves a change (issue 772)', async () => {
    const { out, plans } = await grade('replace-deck', { units: 1, lessons: 1, pictureMb: 0.55 })
    const first = await importGrade(out)
    expect(first.code, first.lines.join('\n')).toBe(0)
    const before = await snapshot()
    const req = await createLocalReq(
      { user: { ...fx.users.siteAdmin, collection: 'users' } },
      fx.payload,
    )
    const existing = new Set((await listDeletedItems(req)).map(({ id }) => id))
    const nothingHeld = async () =>
      expect((await listDeletedItems(req)).filter(({ id }) => !existing.has(id))).toEqual([])

    const specPath = path.join(path.dirname(plans[0]), 'L1.spec.json')
    const spec = JSON.parse(await readFile(specPath, 'utf8'))
    const overview = 'A revised presentation for this lesson.'
    await writeFile(specPath, JSON.stringify({ ...spec, lesson_oneliner: overview }))

    const confirm = async (approved: boolean, expected: string, replace = false) => {
      const prompts: string[] = []
      const lines: string[] = []
      const code = await importLessons(fx.payload, out, {
        yes: false,
        planUpdate: replace ? 'replace' : undefined,
        ask: async (prompt) => {
          prompts.push(prompt)
          return approved
        },
        print: (line) => lines.push(line),
      })
      // One bulk prompt, and no Recently deleted note: nothing is deleted.
      expect(prompts).toEqual([expect.stringContaining(expected)])
      expect(prompts[0]).not.toContain('Recently deleted')
      return { code, lines }
    }
    const added = 'This becomes the new Official version (2.0.0). Earlier versions are kept.'
    expect((await confirm(false, added)).code).toBe(4)
    expect(await snapshot()).toEqual(before)
    await nothingHeld()

    // Without --replace-plans the changed presentation is the next whole version.
    const approved = await confirm(true, added)
    expect(approved.code, approved.lines.join('\n')).toBe(0)
    const after = await snapshot()
    expect(after.deckVersionIds).toEqual(expect.arrayContaining(before.deckVersionIds))
    expect(after.data[0].presentations).toHaveLength(1)
    expect(after.data[0].presentations[0].versions).toEqual([
      expect.objectContaining({ semver: '1.0.0', official: false }),
      expect.objectContaining({
        semver: '2.0.0',
        official: true,
        spec: expect.objectContaining({ lesson_oneliner: overview }),
      }),
    ])
    await nothingHeld()

    // With --replace-plans it starts again at 1.0.0 and keeps the older imports out of sight.
    const second = 'A second revision of this presentation.'
    await writeFile(specPath, JSON.stringify({ ...spec, lesson_oneliner: second }))
    const replaced = await confirm(
      true,
      'Replaces the Official (version 2.0.0) with a new version 1.0.0.',
      true,
    )
    expect(replaced.code, replaced.lines.join('\n')).toBe(0)
    const last = await snapshot()
    expect(last.deckVersionIds).toEqual(expect.arrayContaining(after.deckVersionIds))
    expect(last.data[0].presentations).toHaveLength(1)
    const versions = last.data[0].presentations[0].versions
    expect(versions.map(({ semver }) => semver).sort()).toEqual(['1.0.0', '1.0.0', '2.0.0'])
    expect(versions.filter(({ official }) => official)).toEqual([
      expect.objectContaining({
        semver: '1.0.0',
        spec: expect.objectContaining({ lesson_oneliner: second }),
      }),
    ])
    const { totalDocs } = await fx.payload.count({
      collection: 'deck-versions',
      where: { id: { in: after.deckVersionIds }, replacedAt: { exists: true } },
    })
    expect(totalDocs).toBe(after.deckVersionIds.length)
    await nothingHeld()
  }, 180_000)

  async function zippedWebParity(
    name: string,
    options: { units: number; lessons: number; pictureMb: number },
  ) {
    const { out, totals } = await grade(name, options)
    const zipPath = await zipFolder(out)
    // The 1 GB requirement is the process's resident memory (RSS). It includes the JavaScript heap,
    // file buffers and native memory that V8's own counters leave out.
    let peak = process.memoryUsage.rss()
    const timer = setInterval(() => (peak = Math.max(peak, process.memoryUsage.rss())), 20)
    let result
    try {
      result = await backgroundWebImport(zipPath)
    } finally {
      clearInterval(timer)
    }
    const { report, receipt } = result
    expect(report.rows).toHaveLength(totals.files)
    expect(receipt.error).toBeUndefined()
    expect(receipt.imported).toHaveLength(totals.files)
    expect(peak, 'peak process RSS in bytes').toBeLessThan(1_000_000_000)
    const web = await snapshot()
    expect(web.data).toHaveLength(options.units)
    expect(web.deckVersionIds).toHaveLength(options.lessons)

    await purgeMarked(fx.payload, gradeMark)
    const folder = await importGrade(out)
    expect(folder.code, folder.lines.join('\n')).toBe(0)
    expect((await snapshot()).data).toEqual(web.data)
  }

  it(
    'checks and imports the zipped grade in the background, as the folder import does',
    () => zippedWebParity('zip-parity', { units: 2, lessons: 3, pictureMb: 0.55 }),
    180_000,
  )

  it('imports every unit that shares newly approved taxonomy, like the folder import', async () => {
    const { out, plans, totals } = await grade('zip-taxonomy', {
      units: 5,
      lessons: 5,
      pictureMb: 0.55,
    })
    const subject = `Quetzal ${gradeMark}`
    for (const [i, file] of plans.entries()) {
      const raw = JSON.parse(await readFile(file, 'utf8'))
      raw.META.subject = i < 3 ? subject : fx.subject.name
      raw.META.grade = i === 2 ? 9 : 8
      await writeFile(file, JSON.stringify(raw))
    }
    const approvals = [
      { subject, grade: 8 },
      { subject, grade: 9 },
      { subject: fx.subject.name, grade: 8 },
    ]
    const clean = async () => {
      await purgeMarked(fx.payload, gradeMark)
      const where = { subject: { equals: fx.subject.id }, grade: { equals: 8 } }
      const { docs } = await fx.payload.find({ collection: 'subject-grades', where, ...localRead })
      await clearHeldItems(
        fx.payload,
        docs.map(({ id }) => id),
      )
      const { errors } = await fx.payload.delete({ collection: 'subject-grades', where })
      expect(errors).toEqual([])
    }
    try {
      const upload = await stagedUpload(await zipFolder(out))
      expect(upload.report.missing.map(({ files }) => files.length).sort()).toEqual([1, 2, 2])
      expect(upload.report.taxonomyDecided).toBe(false)
      const choices = { taxonomy: approvals, destinations: {}, replace: [], replaceAll: false }
      const reviewed = await upload.recheck(choices)
      expect(reviewed.taxonomyDecided).toBe(true)
      await (
        await upload.submit(reviewed, choices)
      )()
      const { report } = await runUploadJob(upload.id)
      expect(report!.error).toBeUndefined()
      expect(report!.created).toEqual(
        expect.arrayContaining(approvals.map((item) => expect.objectContaining(item))),
      )
      expect(report!.created).toHaveLength(3)
      expect(report!.imported).toHaveLength(totals.files)
      const web = await snapshot()
      expect(web.data).toHaveLength(5)

      await clean()
      const folder = await importGrade(out)
      expect(folder.code, folder.lines.join('\n')).toBe(0)
      expect((await snapshot()).data).toEqual(web.data)
    } finally {
      await clean()
    }
  }, 180_000)

  it('writes one shared picture onto every lesson that uses it, like the folder import', async () => {
    const { out, plans } = await grade('zip-shared-picture', {
      units: 2,
      lessons: 2,
      pictureMb: 0.55,
    })
    const shared = 'shared_picture'
    const picture = path.join(out, `${shared}.jpg`)
    for (const [i, plan] of plans.entries()) {
      const directory = path.dirname(plan)
      const file = path.join(directory, 'L1.spec.json')
      const json = await readFile(file, 'utf8')
      const old = JSON.parse(json).hero.art_id as string
      const original = path.join(directory, 'art', 'final', `${old}.jpg`)
      if (i === 0) await rename(original, picture)
      else await rm(original)
      await writeFile(file, json.replaceAll(old, shared))
    }
    const zip = await zipFolder(out)
    const { report, receipt } = await backgroundWebImport(zip)
    const pictureRows = report.rows.filter(({ file }) => file.endsWith(`${shared}.jpg`))
    expect(pictureRows).toHaveLength(1)
    expect(receipt.error).toBeUndefined()
    expect(receipt.imported?.filter((id) => id === pictureRows[0].id)).toHaveLength(1)
    const web = await snapshot()
    expect(
      web.data.map(({ pictures }) => pictures.filter(({ title }) => title === shared).length),
    ).toEqual([1, 1])

    const { docs } = await fx.payload.find({
      collection: 'supporting-files',
      where: { title: { equals: shared } },
      sort: 'id',
      ...localRead,
    })
    await fx.payload.delete({ collection: 'supporting-files', id: docs[1].id })
    const retry = await stagedUpload(zip)
    const added = retry.report.rows.filter(({ status }) => status === 'new')
    expect(added).toEqual([expect.objectContaining({ file: pictureRows[0].file })])
    await (
      await retry.submit(retry.report)
    )()
    const repaired = (await runUploadJob(retry.id)).report!
    expect(repaired.error).toBeUndefined()
    expect(repaired.imported).toEqual([added[0].id])
    expect((await snapshot()).data).toEqual(web.data)

    await purgeMarked(fx.payload, gradeMark)
    const folder = await importGrade(out)
    expect(folder.code, folder.lines.join('\n')).toBe(0)
    expect((await snapshot()).data).toEqual(web.data)
  }, 180_000)

  it('checks and imports choices that swap two presentations between incoming units', async () => {
    const { out, plans, totals } = await grade('zip-destinations', {
      units: 2,
      lessons: 2,
      pictureMb: 0.55,
    })
    const shortTitles = [
      'Presentation from the first folder',
      'Presentation from the second folder',
    ]
    const unitIds: string[] = []
    for (const [i, file] of plans.entries()) {
      unitIds.push(JSON.parse(await readFile(file, 'utf8')).META.unitId)
      const spec = path.join(path.dirname(file), 'L1.spec.json')
      const raw = JSON.parse(await readFile(spec, 'utf8'))
      delete raw.unitId
      delete raw.lessonId
      raw.lesson_title_short = shortTitles[i]
      raw.unit_map_titles = [shortTitles[i]]
      await writeFile(spec, JSON.stringify(raw))
    }
    const upload = await stagedUpload(await zipFolder(out))
    const rows = upload.report.rows.filter(({ picker }) => picker)
    expect(rows).toHaveLength(2)
    const incoming = upload.report.plans.filter(({ id }) => id < 0)
    expect(incoming).toHaveLength(2)
    const choices = {
      destinations: {
        [rows[0].id]: { plan: incoming[1].id, lesson: 1 },
        [rows[1].id]: { plan: incoming[0].id, lesson: 1 },
      },
      replace: [],
      replaceAll: false,
    }
    const reviewed = await upload.recheck(choices)
    expect(reviewed.rows.filter(({ status }) => status !== 'new')).toEqual([])
    await (
      await upload.submit(reviewed, choices)
    )()
    const { report } = await runUploadJob(upload.id)
    expect(report!.error).toBeUndefined()
    expect(report!.imported).toHaveLength(totals.files)
    const web = await snapshot()
    for (const [i, title] of shortTitles.entries()) {
      const target = web.data.find(({ unit }) => unit === unitIds[1 - i])
      expect(target?.presentations[0].versions[0].spec).toMatchObject({ lesson_title_short: title })
    }
  }, 180_000)

  it.each(['before review', 'after review'])(
    'refuses the entire ZIP and folder when a release conflict appears %s',
    async (when) => {
      const saved = raw()
      saved.META.substrand_id = '99.release-conflict'
      saved.META.titleDoc = `${gradeMark} Conflicting release`
      const incoming = raw()
      incoming.META.substrand_id = '99.release-new'
      incoming.META.titleDoc = `${gradeMark} New unit in release`
      const changed = structuredClone(saved)
      changed.LESSONS[0].slo.purpose = 'The release has different lesson content.'
      const writeRelease = async (
        directory: string,
        plans: Record<string, ReturnType<typeof raw>>,
      ) => {
        const files: Record<string, { sha256: string }> = {}
        for (const [name, plan] of Object.entries(plans)) {
          const file = path.join(directory, name)
          const json = JSON.stringify(plan)
          await mkdir(path.dirname(file), { recursive: true })
          await writeFile(file, json)
          files[name] = { sha256: sha256(json) }
        }
        await writeFile(
          path.join(directory, 'LESSONS.json'),
          JSON.stringify({
            format: 1,
            release: { id: 'Conflicting release', date: '2026-12-12' },
            schemaVersion: '1.0.0',
            minProgram: '1.08',
            files,
          }),
        )
      }
      const seed = path.join(root, 'saved-release')
      const source = path.join(root, 'conflicting-release')
      await writeRelease(seed, { 'plan.json': saved })
      // The new unit comes first to catch checks that discover a refusal only after committing it.
      await writeRelease(source, { 'A/plan.json': incoming, 'B/plan.json': changed })
      const installRelease = async () => {
        const result = await importGrade(seed)
        expect(result.code, result.lines.join('\n')).toBe(0)
      }
      if (when === 'before review') await installRelease()
      const upload = await stagedUpload(await zipFolder(source))
      if (when === 'before review') {
        expect(upload.report.rows.map(({ status }) => status)).toEqual([
          'refused',
          'refused',
          'refused',
        ])
        expect(upload.report.rows[0].detail).toContain('its contents differ')
      } else {
        expect(upload.report.rows.filter(({ status }) => status === 'new')).toHaveLength(2)
        await installRelease()
      }
      await (
        await upload.submit(upload.report)
      )()
      if (when === 'before review') {
        const { report } = await runUploadJob(upload.id)
        expect(report!.imported).toEqual([])
      } else {
        const status = await runUploadJob(upload.id, 'failed')
        expect(status.error).toContain('its contents differ')
      }
      const web = await snapshot()
      expect(web.data.map(({ title }) => title)).toEqual([saved.META.titleDoc])
      expect(web.planVersionIds).toHaveLength(1)

      const folder = await importGrade(source)
      expect(folder.code, folder.lines.join('\n')).toBe(3)
      expect((await snapshot()).data).toEqual(web.data)
    },
    180_000,
  )

  it.each(['another import', 'a new review'])(
    'refuses a pending import when %s claims the ZIP first',
    async (other) => {
      const simultaneous = other === 'another import'
      const { out, totals } = await grade(
        simultaneous ? 'zip-double-import' : 'zip-rechecked-import',
      )
      const upload = await stagedUpload(await zipFolder(out))
      const submit = await upload.submit(upload.report)
      const enforce = rateLimit.enforceUserRateLimit
      let release!: () => void
      const gate = new Promise<void>((resolve) => (release = resolve))
      const limited = vi
        .spyOn(rateLimit, 'enforceUserRateLimit')
        .mockImplementation(async (...args) => {
          const result = await enforce(...args)
          await gate
          return result
        })
      const pending = Promise.allSettled(simultaneous ? [submit(), submit()] : [submit()])
      let latest: UploadReport | undefined
      try {
        await vi.waitFor(() => expect(limited).toHaveBeenCalledTimes(simultaneous ? 2 : 1))
        if (!simultaneous) {
          latest = await upload.recheck({ destinations: {}, replace: [], replaceAll: false })
          expect(latest.checkToken).toBe(upload.report.checkToken)
        }
        release()
        expect(await pending).toEqual(
          expect.arrayContaining([
            { status: 'rejected', reason: expect.objectContaining({ status: 409 }) },
            ...(simultaneous ? [{ status: 'fulfilled', value: { uploadId: upload.id } }] : []),
          ]),
        )
      } finally {
        release()
        await pending
        limited.mockRestore()
      }
      if (latest) await (await upload.submit(latest))()
      const { report } = await runUploadJob(upload.id)
      expect(report!.error).toBeUndefined()
      expect(report!.imported).toHaveLength(totals.files)
    },
    120_000,
  )
  it.skipIf(process.env.LESSON3_FULL_GRADE_SLOW !== '1')(
    'checks and imports all 728 lessons, zipped, in the background with peak RSS under 1 GB',
    () => zippedWebParity('zip-728', { units: 67, lessons: 728, pictureMb: 2.3 }),
    3_600_000,
  )

  async function measure(lessons: number) {
    const { out } = await grade(`heap-${lessons}`, { units: 26, lessons, pictureMb: 2.3 })
    let peak = process.memoryUsage().heapUsed
    const sample = () => {
      peak = Math.max(peak, process.memoryUsage().heapUsed)
    }
    const timer = setInterval(sample, 20)
    const lines: string[] = []
    try {
      const code = await importLessons(fx.payload, out, {
        yes: true,
        ask: async () => false,
        print: (line) => {
          sample()
          lines.push(line)
        },
      })
      expect(code, lines.join('\n')).toBe(0)
      expect(lines).toHaveLength(26)
      expect(lines.every((line) => line.includes('imported'))).toBe(true)
      expect(peak).toBeLessThan(1_000_000_000)
    } finally {
      clearInterval(timer)
    }
  }

  it('imports 26 units with less than 1 GB of Node heap', () => measure(26), 240_000)
  it.skipIf(process.env.LESSON3_FULL_GRADE_SLOW !== '1')(
    'imports all 271 lessons with less than 1 GB of Node heap',
    () => measure(271),
    900_000,
  )
})
