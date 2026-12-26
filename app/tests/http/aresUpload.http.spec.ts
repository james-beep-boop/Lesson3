import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import JSZip from 'jszip'
import { createLocalReq } from 'payload'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import rawPilotSpec from '../../src/decks/vendor/fixtures/L1.spec.json'
import specFixture from '../../src/decks/vendor/fixtures/L9.spec.json'
import indices from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { readDeckAids } from '../../src/decks/storage'
import { zipExpandedBytes } from '../../src/lib/client/resumableZip/zipExpandedBytes'
import { uploadAresFilesEndpoint } from '../../src/endpoints/uploadAresFiles'
import { bundleToAresData } from '../../src/generator/adapter'
import { contractDrift } from '../../src/ingest/contract'
import {
  ARES_PART_BYTES,
  MAX_ARES_EXPANDED_BYTES,
  MAX_ARES_ZIP_BYTES,
} from '../../src/ingest/aresUpload/limits'
import { sha256 } from '../../src/ingest/lessonManifest'
import type { UploadChoices, UploadReport } from '../../src/ingest/aresUpload/types'
import { positiveIntEnv } from '../../src/lib/env'
import { deckReleaseFingerprint } from '../../src/lib/identity/deckReleaseFingerprint'
import { readInstallationId } from '../../src/lib/identity/installationId'
import { consumeRateLimit } from '../../src/lib/rateLimit'
import { RESOURCE_PHASE_KEYS } from '../../src/ingest/resourceLinks'
import { relId } from '../../src/lib/relId'
import { stripIds } from '../../src/lib/stripIds'
import { aresProperties, officeDocument, pdfDocument } from '../helpers/aresDocument'
import { clearRateLimitBuckets, drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { pdfInfo } from '../helpers/pdfInfo'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const tokens: Partial<Record<RoleKey, string>> = {}
const noChoices: UploadChoices = { destinations: {}, replace: [], replaceAll: false }
let fx: RoleFixture

const deckPath = 'Biology/SS1.1_Cell_Structure/L9.spec.json'
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const makeFile = (path: string, data: unknown) => new File([JSON.stringify(data)], path)
const plan = (id: string, grade = fx.subjectGrade.grade, lastTitle?: string) => ({
  ...planFixture,
  META: {
    ...planFixture.META,
    subject: fx.subject.name,
    grade,
    substrand_id: id,
    filePrefix: `${MARK}G${grade}_${id}`,
    titleDoc: `${MARK}Cell Structure ${id} Grade ${grade}`,
  },
  LESSONS: planFixture.LESSONS.map((lesson, index) =>
    index === 11 && lastTitle ? { ...lesson, title: lastTitle } : lesson,
  ),
})
const aids = {
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Plants',
      slide: specFixture.slides[0].title,
      intro: 'Compare the plant cells.',
      sections: [],
    },
  ],
}

function send(
  action: 'check' | 'select' | 'import',
  source: File[] | string | undefined,
  role?: RoleKey,
  choices = noChoices,
  checkToken?: string,
  confirmToken?: string,
  password?: string,
  client?: string,
  extraFiles?: File[],
) {
  const body = new FormData()
  body.set('action', action)
  if (Array.isArray(source)) {
    for (const file of source) body.append('files', file)
  } else if (source) {
    body.set('uploadId', source)
  }
  for (const file of extraFiles ?? []) body.append('files', file)
  body.set('choices', JSON.stringify(choices))
  if (checkToken) body.set('checkToken', checkToken)
  if (confirmToken) body.set('confirmToken', confirmToken)
  if (password !== undefined) body.set('password', password)
  return post(body, role, client)
}

function post(body: FormData, role?: RoleKey, client?: string) {
  return fetch(`${base}/api/ares-upload`, {
    method: 'POST',
    headers: {
      ...(role ? { Authorization: `JWT ${tokens[role]}` } : {}),
      ...(client ? { 'x-forwarded-for': client } : {}),
    },
    body,
  })
}

async function body<T>(response: Response, status = 200): Promise<T> {
  const data = await response.json()
  expect(response.status, JSON.stringify(data)).toBe(status)
  return data as T
}

async function confirm(report: UploadReport, role: RoleKey, choices = noChoices) {
  const response = await send('select', report.uploadId, role, choices, report.checkToken)
  return (await body<{ confirmToken: string }>(response)).confirmToken
}

async function importChecked(files: File[], role: RoleKey = 'siteAdmin', choices = noChoices) {
  const report = await body<UploadReport>(await send('check', files, role, choices))
  return body<UploadReport>(
    await send(
      'import',
      report.uploadId,
      role,
      choices,
      report.checkToken,
      await confirm(report, role, choices),
    ),
  )
}

async function archive(zip: JSZip, name = 'mixed.zip') {
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], name)
}

function storedDeckVersion(id: number) {
  return fx.payload.findByID({
    collection: 'deck-versions',
    id,
    depth: 0,
    showHiddenFields: true,
  })
}

async function seedDeck() {
  const seeded = await importChecked([
    makeFile('plan.json', plan('1.1')),
    makeFile('L9.spec.json', specFixture),
    makeFile('L9.aids.json', aids),
  ])
  expect(seeded.imported, JSON.stringify(seeded.rows)).toHaveLength(3)
  const { docs } = await fx.payload.find({
    collection: 'decks',
    depth: 0,
    where: { subjectGrade: { equals: fx.subjectGrade.id }, lessonNumber: { equals: 9 } },
  })
  expect(docs).toHaveLength(1)
  return docs[0]
}

async function seedGradeElevenPlan() {
  await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const otherPlan = makeFile('plan.json', plan('1.1', 11, 'Grade 11 Unit Summary'))
  const seeded = await importChecked([otherPlan])
  expect(seeded.imported, JSON.stringify(seeded.rows)).toHaveLength(1)
}

beforeEach(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'teacher', 'editor'] as const) {
    const response = await fetch(`${base}/api/users/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    tokens[role] = (await body<{ token: string }>(response)).token
  }
}, 60_000)

afterEach(async () => {
  await fx?.teardown()
})

it('authorizes confirmation and import by the checked copy ID', async () => {
  const site = 'siteAdmin'
  const files = [makeFile('plan.json', plan('99.keptCopy'))]
  const first = await body<UploadReport>(await send('check', files, site))
  expect(first.uploadId).toMatch(uuid)
  const approval = await confirm(first, site)
  const oldImport = (role?: RoleKey, uploadId = first.uploadId) =>
    send('import', uploadId, role, noChoices, first.checkToken, approval)

  expect((await oldImport()).status).toBe(401)
  expect((await oldImport('teacher')).status).toBe(403)
  expect((await oldImport('subjectAdmin')).status).toBe(404)
  expect(
    (await send('select', first.uploadId, 'subjectAdmin', noChoices, first.checkToken)).status,
  ).toBe(404)

  const current = await body<UploadReport>(await send('check', files, site))
  expect(current.uploadId).not.toBe(first.uploadId)
  const missing = await oldImport(site)
  expect(missing.status).toBe(409)
  expect(await missing.text()).toContain(
    'These files were checked more than an hour ago. Check them again.',
  )
  // The previous approval cannot be attached to a different copy, even of the same files.
  expect((await oldImport(site, current.uploadId)).status).toBe(409)
  expect((await send('select', current.uploadId, site, noChoices, first.checkToken)).status).toBe(
    409,
  )
  const receipt = await body<UploadReport>(
    await send(
      'import',
      current.uploadId,
      site,
      noChoices,
      current.checkToken,
      await confirm(current, site),
    ),
  )
  expect(receipt.rows).toEqual(current.rows)
  expect(receipt.imported).toEqual(['1'])
})

it('binds each plan update option to its review and confirmation', async () => {
  const initial = plan('99.planUpdateChoice')
  const files = (titleDoc: string) => [
    makeFile('plan.json', {
      ...initial,
      META: { ...initial.META, titleDoc: `${MARK}${titleDoc}` },
    }),
  ]
  const site = 'siteAdmin'
  const replace: UploadChoices = { ...noChoices, replaceAll: true, planUpdate: 'replace' }
  const add: UploadChoices = { ...noChoices, replaceAll: true, planUpdate: 'add-version' }
  await importChecked(files('Initial'))
  const {
    docs: [initialPlan],
  } = await fx.payload.find({
    collection: 'lesson-plans',
    where: { subjectGrade: { equals: fx.subjectGrade.id }, title: { equals: `${MARK}Initial` } },
    depth: 0,
  })
  const count = () =>
    fx.payload.count({
      collection: 'lesson-bundle-versions',
      where: { lessonPlan: { equals: initialPlan.id } },
    })
  const revised = files('Second')
  expect((await send('check', revised, undefined, replace)).status).toBe(401)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const)
    expect((await send('check', revised, role, replace)).status).toBe(403)
  const checked = await body<UploadReport>(await send('check', revised, site))
  expect(checked.planUpdateCheckTokens?.replace).toBeDefined()
  const addToken = await confirm(checked, site, add)
  const replacedCheck = { ...checked, checkToken: checked.planUpdateCheckTokens!.replace }
  expect(
    (
      await send(
        'import',
        checked.uploadId,
        site,
        replace,
        replacedCheck.checkToken,
        addToken,
        fx.password,
      )
    ).status,
  ).toBe(409)
  // Selecting a different mode with the first mode's check token cannot approve the import.
  expect((await send('select', checked.uploadId, site, replace, checked.checkToken)).status).toBe(
    409,
  )
  expect((await count()).totalDocs).toBe(1)
  const added = await body<UploadReport>(
    await send('import', checked.uploadId, site, add, checked.checkToken, addToken, fx.password),
  )
  expect(added.imported).toHaveLength(1)
  expect(added.rows[0].detail).toContain('Official version (2.0.0)')
  const addedPlan = await fx.payload.findByID({
    collection: 'lesson-plans',
    id: initialPlan.id,
    depth: 0,
  })
  expect(addedPlan).toMatchObject({
    officialChangeSource: 'upload',
    officialChangedBy: fx.users.siteAdmin.id,
    officialChangedFrom: relId(initialPlan.officialVersion),
  })

  const fresh = files('Third')
  const freshCheck = await body<UploadReport>(await send('check', fresh, site, replace))
  const token = await confirm(freshCheck, site, replace)
  expect(
    (
      await send(
        'import',
        freshCheck.uploadId,
        'subjectAdmin',
        replace,
        freshCheck.checkToken,
        token,
        fx.password,
      )
    ).status,
  ).toBe(403)
  expect(
    (await send('import', freshCheck.uploadId, site, replace, freshCheck.checkToken, token)).status,
  ).toBe(400)
  expect((await count()).totalDocs).toBe(2)
  const done = await body<UploadReport>(
    await send(
      'import',
      freshCheck.uploadId,
      site,
      replace,
      freshCheck.checkToken,
      token,
      fx.password,
    ),
  )
  expect(done.imported).toHaveLength(1)
  expect(done.rows[0].detail).toContain(
    'Replaces the Official (version 2.0.0) with a new version 1.0.0.',
  )
  const current = await fx.payload.findByID({
    collection: 'lesson-plans',
    id: initialPlan.id,
    depth: 0,
  })
  expect(current.round).toBe(2)
  expect(current).toMatchObject({
    officialChangeSource: 'upload',
    officialChangedBy: fx.users.siteAdmin.id,
    officialChangedFrom: relId(addedPlan.officialVersion),
  })
  const version = await fx.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: relId(current.officialVersion)!,
    depth: 0,
  })
  expect(version.semver).toBe('1.0.0')
  const old = await body<UploadReport>(await send('check', revised, site))
  expect(old.rows[0]).toMatchObject({
    status: 'refused',
    detail: expect.stringMatching(
      /^This is the plan that was replaced on .+\. Nothing was imported\.$/,
    ),
  })
  expect(old.planUpdateCheckTokens).toBeUndefined()
})

it('commits a lesson retirement only with an individual tick from an administrator of the plan', async () => {
  const makeRelease = (grade: number) => {
    const example = plan('99.683', grade)
    return {
      ...example,
      schemaVersion: '1.2.0',
      META: { ...example.META, unitId: `ARES-U-000683${grade}` },
      LESSONS: example.LESSONS.map((lesson, i) => ({
        ...lesson,
        lessonId: `ARES-L-0683${grade}${String(i + 1).padStart(2, '0')}`,
      })),
      FINAL_EXPLANATION: null,
      SUMMARY_TABLE: null,
    }
  }
  const earlier = makeRelease(fx.subjectGrade.grade)
  const shorter = (release: ReturnType<typeof makeRelease>) => [
    makeFile('new-release.json', { ...release, LESSONS: release.LESSONS.slice(0, -1) }),
  ]
  expect((await importChecked([makeFile('old-release.json', earlier)])).imported).toHaveLength(1)
  const files = shorter(earlier)
  const admin = 'subjectAdmin'
  const duplicate = await body<UploadReport>(
    await send('check', [...files, new File(files, 'copy.json')], admin),
  )
  expect(duplicate.rows).toHaveLength(2)
  for (const row of duplicate.rows) {
    expect(row).toMatchObject({
      status: 'refused',
      detail: expect.stringContaining('duplicate of'),
    })
    expect(row.denied).toBeUndefined()
  }
  const checked = await body<UploadReport>(await send('check', files, admin))
  const [row] = checked.rows
  expect(checked.planUpdateCheckTokens).toBeUndefined()
  expect((await send('check', files, admin, { ...noChoices, planUpdate: 'replace' })).status).toBe(
    403,
  )
  expect(row).toMatchObject({ status: 'replace', retirement: true, individual: true })
  expect(row.warnings?.join(' ')).toContain(earlier.LESSONS.at(-1)!.lessonId)
  const countVersions = () => fx.payload.count({ collection: 'lesson-bundle-versions' })
  const before = await countVersions()
  const bulk = { ...noChoices, replaceAll: true }
  const unticked = await send(
    'import',
    checked.uploadId,
    admin,
    bulk,
    checked.checkToken,
    await confirm(checked, admin, bulk),
  )
  expect((await body<UploadReport>(unticked)).imported).toEqual([])
  const ticked = { ...noChoices, replace: [row.id] }
  const checkedAgain = await body<UploadReport>(await send('check', files, admin))
  const token = await confirm(checkedAgain, admin, ticked)
  const commit = (role?: RoleKey) =>
    send('import', checkedAgain.uploadId, role, ticked, checkedAgain.checkToken, token, fx.password)
  expect((await commit()).status).toBe(401)
  expect((await commit('teacher')).status).toBe(403)
  for (const invalid of [undefined, 'forged'])
    expect(
      (await send('import', checkedAgain.uploadId, admin, ticked, checkedAgain.checkToken, invalid))
        .status,
    ).toBe(409)
  expect(await countVersions()).toEqual(before)
  expect((await body<UploadReport>(await commit(admin))).imported).toEqual([row.id])
  expect((await countVersions()).totalDocs).toBe(before.totalDocs + 1)

  await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const otherGrade = makeRelease(11)
  expect((await importChecked([makeFile('other-grade.json', otherGrade)])).imported).toHaveLength(1)
  const otherFiles = shorter(otherGrade)
  const refused = await body<UploadReport>(await send('check', otherFiles, admin), 403)
  const deniedTick = { ...noChoices, replace: [refused.rows[0].id] }
  const beforeDenied = await countVersions()
  expect(
    (
      await send(
        'import',
        refused.uploadId,
        admin,
        deniedTick,
        refused.checkToken,
        await confirm(refused, admin, deniedTick),
        fx.password,
      )
    ).status,
  ).toBe(403)
  expect(await countVersions()).toEqual(beforeDenied)
})

it('submits a checked R2 identity-only update and keeps the same Official and saved content', async () => {
  await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const example = plan('99.606', 11)
  const legacy = { ...example, FINAL_EXPLANATION: null, SUMMARY_TABLE: null }
  const load = async () => {
    const { docs } = await fx.payload.find({
      collection: 'lesson-plans',
      depth: 0,
      where: { title: { equals: legacy.META.titleDoc } },
    })
    expect(docs).toHaveLength(1)
    const plan = docs[0]
    const version = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: relId(plan.officialVersion)!,
      depth: 0,
    })
    return { plan, version }
  }
  const initial = await importChecked([makeFile('old.json', legacy)])
  expect(initial.imported).toHaveLength(1)
  const before = await load()
  const download = async () => {
    const response = await fetch(
      `${base}/api/lesson-bundle-versions/${before.version.id}/ares-export`,
      {
        headers: { Authorization: `JWT ${tokens.teacher}` },
      },
    )
    return body<{ schemaVersion: string; META: object; LESSONS: object[] }>(response)
  }
  const oldJson = await download()
  expect(oldJson.schemaVersion).toBe('1.1.0')
  expect(contractDrift(oldJson)).toEqual([])
  const r2 = {
    ...oldJson,
    schemaVersion: '1.2.0',
    META: { ...oldJson.META, unitId: 'ARES-U-B1010606' },
    LESSONS: oldJson.LESSONS.map((row, index) => ({
      ...row,
      lessonId: `ARES-L-B101${String(index + 1).padStart(4, '0')}`,
    })),
  }
  const json = JSON.stringify(r2)
  const manifest = {
    format: 1,
    release: { id: 'R2 published', date: '2026-12-04' },
    schemaVersion: '1.2.0',
    minProgram: '1.08',
    files: { 'r2.json': { sha256: sha256(json), kind: 'lesson-plan' } },
  }
  const file = await archive(
    new JSZip().file('LESSONS.json', JSON.stringify(manifest)).file('r2.json', json),
  )
  const report = await importChecked([file])
  expect(report.rows.find((row) => row.file.includes('r2.json'))).toMatchObject({
    status: 'new',
    // The documents the plan leaves out are a note in its details, not a warning.
    detail: expect.stringMatching(
      /^Saves the ARES IDs on version 1\.0\.0\. Technical details: FINAL_EXPLANATION has no sections/,
    ),
    warnings: [],
  })
  expect(report.imported).toHaveLength(1)
  const after = await load()
  expect(after.plan.id).toBe(before.plan.id)
  expect(after.plan.officialVersion).toBe(before.plan.officialVersion)
  expect(after.plan.aresUnitId).toBe(r2.META.unitId)
  expect(after.plan.aresLessons?.map((row) => row.lessonId)).toEqual(
    r2.LESSONS.map((row) => row.lessonId),
  )
  expect(after.version).toMatchObject({
    id: before.version.id,
    semver: before.version.semver,
    releaseFingerprint: before.version.releaseFingerprint,
    updatedAt: before.version.updatedAt,
  })
  // The lesson IDs are the only change to what the Word files are built from: they find the "Related
  // topic" notes (issue 1284).
  const built = bundleToAresData(before.version)
  expect(bundleToAresData(after.version)).toEqual({
    ...built,
    LESSONS: built.LESSONS.map((lesson, index) => ({
      ...(lesson as object),
      lessonId: r2.LESSONS[index]!.lessonId,
    })),
  })
  expect(await download()).toEqual(r2)
  const repeat = await importChecked([file])
  expect(repeat.imported).toEqual([])
  expect(repeat.rows.find((row) => row.file.includes('r2.json'))?.status).toBe('unchanged')
  const changed = JSON.stringify({
    ...r2,
    META: { ...r2.META, titleDoc: 'Different release content' },
  })
  const changedManifest = {
    ...manifest,
    files: { 'r2.json': { ...manifest.files['r2.json'], sha256: sha256(changed) } },
  }
  const conflict = await archive(
    new JSZip().file('LESSONS.json', JSON.stringify(changedManifest)).file('r2.json', changed),
  )
  const refused = await body<UploadReport>(await send('check', [conflict], 'siteAdmin'))
  expect(refused.rows.find((row) => row.file.includes('r2.json'))).toMatchObject({
    status: 'refused',
    detail: expect.stringContaining('its contents differ'),
  })
  expect(
    (
      await fx.payload.count({
        collection: 'lesson-bundle-versions',
        where: { lessonPlan: { equals: after.plan.id } },
      })
    ).totalDocs,
  ).toBe(1)
})

it('reviews the Indices R3 sample against its R2 plan and keeps the IDs on export and save', async () => {
  // Use the disposable role fixture's taxonomy. Keep the sample's unit, lesson and document IDs.
  const { documents, ...sampleMeta } = indices.META
  const meta = {
    ...sampleMeta,
    subject: fx.subject.name,
    grade: fx.subjectGrade.grade,
    titleDoc: `${MARK}${sampleMeta.titleDoc}`,
  }
  // The older release has other content. With the same content, R3 only adds its document IDs.
  const oldMeta = { ...meta, titleDoc: `${MARK}Indices, first edition` }
  const oldFile = makeFile('indices-r2.json', { ...indices, schemaVersion: '1.2.0', META: oldMeta })
  expect((await importChecked([oldFile])).imported).toHaveLength(1)
  const where = { aresUnitId: { equals: meta.unitId } }
  const {
    docs: [originalPlan],
  } = await fx.payload.find({ collection: 'lesson-plans', where, depth: 0 })
  const stored = (id: number) =>
    fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id,
      depth: 0,
      showHiddenFields: true,
    })
  const before = await stored(relId(originalPlan.officialVersion)!)
  const versionUrl = (id: number) => `${base}/api/lesson-bundle-versions/${id}`
  const headers = (role: RoleKey) => ({ Authorization: `JWT ${tokens[role]}` })
  const download = (id: number, role: RoleKey) =>
    fetch(`${versionUrl(id)}/ares-export`, { headers: headers(role) })
  const oldExport = await body<Record<string, unknown>>(await download(before.id, 'teacher'))
  expect(oldExport.schemaVersion).toBe('1.2.0')
  expect(oldExport.META).not.toHaveProperty('documents')
  expect(contractDrift(oldExport)).toEqual([])

  const files = [makeFile('indices-r3.json', { ...indices, META: { ...meta, documents } })]
  const choices: UploadChoices = { ...noChoices, replaceAll: true, planUpdate: 'add-version' }
  const site = 'siteAdmin'
  const review = await body<UploadReport>(await send('check', files, site, choices))
  expect(review.rows).toMatchObject([{ status: 'replace' }])
  expect(await stored(before.id)).toEqual(before)
  const approved = await confirm(review, site, choices)
  const imported = await body<UploadReport>(
    await send('import', review.uploadId, site, choices, review.checkToken, approved, fx.password),
  )
  expect(imported.imported).toHaveLength(1)
  const { docs: plans } = await fx.payload.find({ collection: 'lesson-plans', where, depth: 0 })
  expect(plans.map(({ id }) => id)).toEqual([originalPlan.id])
  const official = await stored(relId(plans[0].officialVersion)!)
  expect(official.id).not.toBe(before.id)
  expect(official.meta?.documents).toEqual(documents)
  expect(await stored(before.id)).toEqual(before)

  expect((await fetch(`${versionUrl(official.id)}/ares-export`)).status).toBe(401)
  expect((await download(999_999_999, 'teacher')).status).toBe(404)
  expect((await download(official.id, 'teacher')).status).toBe(403)
  expect((await download(official.id, 'editor')).status).toBe(403)
  const exported = await body<Record<string, unknown>>(await download(official.id, 'subjectAdmin'))
  expect(exported).toMatchObject({ schemaVersion: '1.3.0', META: { documents } })
  expect(contractDrift(exported)).toEqual([])

  const readable = await body<typeof official>(
    await fetch(`${versionUrl(official.id)}?depth=0`, { headers: headers('editor') }),
  )
  expect(readable.meta).not.toHaveProperty('documents')
  // An ordinary system read has no document IDs either; only a render asks for them.
  const ordinary = await fx.payload.findByID({
    collection: 'lesson-bundle-versions',
    id: official.id,
    depth: 0,
  })
  expect(bundleToAresData(ordinary).META).not.toHaveProperty('documents')

  // The PDF a teacher downloads carries its own document ID (issue 1165).
  const table = {
    Keywords: `${documents.StudentSummaryTable} ${meta.unitId}`,
    documentId: documents.StudentSummaryTable,
    kind: 'StudentSummaryTable',
    unitId: meta.unitId,
  }
  const pdfExport = `${versionUrl(official.id)}/export`
  await fetch(`${pdfExport}?as=pdf`, { method: 'POST', headers: headers('teacher') })
  await expect
    .poll(
      async () => {
        const file = await fetch(`${pdfExport}/doc?doc=studentSummaryTable&as=pdf`, {
          headers: headers('teacher'),
        })
        return file.status === 200 ? pdfInfo(await file.bytes()) : file.status
      },
      { timeout: 170_000, interval: 1500 },
    )
    .toMatchObject(table)

  const form = new FormData()
  form.set(
    'data',
    JSON.stringify({
      ...readable,
      meta: { ...readable.meta, documents: { LessonSequence: 'ARES-D-12345678' } },
      lessons: readable.lessons?.map((lesson, index) =>
        index === 0 ? { ...lesson, overview: 'A new lesson overview.' } : lesson,
      ),
    }),
  )
  // The editor's PDF of the unsaved copy has its base version's IDs, not the posted ones.
  const preview = await fetch(`${versionUrl(official.id)}/preview-pdf?doc=studentSummaryTable`, {
    method: 'POST',
    headers: headers('editor'),
    body: form,
  })
  expect(preview.status).toBe(200)
  expect(await pdfInfo(await preview.bytes())).toMatchObject(table)

  const saved = await body<{ id: number }>(
    await fetch(`${versionUrl(official.id)}/save-as-new`, {
      method: 'POST',
      headers: headers('editor'),
      body: form,
    }),
  )
  expect(await stored(saved.id)).toMatchObject({
    sourceVersion: official.id,
    meta: { documents },
  })
}, 300_000)

it.each([
  { manifest: 'no manifest', release: undefined },
  {
    manifest: 'a manifest naming the same release',
    release: { id: 'Indices', date: '2026-12-01' },
  },
])(
  'adds the document IDs of an R3 file to its saved R2 release with $manifest',
  async ({ release }) => {
    const { documents, ...sampleMeta } = indices.META
    const meta = {
      ...sampleMeta,
      subject: fx.subject.name,
      grade: fx.subjectGrade.grade,
      titleDoc: `${MARK}${sampleMeta.titleDoc}`,
    }
    const upload = (schemaVersion: string, META: object) => {
      const json = JSON.stringify({ ...indices, schemaVersion, META })
      const zip = new JSZip().file('indices.json', json)
      if (release) {
        const files = { 'indices.json': { sha256: sha256(json) } }
        const manifest = { format: 1, release, schemaVersion, minProgram: '1.08', files }
        zip.file('LESSONS.json', JSON.stringify(manifest))
      }
      return archive(zip, 'indices.zip')
    }
    const rowOf = (report: UploadReport) => report.rows.find(({ kind }) => kind === 'lesson-plan')
    const load = async () => {
      const { docs: plans } = await fx.payload.find({
        collection: 'lesson-plans',
        where: { aresUnitId: { equals: meta.unitId } },
        depth: 0,
      })
      const { docs: versions } = await fx.payload.find({
        collection: 'lesson-bundle-versions',
        where: { lessonPlan: { in: plans.map(({ id }) => id) } },
        depth: 0,
        showHiddenFields: true,
      })
      return { plans, versions }
    }
    expect((await importChecked([await upload('1.2.0', meta)])).imported).toHaveLength(1)
    const before = await load()
    expect(before.versions).toHaveLength(1)
    const versionId = before.versions[0].id
    expect(relId(before.plans[0].officialVersion)).toBe(versionId)

    // What a teacher downloads: the IDs in the Word file's custom properties, or none.
    const word = async () => {
      const url = `${base}/api/lesson-bundle-versions/${versionId}/export`
      const headers = { Authorization: `JWT ${tokens.teacher}` }
      await fetch(`${url}?as=docx`, { method: 'POST', headers })
      let bytes: ArrayBuffer | undefined
      await expect
        .poll(
          async () => {
            const file = await fetch(`${url}/doc?doc=lessonSequence&as=docx`, { headers })
            if (file.status === 200) bytes = await file.arrayBuffer()
            return file.status
          },
          { timeout: 120_000, interval: 1500 },
        )
        .toBe(200)
      const zip = await JSZip.loadAsync(bytes!)
      return (await zip.file('docProps/custom.xml')?.async('string')) ?? ''
    }
    expect(await word()).not.toContain('ARES-D-')

    const r3 = await upload('1.3.0', { ...meta, documents })
    const report = await importChecked([r3])
    expect(report.imported).toHaveLength(1)
    expect(rowOf(report)).toMatchObject({
      status: 'new',
      detail: expect.stringContaining(
        'You already have this exact plan (version 1.0.0). Its document IDs are added to that version.',
      ),
    })
    const after = await load()
    expect(after.plans).toEqual(before.plans)
    expect(after.versions).toEqual([
      { ...before.versions[0], meta: { ...before.versions[0].meta, documents } },
    ])
    const custom = await word()
    expect(custom).toContain('documentId')
    expect(custom).toContain(documents.LessonSequence)

    const repeat = await importChecked([r3])
    expect(repeat.imported).toEqual([])
    expect(rowOf(repeat)).toMatchObject({
      status: 'unchanged',
      detail: expect.stringContaining(
        'You already have this exact plan (version 1.0.0). Nothing changes.',
      ),
    })
    const other = { ...meta, documents: { ...documents, SummaryTable: 'ARES-D-00001177' } }
    const conflict = await body<UploadReport>(
      await send('check', [await upload('1.3.0', other)], 'siteAdmin'),
    )
    expect(rowOf(conflict)).toMatchObject({
      status: 'refused',
      detail:
        'The document IDs do not match this saved release. Check the document IDs in the upstream file.',
    })
    expect(await load()).toEqual(after)
  },
  300_000,
)

it('returns sign-in guidance without a cookie and logs only upload sign-in diagnostics', async () => {
  const message =
    'Your sign-in was not accepted for this upload. Sign out, sign in again, and retry.'
  const response = await send('check', [])
  expect(await body(response, 401)).toMatchObject({ errors: [{ message }] })

  // The HTTP server runs in another process. Capture the handler's logger here.
  const warn = vi.spyOn(fx.payload.logger, 'warn').mockImplementation(() => {})
  try {
    const reject = async (headers: Headers) => {
      const req = await createLocalReq({ req: { headers } }, fx.payload)
      await expect(uploadAresFilesEndpoint.handler(req)).rejects.toMatchObject({
        message,
        status: 401,
      })
    }
    await reject(new Headers())
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        tokenCookiePresent: false,
        tokenCookieCount: 0,
        origin: null,
        secFetchSite: null,
        originInCsrf: false,
        unverifiedTokenClaims: [],
      },
      'ARES upload sign-in rejected',
    )

    warn.mockClear()
    const now = Math.floor(Date.now() / 1000)
    const email = 'private@example.test'
    const sid = 'private-session'
    const token = (claims: object) =>
      ['header', Buffer.from(JSON.stringify(claims)).toString('base64url'), 'signature'].join('.')
    const expired = token({ exp: now - 600, email, sid })
    const future = token({ exp: now + 600, email })
    const malformed = '%invalid'
    const name = `${fx.payload.config.cookiePrefix}-token`
    const origin = fx.payload.config.csrf[0] ?? 'https://upload.example.test'
    await reject(
      new Headers({
        Cookie: `${name}=${expired}; unrelated=${expired}; ${name}=${future}; ${name}=${malformed}`,
        Origin: origin,
        'Sec-Fetch-Site': 'same-origin',
      }),
    )
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      {
        tokenCookiePresent: true,
        tokenCookieCount: 3,
        origin,
        secFetchSite: 'same-origin',
        originInCsrf: fx.payload.config.csrf.includes(origin),
        unverifiedTokenClaims: [
          { expiresInSeconds: expect.closeTo(-600, -1), sidPresent: true },
          { expiresInSeconds: expect.closeTo(600, -1), sidPresent: false },
          null,
        ],
      },
      'ARES upload sign-in rejected',
    )
  } finally {
    warn.mockRestore()
  }
})

it('gates uploads before writing and refuses out-of-scope files by kind and destination', async () => {
  const file = makeFile('plan.json', plan('1.1'))
  expect((await send('check', [file])).status).toBe(401)
  for (const role of ['teacher', 'editor'] as const)
    expect((await send('check', [file], role)).status).toBe(403)
  const refused = await body<UploadReport>(await send('check', [file], 'subjectAdmin'), 403)
  expect(refused.rows[0]).toMatchObject({
    status: 'refused',
    detail: expect.stringContaining('Only a Site administrator'),
  })

  await seedGradeElevenPlan()
  const outside = makeFile('notes.json', {
    ...specFixture,
    unit_map_titles: [...specFixture.unit_map_titles.slice(0, 11), 'Grade 11 Unit Summary'],
  })
  const outsideReport = await body<UploadReport>(
    await send('check', [outside], 'subjectAdmin'),
    403,
  )
  expect(outsideReport.rows[0]).toMatchObject({
    status: 'refused',
    sentence: expect.stringMatching(/Grade 11.*Lesson 9/),
  })
  const missing = { ...noChoices, destinations: { '1': { plan: 2_147_483_647, lesson: 1 } } }
  expect((await send('check', [outside], 'siteAdmin', missing)).status).toBe(404)
}, 60_000)

it('refuses an ID-matched presentation for callers who do not administer its subject and grade', async () => {
  const unitId = 'ARES-U-DK702200'
  const identified = plan('99.702', 11)
  await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const seed = await importChecked([
    makeFile('plan.json', {
      ...identified,
      schemaVersion: '1.2.0',
      META: { ...identified.META, unitId },
      LESSONS: identified.LESSONS.map((lesson) => ({
        ...lesson,
        lessonId: `ARES-L-DK7022${String(lesson.number).padStart(2, '0')}`,
      })),
      // The 1.0.0 fixture's rubric predates the fourth level required by 1.2.0.
      FINAL_EXPLANATION: null,
    }),
  ])
  expect(seed.imported, JSON.stringify(seed.rows)).toHaveLength(1)
  const files = [
    makeFile('L3.spec.json', {
      ...specFixture,
      unitId,
      lessonId: 'ARES-L-DK702209',
    }),
  ]
  const before = await fx.payload.count({ collection: 'decks' })
  expect((await send('check', files)).status).toBe(401)
  expect((await send('check', files, 'teacher')).status).toBe(403)
  expect(
    (await body<UploadReport>(await send('check', files, 'subjectAdmin'), 403)).rows[0],
  ).toMatchObject({
    status: 'refused',
    sentence: expect.stringMatching(/Grade 11.*Lesson 9/),
    detail: expect.stringContaining('subjects and grades you administer'),
  })
  expect((await body<UploadReport>(await send('check', files, 'siteAdmin'))).rows[0]).toMatchObject(
    {
      status: 'new',
      sentence: expect.stringMatching(/Grade 11.*Lesson 9/),
    },
  )
  expect(await fx.payload.count({ collection: 'decks' })).toEqual(before)

  const {
    docs: [target],
  } = await fx.payload.find({
    collection: 'lesson-plans',
    where: { aresUnitId: { equals: unitId } },
    depth: 0,
  })
  for (const destination of [
    { plan: fx.plan.id, lesson: 1 },
    { plan: target.id, lesson: 3 },
  ]) {
    const report = await body<UploadReport>(
      await send('check', files, 'siteAdmin', { ...noChoices, destinations: { '1': destination } }),
    )
    expect(report.rows[0]).toMatchObject({
      status: 'refused',
      detail: expect.stringMatching(
        /^This presentation is for .*Lesson 9.*, not the lesson you chose\.$/,
      ),
    })
  }
  expect((await importChecked(files)).imported).toHaveLength(1)
  expect(
    (
      await fx.payload.find({
        collection: 'decks',
        where: { lessonPlan: { equals: target.id }, lessonNumber: { equals: 9 } },
        depth: 0,
      })
    ).docs,
  ).toHaveLength(1)
}, 60_000)

it('adds document IDs to a saved presentation for a Site administrator only, and keeps them on a save', async () => {
  const deck = await seedDeck()
  const officialId = relId(deck.officialVersion)!
  const before = await storedDeckVersion(officialId)
  const documents = { Presentation: 'ARES-D-HT120101', TeacherNotes: 'ARES-D-HT120102' }
  const documentId = 'ARES-D-HT120103'
  const withIds = [
    makeFile('L9.spec.json', { ...specFixture, documents }),
    makeFile('L9.aids.json', { aids: [{ ...aids.aids[0], documentId }] }),
  ]
  const site = 'siteAdmin'

  expect((await send('check', withIds)).status).toBe(401)
  expect((await send('check', withIds, 'teacher')).status).toBe(403)
  const denied = await body<UploadReport>(await send('check', withIds, 'subjectAdmin'), 403)
  expect(denied.rows[0]).toMatchObject({
    status: 'refused',
    detail: expect.stringContaining('Only a Site administrator can add its document IDs.'),
  })
  const checked = await body<UploadReport>(await send('check', withIds, site))
  expect(checked.rows).toMatchObject([
    { status: 'new', detail: expect.stringContaining('Its document IDs are added') },
    { status: 'new', detail: expect.stringContaining('Their document IDs are added') },
  ])
  const approval = await confirm(checked, site)
  const add = (role?: RoleKey) =>
    send('import', checked.uploadId, role, noChoices, checked.checkToken, approval)
  expect((await add()).status).toBe(401)
  expect((await add('teacher')).status).toBe(403)
  expect((await add('subjectAdmin')).status).toBe(404)
  expect(await storedDeckVersion(officialId)).toEqual(before)
  expect((await body<UploadReport>(await add(site))).imported).toHaveLength(2)
  // The same version, with its IDs.
  const after = await storedDeckVersion(officialId)
  expect(after).toEqual({
    ...before,
    spec: { ...before.spec, documents: { ...before.spec?.documents, ...documents } },
    aids: before.aids?.map((row) => ({ ...row, documentId })),
  })
  expect(
    (await fx.payload.count({ collection: 'deck-versions', where: { deck: { equals: deck.id } } }))
      .totalDocs,
  ).toBe(1)

  // Nobody reads the IDs, and a save keeps the stored ones whatever it sends.
  const versionUrl = `${base}/api/deck-versions/${officialId}`
  const headers = (role: RoleKey) => ({ Authorization: `JWT ${tokens[role]}` })
  const shown = await body<typeof after>(
    await fetch(`${versionUrl}?depth=0`, { headers: headers('editor') }),
  )
  expect(shown.spec).not.toHaveProperty('documents')
  expect(shown).not.toHaveProperty('aids')
  const save = (role?: RoleKey) => {
    const form = new FormData()
    form.set(
      'data',
      JSON.stringify({
        ...shown,
        spec: {
          ...shown.spec,
          lesson_oneliner: 'Compare the cells in my words.',
          documents: { Presentation: 'ARES-D-HT120199' },
        },
        aids: [{ ...aids.aids[0], documentId: 'ARES-D-HT120198' }],
      }),
    )
    return fetch(`${versionUrl}/save-as-new`, {
      method: 'POST',
      headers: role ? headers(role) : {},
      body: form,
    })
  }
  expect((await save()).status).toBe(401)
  expect((await save('teacher')).status).toBe(403)
  const saved = await body<{ id: number }>(await save('editor'))
  expect(await storedDeckVersion(saved.id)).toMatchObject({
    sourceVersion: officialId,
    spec: { lesson_oneliner: 'Compare the cells in my words.', documents },
    aids: [{ documentId }],
  })

  // Another document has the ID. A subject administrator is not told its title.
  const planDocument = 'ARES-D-HT120104'
  await drizzleOf(fx.payload).execute(sql`
    UPDATE lesson_bundle_versions SET meta_documents_summary_table = ${planDocument}
    WHERE lesson_plan_id = ${relId(deck.lessonPlan)}
  `)
  const first = (Presentation: string) => [
    makeFile('L1.spec.json', {
      ...pilotDeckSpec(),
      unit_map_titles: specFixture.unit_map_titles,
      documents: { Presentation, TeacherNotes: 'ARES-D-HT120105' },
    }),
  ]
  for (const [id, owner, title] of [
    [documents.TeacherNotes, 'TeacherNotes of another presentation', deck.title],
    [documentId, 'Handout of another presentation', deck.title],
    [planDocument, 'SummaryTable of a lesson plan', `${MARK}Cell Structure`],
  ]) {
    const { rows } = await body<UploadReport>(await send('check', first(id), 'subjectAdmin'))
    expect(rows).toMatchObject([
      { status: 'refused', detail: expect.stringContaining(`${id} already belongs to ${owner}`) },
    ])
    expect(rows[0].detail).not.toContain(title)
  }

  // Once the presentation is deleted its ID is free, and then the deleted one cannot come back.
  const api = (path: string, role: RoleKey | undefined, method: string) =>
    fetch(`${base}/api/${path}`, { method, headers: role ? headers(role) : {} })
  expect((await api(`decks/${deck.id}`, site, 'DELETE')).status).toBe(200)
  expect((await importChecked(first(documents.Presentation))).imported).toHaveLength(1)
  const { items } = await body<{ items: { id: string; kind: string; title: string }[] }>(
    await api('recently-deleted', site, 'GET'),
  )
  const held = items.find(({ kind, title }) => kind === 'decks' && title === deck.title)!
  const restore = (role?: RoleKey) => api(`recently-deleted/${held.id}/restore`, role, 'POST')
  expect((await restore()).status).toBe(401)
  expect((await restore('teacher')).status).toBe(403)
  expect((await restore('subjectAdmin')).status).toBe(404)
  const refused = await body<{ errors: { message: string }[] }>(await restore(site), 409)
  expect(refused.errors[0].message).toBe('Another document now uses a document ID of this item.')
}, 120_000)

it('places and replaces Quick Checks by their document IDs for a Site administrator only', async () => {
  const site = 'siteAdmin'
  const unitId = 'ARES-U-HT121500'
  const lessonId = 'ARES-L-HT121503'
  const documentId = 'ARES-D-HT121501'
  const original = plan('1.1')
  const lessonPlan = {
    ...original,
    schemaVersion: '1.2.0',
    META: { ...original.META, unitId },
    LESSONS: original.LESSONS.map((lesson, index) => ({
      ...lesson,
      lessonId: `ARES-L-HT1215${String(index + 1).padStart(2, '0')}`,
    })),
    // The 1.0.0 fixture's rubric predates the fourth level required by 1.2.0.
    FINAL_EXPLANATION: null,
  }
  expect((await importChecked([makeFile('plan.json', lessonPlan)])).imported).toHaveLength(1)
  const properties = aresProperties({ documentId, unitId, lessonId })
  const quickCheck = (name: string, bytes: Buffer) => new File([new Uint8Array(bytes)], name)
  const files = [
    quickCheck('renamed.docx', await officeDocument(properties)),
    quickCheck('renamed.pdf', await pdfDocument(properties, 'first')),
  ]
  const stored = async () =>
    (
      await fx.payload.find({
        collection: 'supporting-files',
        where: { documentId: { equals: documentId } },
        sort: 'title',
        depth: 0,
      })
    ).docs

  expect((await send('check', files)).status).toBe(401)
  expect((await send('check', files, 'teacher')).status).toBe(403)
  const denied = await body<UploadReport>(await send('check', files, 'subjectAdmin'), 403)
  expect(denied.rows).toMatchObject([
    { status: 'refused', denied: true },
    { status: 'refused', denied: true },
  ])
  const added = await importChecked(files)
  expect(added.imported).toHaveLength(2)
  expect(added.rows).toMatchObject([
    { placedBy: 'id', sentence: expect.stringContaining('Lesson 3') },
    { placedBy: 'id' },
  ])
  expect(await stored()).toMatchObject([
    { title: 'renamed.docx', kind: 'quick-check', lessonNumber: 3 },
    { title: 'renamed.pdf', kind: 'quick-check', lessonNumber: 3 },
  ])

  // A changed file follows the same choice and password rules as other replacements.
  const changed = await body<UploadReport>(
    await send(
      'check',
      [quickCheck('changed.pdf', await pdfDocument(properties, 'second'))],
      site,
      { ...noChoices, replaceAll: true },
    ),
  )
  expect(changed.rows).toMatchObject([
    {
      status: 'replace',
      detail: 'Replaces “renamed.pdf”, which moves to Recently deleted.',
    },
  ])
  const choices = { ...noChoices, replaceAll: true }
  const token = await confirm(changed, site, choices)
  const replace = (role?: RoleKey, password?: string) =>
    send('import', changed.uploadId, role, choices, changed.checkToken, token, password)
  expect((await replace(undefined, fx.password)).status).toBe(401)
  expect((await replace('teacher', fx.password)).status).toBe(403)
  expect((await replace('subjectAdmin', fx.password)).status).toBe(404)
  expect((await replace(site)).status).toBe(400)
  expect((await stored()).map(({ title }) => title)).toEqual(['renamed.docx', 'renamed.pdf'])
  expect((await body<UploadReport>(await replace(site, fx.password))).imported).toHaveLength(1)
  const [replacement] = await stored()
  expect(replacement.title).toBe('changed.pdf')

  // The older copy waits in Recently deleted, and comes back only once the newer one is gone.
  const api = (path: string, role: RoleKey | undefined, method: string) =>
    fetch(`${base}/api/${path}`, {
      method,
      headers: role ? { Authorization: `JWT ${tokens[role]}` } : {},
    })
  const { items } = await body<{ items: { id: string; title: string }[] }>(
    await api('recently-deleted', site, 'GET'),
  )
  const held = items.find(({ title }) => title === 'renamed.pdf')!
  const restore = (role?: RoleKey) => api(`recently-deleted/${held.id}/restore`, role, 'POST')
  expect((await restore()).status).toBe(401)
  expect((await restore('teacher')).status).toBe(403)
  const refused = await body<{ errors: { message: string }[] }>(await restore(site), 409)
  expect(refused.errors[0].message).toBe(
    'A newer copy of this document is already here, so this one cannot be restored.',
  )
  expect((await api(`supporting-files/${replacement.id}`, site, 'DELETE')).status).toBe(200)
  expect((await restore(site)).status).toBe(200)
  expect((await stored()).map(({ title }) => title)).toEqual(['renamed.docx', 'renamed.pdf'])

  // A presentation cannot take the ID, and a subject administrator is not told the file's title.
  const deck = makeFile('L1.spec.json', {
    ...pilotDeckSpec(),
    unit_map_titles: specFixture.unit_map_titles,
    documents: { Presentation: documentId },
  })
  const { rows } = await body<UploadReport>(await send('check', [deck], 'subjectAdmin'))
  expect(rows).toMatchObject([
    {
      status: 'refused',
      detail: expect.stringContaining(
        `${documentId} already belongs to quick-check of a supporting document`,
      ),
    },
  ])
}, 120_000)

it('refuses Quick Checks and their quiz list for callers without Site administrator access', async () => {
  const files = [
    new File(['%PDF-1.7'], 'Biology_G10_SS1.2_Chemicals_of_Life_L3_QuickCheck.pdf'),
    makeFile('Biology_Chemicals_of_Life_quiz.json', {
      quizSchemaVersion: '1.0.0',
      meta: {
        unitId: 'ARES-U-B1010684',
        subject: 'Biology',
        grade: 10,
        substrandId: '1.2',
        substrandName: 'Chemicals of Life',
        filePrefix: 'Biology_Chemicals_of_Life',
      },
      lessons: [{ number: 3, title: 'Lesson Three', lessonId: 'ARES-L-B1010683', quiz: [] }],
    }),
  ]
  const before = await fx.payload.count({ collection: 'supporting-files' })
  expect((await send('check', files)).status).toBe(401)
  expect((await send('check', files, 'teacher')).status).toBe(403)
  const refused = await body<UploadReport>(await send('check', files, 'subjectAdmin'), 403)
  expect(refused.rows).toEqual([
    expect.objectContaining({ kind: 'supporting-file', status: 'refused', denied: true }),
    expect.objectContaining({ kind: 'quick-check-list', status: 'refused', denied: true }),
  ])
  expect(await fx.payload.count({ collection: 'supporting-files' })).toEqual(before)
}, 60_000)

it('checks a direct ARES upload larger than Next’s default proxy buffer', async () => {
  const lessonPlan = plan('1.1')
  const paper = new Uint8Array(
    await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)),
  )
  const filename = `${lessonPlan.META.filePrefix}_L9_QuickCheck.pdf`
  const files = [
    makeFile('plan.json', lessonPlan),
    new File([paper, new Uint8Array(11 * 1024 * 1024).fill(32)], filename),
  ]
  const report = await body<UploadReport>(await send('check', files, 'siteAdmin'))
  expect(report.rows).toEqual(
    expect.arrayContaining([
      expect.objectContaining({ file: filename, kind: 'supporting-file', status: 'new' }),
    ]),
  )
})

it('checks and writes a mixed batch, then skips unchanged copies', async () => {
  await seedGradeElevenPlan()
  const lessonPlan = plan('1.1')
  const paper = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const paperPath = `papers/${lessonPlan.META.filePrefix}_L9_QuickCheck.pdf`
  const artId = specFixture.hero.art_id
  const logo = await readFile(
    new URL('../../src/decks/vendor/data/logos/Seavuria_Logo.png', import.meta.url),
  )
  const zip = new JSZip()
    .file(deckPath, JSON.stringify(specFixture))
    .file('Biology/SS1.1_Cell_Structure/L9.aids.json', JSON.stringify(aids))
    .file(
      'Biology/SS1.1_Cell_Structure/L1.spec.json',
      JSON.stringify({ ...pilotDeckSpec(), unit_map_titles: specFixture.unit_map_titles }),
    )
    .file(`pictures/${artId}.png`, logo)
    .file('L3.spec.json', JSON.stringify(lessonPlan))
    .file(paperPath, paper)
    .file('notes.js', 'throw new Error("never run this")')
  const files = [await archive(zip)]
  const before = await fx.payload.count({ collection: 'decks' })
  const report = await body<UploadReport>(await send('check', files, 'siteAdmin'))
  expect(
    Object.fromEntries(report.rows.map(({ file, status }) => [file, status])),
    JSON.stringify(report.rows, null, 2),
  ).toEqual({
    [`mixed.zip/${deckPath}`]: 'new',
    'mixed.zip/Biology/SS1.1_Cell_Structure/L9.aids.json': 'new',
    'mixed.zip/Biology/SS1.1_Cell_Structure/L1.spec.json': 'new',
    [`mixed.zip/pictures/${artId}.png`]: 'new',
    'mixed.zip/L3.spec.json': 'new',
    [`mixed.zip/${paperPath}`]: 'new',
    'mixed.zip/notes.js': 'unrecognised',
  })
  expect(report.rows.find(({ file }) => file.endsWith(deckPath))?.sentence).toContain(
    'Lesson 9, Specialised Plant Cells',
  )
  expect(await fx.payload.count({ collection: 'decks' })).toEqual(before)
  const token = await confirm(report, 'siteAdmin')
  expect(
    (
      await send(
        'import',
        report.uploadId,
        'siteAdmin',
        noChoices,
        report.checkToken,
        '0'.repeat(64),
      )
    ).status,
  ).toBe(409)
  expect(
    (
      await send(
        'import',
        report.uploadId,
        'siteAdmin',
        { ...noChoices, replaceAll: true },
        report.checkToken,
        token,
      )
    ).status,
  ).toBe(409)
  zip.file('notes.js', 'throw new Error("edited but still skipped")')
  const changed = await send(
    'import',
    report.uploadId,
    'siteAdmin',
    noChoices,
    report.checkToken,
    token,
    undefined,
    undefined,
    [await archive(zip)],
  )
  expect(changed.status).toBe(409)
  expect(await changed.text()).toContain('Check the files again')
  expect(await fx.payload.count({ collection: 'decks' })).toEqual(before)

  const done = await body<UploadReport>(
    await send('import', report.uploadId, 'siteAdmin', noChoices, report.checkToken, token),
  )
  expect(done.imported).toHaveLength(6)
  const { docs: decks } = await fx.payload.find({
    collection: 'decks',
    where: { subjectGrade: { equals: fx.subjectGrade.id } },
    depth: 0,
  })
  expect(decks.map(({ lessonNumber }) => lessonNumber).sort()).toEqual([1, 9])
  const ninth = decks.find(({ lessonNumber }) => lessonNumber === 9)!
  const version = await storedDeckVersion(relId(ninth.officialVersion)!)
  expect(version.semver).toBe('1.0.0')
  const originInstallation = await readInstallationId(fx.payload)
  expect(ninth.uid).toMatch(uuid)
  expect(version.uid).toMatch(uuid)
  expect(version.originInstallation).toBe(originInstallation)
  expect(version.releaseFingerprint).toBe(deckReleaseFingerprint(specFixture, aids))
  expect(readDeckAids(version.aids)).toEqual(aids)
  const { docs: supporting } = await fx.payload.find({
    collection: 'supporting-files',
    where: { lessonPlan: { equals: relId(ninth.lessonPlan) } },
    depth: 0,
  })
  expect(supporting).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        lessonNumber: 9,
        kind: 'quick-check',
        uid: expect.stringMatching(uuid),
        originInstallation,
        contentHash: `sha256:${createHash('sha256').update(paper).digest('hex')}`,
      }),
      expect.objectContaining({ lessonNumber: 9, kind: 'deck-art' }),
    ]),
  )
  const repeated = await body<UploadReport>(await send('check', files, 'siteAdmin'))
  expect(repeated.rows.filter(({ status }) => status === 'unchanged')).toHaveLength(6)
}, 90_000)

it('requires a choice for mismatched hints, ambiguous titles and no match, without holding the rest of the upload', async () => {
  await seedDeck()
  // The saved presentation includes teacher aids, so checking the spec alone requests replacement.
  const files = [makeFile('notes.json', specFixture), makeFile('plan.json', plan('1.1'))]
  const refused = await body<UploadReport>(await send('check', files, 'subjectAdmin'), 403)
  expect(refused.rows).toEqual([
    expect.objectContaining({
      status: 'refused',
      denied: true,
      detail: 'Only a Site administrator can replace an existing presentation.',
    }),
    expect.objectContaining({ status: 'refused', denied: true }),
  ])

  const initial = await body<UploadReport>(await send('check', files, 'siteAdmin'))
  expect(initial.rows[0].sentence).toContain('Specialised Plant Cells')
  expect(initial.rows.map(({ status }) => status)).toEqual(['replace', 'unchanged'])
  const z = new JSZip().file(
    'Chemistry/SS1.1_Cell_Structure/L9.spec.json',
    JSON.stringify(specFixture),
  )
  const wrongPath = await body<UploadReport>(
    await send('check', [await archive(z)], 'subjectAdmin'),
  )
  expect(wrongPath.rows[0]).toMatchObject({
    status: 'check',
    picker: true,
    detail: 'The titles and the folder disagree about the lesson. Choose the right lesson.',
  })

  const duplicate = makeFile('another-plan.json', plan('2.2'))
  expect((await importChecked([duplicate])).imported).toHaveLength(1)
  const ambiguous = await body<UploadReport>(
    await send('check', [makeFile('notes.json', specFixture)], 'siteAdmin'),
  )
  expect(ambiguous.rows[0].detail).toBe('The titles fit more than one lesson. Choose the lesson.')

  const unmatched = makeFile('notes.json', {
    ...specFixture,
    unit_map_titles: ['An unmatched title'],
  })
  const other = makeFile(
    'unrelated-plan.json',
    plan('8.8', fx.subjectGrade.grade, 'Some other lesson'),
  )
  const report = await body<UploadReport>(await send('check', [unmatched, other], 'siteAdmin'))
  expect(report.rows[0]).toMatchObject({ status: 'check', picker: true })
  const target = report.plans.find(({ label }) => label.includes('2.2'))!
  const choices = {
    ...noChoices,
    destinations: { [report.rows[0].id]: { plan: target.id, lesson: 9 } },
  }
  expect((await importChecked([unmatched, other], 'siteAdmin', choices)).imported).toHaveLength(2)
}, 90_000)

it('replaces or adds a changed presentation under either choice and deletes nothing a person made', async () => {
  const deck = await seedDeck()
  const original = await storedDeckVersion(relId(deck.officialVersion)!)
  const spec = stripIds(original.spec) as typeof original.spec
  const save = (semver: string) =>
    fx.payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        author: fx.users.editor.id,
        semver,
        spec: { ...spec, lesson_oneliner: `Teacher notes for version ${semver}.` },
        sourceVersion: original.id,
      },
    })
  const saved = await save('1.0.1')
  const changed = (note: string) => [
    makeFile('notes.json', {
      ...specFixture,
      unit_map_titles: ['Manually placed'],
      lesson_oneliner: note,
    }),
  ]
  const choices = {
    ...noChoices,
    destinations: { '1': { plan: relId(deck.lessonPlan)!, lesson: 9 } },
  }
  const replaceMode: UploadChoices = { ...choices, replaceAll: true, planUpdate: 'replace' }
  const add: UploadChoices = { ...choices, replaceAll: true, planUpdate: 'add-version' }
  const files = changed('A revised deck.')
  const recentlyDeleted = async () =>
    (
      await body<{ items: { id: string; title: string; kind: string }[] }>(
        await fetch(`${base}/api/recently-deleted`, {
          headers: { Authorization: `JWT ${tokens.siteAdmin}` },
        }),
      )
    ).items
  const readVersion = (role: RoleKey, id: number) =>
    fetch(`${base}/api/deck-versions/${id}?depth=0`, {
      headers: { Authorization: `JWT ${tokens[role]}` },
    }).then(({ status }) => status)

  // Signed out, a Teacher, and a Subject-grade administrator choosing Replace are refused.
  expect((await send('check', files, undefined, replaceMode)).status).toBe(401)
  expect((await send('check', files, 'teacher', replaceMode)).status).toBe(403)
  expect((await send('check', files, 'subjectAdmin', replaceMode)).status).toBe(403)
  const refused = await body<UploadReport>(await send('check', files, 'subjectAdmin', choices), 403)
  expect(refused.rows[0]).toMatchObject({
    status: 'refused',
    detail: 'Only a Site administrator can replace an existing presentation.',
  })
  // Whether the import names the refused row by id or asks to replace all, it is refused.
  for (const approved of [
    { ...choices, replaceAll: true },
    { ...choices, replace: [refused.rows[0].id] },
  ]) {
    expect(
      (
        await send(
          'import',
          refused.uploadId,
          'subjectAdmin',
          approved,
          refused.checkToken,
          await confirm(refused, 'subjectAdmin', approved),
          fx.password,
        )
      ).status,
    ).toBe(403)
  }

  const report = await body<UploadReport>(await send('check', files, 'siteAdmin', replaceMode))
  expect(report.rows[0]).toMatchObject({
    status: 'replace',
    detail:
      "Replaces the Official (version 1.0.0) with a new version 1.0.0. 1 saved version stays, marked 'Based on an older presentation'.",
    planUpdate: {
      nextVersion: '2.0.0',
      details: {
        'add-version': 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
      },
    },
  })
  // Nothing a person made is deleted, so no separate tick is needed.
  expect(report.rows[0].individual).toBeFalsy()
  const replaceToken = await confirm(report, 'siteAdmin', replaceMode)
  // The other option's check token cannot approve this choice, and a changed choice is stale.
  expect(
    (
      await send(
        'import',
        report.uploadId,
        'siteAdmin',
        add,
        report.planUpdateCheckTokens!['add-version'],
        replaceToken,
        fx.password,
      )
    ).status,
  ).toBe(409)
  expect((await send('select', report.uploadId, 'siteAdmin', add, report.checkToken)).status).toBe(
    409,
  )

  // A person saving again makes the review stale; the fresh one counts both saved versions.
  await save('1.0.2')
  expect(
    (
      await send(
        'import',
        report.uploadId,
        'siteAdmin',
        replaceMode,
        report.checkToken,
        replaceToken,
        fx.password,
      )
    ).status,
  ).toBe(409)
  expect((await storedDeckVersion(original.id)).replacedAt ?? null).toBeNull()
  // The browser's first check names no option; Replace is then selected by default and signed
  // with that review's Replace token. Either option's token from one review reaches its import.
  const fresh = await body<UploadReport>(await send('check', files, 'siteAdmin', choices))
  expect(fresh.rows[0].planUpdate?.details.replace).toContain(
    "2 saved versions stay, marked 'Based on an older presentation'.",
  )
  const freshTokens = fresh.planUpdateCheckTokens!
  const addConfirmed = await confirm(
    { ...fresh, checkToken: freshTokens['add-version'] },
    'siteAdmin',
    add,
  )
  // Past the review check, the Add import stops only for the missing password.
  expect(
    (
      await send(
        'import',
        fresh.uploadId,
        'siteAdmin',
        add,
        freshTokens['add-version'],
        addConfirmed,
      )
    ).status,
  ).toBe(400)
  const confirmed = await confirm(
    { ...fresh, checkToken: freshTokens.replace },
    'siteAdmin',
    replaceMode,
  )
  const replace = (password?: string, client?: string) =>
    send(
      'import',
      fresh.uploadId,
      'siteAdmin',
      replaceMode,
      freshTokens.replace,
      confirmed,
      password,
      client,
    )

  expect((await replace()).status).toBe(400)
  expect((await replace('wrong password')).status).toBe(401)
  expect((await storedDeckVersion(original.id)).replacedAt ?? null).toBeNull()

  const client = '198.18.0.125'
  const clientKey = createHash('sha256').update(client).digest('hex')
  const email = fx.users.siteAdmin.email
  const targetKey = createHash('sha256').update(email.toLowerCase()).digest('hex')
  const bucket = `login:${clientKey}:${targetKey}`
  const windowMs = positiveIntEnv('RATE_LIMIT_LOGIN_WINDOW_MS', 3_600_000)
  const windowStart = Math.floor(Date.now() / windowMs) * windowMs
  const count = positiveIntEnv('RATE_LIMIT_LOGIN_MAX', 20) - 1
  try {
    // Leave one sign-in attempt for this account and client. A wrong upload password spends it.
    await drizzleOf(fx.payload).execute(sql`
      INSERT INTO rate_limit_counters (bucket_key, window_start, count)
      VALUES (${bucket}, ${windowStart}, ${count})
      ON CONFLICT (bucket_key) DO UPDATE SET window_start=EXCLUDED.window_start, count=EXCLUDED.count
    `)
    expect((await replace('wrong password', client)).status).toBe(401)
    expect((await replace(fx.password, client)).status).toBe(429)
    const signIn = await fetch(`${base}/api/users/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-forwarded-for': client },
      body: JSON.stringify({ email, password: fx.password }),
    })
    expect(signIn.status).toBe(429)
  } finally {
    await clearRateLimitBuckets(fx.payload, bucket)
    await clearRateLimitBuckets(fx.payload, `loginClient:${clientKey}`)
  }

  const heldBefore = new Set((await recentlyDeleted()).map(({ id }) => id))
  expect((await body<UploadReport>(await replace(fx.password))).imported).toEqual(['1'])
  const kept = await fx.payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
  expect(kept).toMatchObject({ uid: deck.uid, round: 2, lessonNumber: deck.lessonNumber })
  const root = await storedDeckVersion(relId(kept.officialVersion)!)
  expect(root).toMatchObject({ semver: '1.0.0', round: 2, replacedAt: null })
  expect(root.releaseFingerprint).toMatch(/^ares-deck-v1:sha256:[0-9a-f]{64}$/)
  expect(root.releaseFingerprint).not.toBe(original.releaseFingerprint)
  expect(relId(root.sourceVersion)).toBe(original.id)
  expect((await storedDeckVersion(original.id)).replacedAt).toEqual(expect.any(String))
  expect(await readVersion('teacher', root.id)).toBe(200)
  expect(await readVersion('teacher', original.id)).toBe(404)
  expect(await readVersion('subjectAdmin', original.id)).toBe(404)
  expect(await readVersion('siteAdmin', original.id)).toBe(200)
  expect(await readVersion('editor', saved.id)).toBe(200)
  // Nothing went to Recently deleted.
  expect((await recentlyDeleted()).filter(({ id }) => !heldBefore.has(id))).toEqual([])

  // The replaced presentation can't creep back.
  const old = await body<UploadReport>(
    await send(
      'check',
      [makeFile('L9.spec.json', specFixture), makeFile('L9.aids.json', aids)],
      'siteAdmin',
    ),
  )
  expect(old.rows[0]).toMatchObject({
    status: 'refused',
    detail: expect.stringMatching(
      /^This is the presentation that was replaced on .+\. Nothing was imported\.$/,
    ),
  })
  expect(old.planUpdateCheckTokens).toBeUndefined()

  // Add as a new version: the next whole version in the current round becomes Official.
  // This review was made with Replace selected; its Add token still completes the Add import.
  const next = changed('A second revision.')
  const nextReport = await body<UploadReport>(await send('check', next, 'siteAdmin', replaceMode))
  expect(nextReport.rows[0]).toMatchObject({
    status: 'replace',
    detail: expect.stringContaining('with a new version 1.0.0'),
  })
  const addCheck = nextReport.planUpdateCheckTokens!['add-version']
  const nextToken = await confirm({ ...nextReport, checkToken: addCheck }, 'siteAdmin', add)
  expect(
    (await send('import', nextReport.uploadId, 'siteAdmin', add, addCheck, nextToken)).status,
  ).toBe(400)
  const nextDone = await body<UploadReport>(
    await send('import', nextReport.uploadId, 'siteAdmin', add, addCheck, nextToken, fx.password),
  )
  expect(nextDone.imported).toEqual(['1'])
  expect(nextDone.rows[0].detail).toBe(
    'This becomes the new Official version (2.0.0). Earlier versions are kept.',
  )
  const after = await fx.payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
  expect(after).toMatchObject({ uid: deck.uid, round: 2 })
  const added = await storedDeckVersion(relId(after.officialVersion)!)
  expect(added).toMatchObject({ semver: '2.0.0', round: 2, replacedAt: null })
  expect(relId(added.sourceVersion)).toBe(root.id)
  expect(await readVersion('teacher', root.id)).toBe(404)
  expect(await readVersion('editor', root.id)).toBe(200)
  expect(await readVersion('teacher', added.id)).toBe(200)
  expect(
    (await fx.payload.count({ collection: 'deck-versions', where: { deck: { equals: deck.id } } }))
      .totalDocs,
  ).toBe(5)
}, 90_000)

// Issue 908: one answer covers every changed presentation and the files that go with it.
it("keeps changed presentations and their files under Don't update these, and refuses an import with no answer", async () => {
  const deck = await seedDeck()
  const versions = async () =>
    (await fx.payload.count({ collection: 'deck-versions', where: { deck: { equals: deck.id } } }))
      .totalDocs
  const before = await versions()
  const files = () => [
    makeFile('L9.spec.json', { ...specFixture, lesson_oneliner: 'A revised deck.' }),
    makeFile('L9.aids.json', { aids: [{ ...aids.aids[0], intro: 'Compare the revised cells.' }] }),
  ]
  const unanswered: UploadChoices = { destinations: {}, replace: [] }
  const keep: UploadChoices = { ...unanswered, replaceAll: false }
  const add: UploadChoices = { ...unanswered, replaceAll: true, planUpdate: 'add-version' }

  expect((await send('check', files(), undefined, keep)).status).toBe(401)
  expect((await send('check', files(), 'teacher', keep)).status).toBe(403)

  const report = await body<UploadReport>(await send('check', files(), 'siteAdmin', unanswered))
  const [spec, handout] = report.rows
  expect(spec).toMatchObject({ status: 'replace', planUpdate: expect.any(Object) })
  expect(spec.individual).toBeFalsy()
  expect(handout).toMatchObject({ kind: 'teacher-aids', status: 'new', requires: [spec.id] })
  const addCheck = report.planUpdateCheckTokens!['add-version']

  // With no answer the import is refused and writes nothing, even with the password.
  const noAnswer = await send(
    'import',
    report.uploadId,
    'siteAdmin',
    unanswered,
    report.checkToken,
    await confirm(report, 'siteAdmin', unanswered),
    fx.password,
  )
  expect(noAnswer.status).toBe(400)
  expect((await noAnswer.json()).errors[0].message).toBe(
    'Choose what to do with the changed files, then import.',
  )
  // Updating them without Replace or Add is refused too: the server never picks one.
  const noMode: UploadChoices = { ...unanswered, replaceAll: true }
  const noModeReply = await send(
    'import',
    report.uploadId,
    'siteAdmin',
    noMode,
    report.checkToken,
    await confirm(report, 'siteAdmin', noMode),
    fx.password,
  )
  expect(noModeReply.status).toBe(400)
  expect((await noModeReply.json()).errors[0].message).toBe(
    'Choose Replace or Add as a new version, then import.',
  )
  // The answer is bound to the confirmation: one signed for keeping can't import an update.
  const keepToken = await confirm(report, 'siteAdmin', keep)
  expect(
    (await send('import', report.uploadId, 'siteAdmin', add, addCheck, keepToken, fx.password))
      .status,
  ).toBe(409)
  expect(await versions()).toBe(before)

  // Don't update these: neither the presentation nor its handout is imported.
  const kept = await body<UploadReport>(
    await send('import', report.uploadId, 'siteAdmin', keep, report.checkToken, keepToken),
  )
  expect(kept.imported).toEqual([])
  expect(await versions()).toBe(before)
  const same = await fx.payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
  expect(relId(same.officialVersion)).toBe(relId(deck.officialVersion))
  const official = await storedDeckVersion(relId(same.officialVersion)!)
  expect(official.spec?.lesson_oneliner).toBe(specFixture.lesson_oneliner)

  // Add as a new version still brings both in, as before.
  const again = await body<UploadReport>(await send('check', files(), 'siteAdmin', unanswered))
  const againCheck = again.planUpdateCheckTokens!['add-version']
  const added = await body<UploadReport>(
    await send(
      'import',
      again.uploadId,
      'siteAdmin',
      add,
      againCheck,
      await confirm({ ...again, checkToken: againCheck }, 'siteAdmin', add),
      fx.password,
    ),
  )
  expect(added.imported?.sort()).toEqual(again.rows.map(({ id }) => id).sort())
  expect(await versions()).toBe(before + 1)
  const updated = await fx.payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
  expect((await storedDeckVersion(relId(updated.officialVersion)!)).spec?.lesson_oneliner).toBe(
    'A revised deck.',
  )
}, 90_000)

it('only resumes the owner’s ZIP and rejects offsets that skip or repeat bytes', async () => {
  const owner = 'siteAdmin'
  const file = await archive(
    new JSZip()
      .file('plan.json', JSON.stringify(plan('99.resumedZip')))
      .file('padding.bin', Buffer.alloc(ARES_PART_BYTES), { compression: 'STORE' }),
  )
  function request(action: string, fields: Record<string, string | Blob>) {
    const form = new FormData()
    form.set('action', action)
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    return form
  }
  const details = { name: file.name, size: String(file.size), lastModified: '123456' }
  const start = request('start-zip', {
    ...details,
    expandedSize: String(await zipExpandedBytes(file)),
  })
  const { id } = await body<{ id: string }>(await post(start, owner))
  const status = request('zip-status', { stagedZip: id })
  const lookup = request('zip-status', details)
  expect((await post(status)).status).toBe(401)
  expect((await post(status, 'teacher')).status).toBe(403)
  expect((await post(status, 'subjectAdmin')).status).toBe(404)
  expect((await post(lookup, 'subjectAdmin')).status).toBe(204)
  for (const different of [{ name: 'different.zip' }, { size: '1' }, { lastModified: '0' }]) {
    expect((await post(request('zip-status', { ...details, ...different }), owner)).status).toBe(
      204,
    )
  }
  const progress = { id, name: file.name, size: file.size }
  expect(await body(await post(status, owner))).toEqual({ ...progress, received: 0 })

  const first = request('zip-part', {
    stagedZip: id,
    offset: '0',
    part: file.slice(0, ARES_PART_BYTES),
  })
  expect((await post(first, owner)).status).toBe(204)
  const saved = await body<{ received: number }>(await post(lookup, owner))
  expect(saved).toEqual({ ...progress, received: ARES_PART_BYTES })
  const remaining = request('zip-part', {
    stagedZip: id,
    offset: String(saved.received),
    part: file.slice(saved.received),
  })
  expect((await post(remaining)).status).toBe(401)
  expect((await post(remaining, 'teacher')).status).toBe(403)
  expect((await post(remaining, 'subjectAdmin')).status).toBe(404)
  remaining.set('offset', String(saved.received + 1))
  expect((await post(remaining, owner)).status).toBe(409)
  expect((await post(first, owner)).status).toBe(409)
  remaining.set('offset', String(saved.received))
  expect((await post(remaining, owner)).status).toBe(204)
  expect(await body(await post(status, owner))).toEqual({ ...progress, received: file.size })

  const reviewed = await body<UploadReport>(await post(request('check', { stagedZip: id }), owner))
  expect(reviewed.rows[0]).toMatchObject({ file: 'mixed.zip/plan.json', status: 'new' })
  const receipt = await body<UploadReport>(
    await send('import', id, owner, noChoices, reviewed.checkToken, await confirm(reviewed, owner)),
  )
  expect(receipt.rows).toEqual(reviewed.rows)
  expect(receipt.imported).toEqual(['1'])
  expect((await post(status, owner)).status).toBe(404)
  expect((await post(remaining, owner)).status).toBe(404)
}, 60_000)

it('checks a release larger than 100 MB in bounded parts and rejects incomplete or oversized transfers', async () => {
  const zip = new JSZip()
    .file('plan.json', JSON.stringify(plan('1.1')))
    .file('release-padding.bin', Buffer.alloc(101 * 1024 * 1024), { compression: 'STORE' })
  for (let i = 0; i < 2_100; i++) zip.file(`quizzes/${i}.json`, '{}')
  const file = await archive(zip)
  expect(file.size).toBeGreaterThan(100 * 1024 * 1024)

  const start = new FormData()
  start.set('action', 'start-zip')
  start.set('name', file.name)
  start.set('size', String(MAX_ARES_ZIP_BYTES + 1))
  expect((await post(start)).status).toBe(401)
  expect((await post(start, 'teacher')).status).toBe(403)
  const oversized = await post(start, 'siteAdmin')
  expect(oversized.status).toBe(413)
  expect(await oversized.text()).toContain('4 GB')

  // The browser sends what the files expand to, read from the ZIP's directory.
  start.set('size', String(file.size))
  start.set('expandedSize', String(MAX_ARES_EXPANDED_BYTES + 1))
  expect((await post(start)).status).toBe(401)
  expect((await post(start, 'teacher')).status).toBe(403)
  const expandsTooFar = await post(start, 'siteAdmin')
  expect(expandsTooFar.status).toBe(413)
  expect(await expandsTooFar.text()).toContain('8 GB')
  start.set('expandedSize', 'a lot')
  expect((await post(start, 'siteAdmin')).status).toBe(400)

  start.set('expandedSize', String(file.size))
  const { id } = await body<{ id: string }>(await post(start, 'siteAdmin'))
  const check = new FormData()
  check.set('action', 'check')
  check.set('stagedZip', id)
  expect((await post(check, 'subjectAdmin')).status).toBe(404)
  expect((await post(check, 'siteAdmin')).status).toBe(409)
  const part = new FormData()
  part.set('action', 'zip-part')
  part.set('stagedZip', id)
  part.set('offset', String(ARES_PART_BYTES))
  part.set('part', file.slice(0, ARES_PART_BYTES))
  expect((await post(part, 'siteAdmin')).status).toBe(409)
  for (let offset = 0; offset < file.size; offset += ARES_PART_BYTES) {
    part.set('offset', String(offset))
    part.set('part', file.slice(offset, offset + ARES_PART_BYTES))
    expect((await post(part, 'siteAdmin')).status).toBe(204)
  }
  const before = await fx.payload.count({ collection: 'lesson-plans' })
  const report = await body<UploadReport>(await post(check, 'siteAdmin'))
  expect(report.rows).toHaveLength(2_102)
  expect(report.rows[0]).toMatchObject({ file: 'mixed.zip/plan.json', status: 'new' })
  expect(await fx.payload.count({ collection: 'lesson-plans' })).toEqual(before)
  expect((await post(check, 'siteAdmin')).status).toBe(404)
  expect(report.uploadId).toBe(id)
  const receipt = await body<UploadReport>(
    await send(
      'import',
      id,
      'siteAdmin',
      noChoices,
      report.checkToken,
      await confirm(report, 'siteAdmin'),
    ),
  )
  expect(receipt.rows).toEqual(report.rows)
  expect(receipt.imported).toEqual(['1'])
}, 120_000)

function status(role?: RoleKey, uploadId?: string) {
  const query = uploadId ? `?uploadId=${uploadId}` : ''
  return fetch(`${base}/api/ares-upload${query}`, {
    headers: role ? { Authorization: `JWT ${tokens[role]}` } : {},
  })
}

type JobStatus = { uploadId: string; action: string; state: string; report?: UploadReport }

async function finishedJob(uploadId: string, role: RoleKey = 'siteAdmin') {
  for (let attempt = 0; attempt < 240; attempt++) {
    const current = await body<JobStatus>(await status(role, uploadId))
    if (current.state === 'done' || current.state === 'failed') return current
    await new Promise((resolve) => setTimeout(resolve, 500))
  }
  throw new Error('The background upload did not finish.')
}

it('checks and imports a ZIP sent in parts in the background, for its owner only', async () => {
  const owner = 'siteAdmin'
  const content = plan('99.backgroundZip')
  const file = await archive(
    new JSZip().file('plan.json', JSON.stringify(content)).file('notes.bin', 'not an ARES file'),
  )
  const form = (fields: Record<string, string | Blob>) => {
    const data = new FormData()
    for (const [key, value] of Object.entries(fields)) data.set(key, value)
    return data
  }
  expect((await status()).status).toBe(401)
  expect((await status('teacher')).status).toBe(403)
  expect((await status(owner)).status).toBe(204)

  const { id } = await body<{ id: string }>(
    await post(form({ action: 'start-zip', name: file.name, size: String(file.size) }), owner),
  )
  const check = form({ action: 'check', background: '1', stagedZip: id })
  check.set('choices', JSON.stringify(noChoices))
  // Before the last part arrives, the ZIP cannot be checked.
  expect((await post(check, owner)).status).toBe(409)
  const part = form({ action: 'zip-part', stagedZip: id, offset: '0', part: file })
  expect((await post(part, owner)).status).toBe(204)

  expect((await post(check)).status).toBe(401)
  expect((await post(check, 'teacher')).status).toBe(403)
  expect((await post(check, 'subjectAdmin')).status).toBe(404)
  expect(await body(await post(check, owner), 202)).toEqual({ uploadId: id })
  // Another user's upload is not found, by ID or as the latest.
  expect((await status('subjectAdmin', id)).status).toBe(404)
  expect((await status('subjectAdmin')).status).toBe(204)
  expect((await status('teacher', id)).status).toBe(403)

  const checked = await finishedJob(id)
  expect(checked).toMatchObject({ uploadId: id, action: 'check', state: 'done' })
  const report = checked.report!
  expect(report.background).toBe(true)
  expect(report.uploadId).toBe(id)
  expect(report.rows.map(({ file, status }) => [file, status])).toEqual([
    ['mixed.zip/notes.bin', 'unrecognised'],
    ['mixed.zip/plan.json', 'new'],
  ])
  expect((await body<JobStatus>(await status(owner))).uploadId).toBe(id)

  // New choices are checked on the server again, without sending the ZIP again.
  const recheck = form({ action: 'check', background: '1', uploadId: id })
  recheck.set('choices', JSON.stringify(noChoices))
  expect((await post(recheck, 'subjectAdmin')).status).toBe(404)
  expect(await body(await post(recheck, owner), 202)).toEqual({ uploadId: id })
  const again = (await finishedJob(id)).report!
  expect(again.rows).toEqual(report.rows)

  const confirmToken = await confirm(again, owner)
  const importing = () =>
    send('import', id, owner, noChoices, again.checkToken, confirmToken, undefined)
  expect(
    (await send('import', id, undefined, noChoices, again.checkToken, confirmToken)).status,
  ).toBe(401)
  expect(
    (await send('import', id, 'teacher', noChoices, again.checkToken, confirmToken)).status,
  ).toBe(403)
  expect(
    (await send('import', id, 'subjectAdmin', noChoices, again.checkToken, confirmToken)).status,
  ).toBe(404)
  const submissions = await Promise.all([importing(), importing()])
  expect(submissions.map(({ status }) => status).sort()).toEqual([202, 409])
  expect(
    await body(
      submissions.find(({ status }) => status === 202)!,
      202,
    ),
  ).toEqual({ uploadId: id })
  const imported = await finishedJob(id)
  expect(imported).toMatchObject({ action: 'import', state: 'done' })
  const planRow = again.rows.find(({ file }) => file === 'mixed.zip/plan.json')!
  expect(imported.report!.imported).toEqual([planRow.id])
  expect(imported.report!.error).toBeUndefined()
  const { docs } = await fx.payload.find({
    collection: 'lesson-plans',
    where: { title: { equals: content.META.titleDoc } },
    depth: 0,
  })
  expect(docs).toHaveLength(1)
  // The receipt stays for its owner. The files are spent.
  expect((await body<JobStatus>(await status(owner))).report?.imported).toEqual([planRow.id])
  expect((await importing()).status).toBe(409)
}, 120_000)

it.each(['/api/lesson-plans/upload', '/api/decks/upload'])(
  'returns 404 for the retired upload at %s',
  async (path) => {
    const form = new FormData()
    form.append('files', makeFile('plan.json', plan('99.retiredRoute')))
    form.set('lessonPlan', String(fx.plan.id))
    form.set('file', makeFile('L9.spec.json', specFixture))
    const response = await fetch(base + path, {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.siteAdmin}` },
      body: form,
    })
    expect(response.status, await response.text()).toBe(404)
  },
)

it('meters confirmed imports per administrator and leaves checks available', async () => {
  const site = 'siteAdmin'
  const files = [makeFile('plan.json', plan('99.importBudget'))]
  const report = await body<UploadReport>(await send('check', files, site))
  const approval = await confirm(report, site)
  const commit = (role?: RoleKey, token = approval) =>
    send('import', report.uploadId, role, noChoices, report.checkToken, token)
  const key = String(fx.users.siteAdmin.id)
  const before = await fx.payload.count({ collection: 'lesson-bundle-versions' })
  try {
    const max = positiveIntEnv('RATE_LIMIT_UPLOAD_MAX', 50)
    for (let attempt = 0; attempt < max; attempt++)
      await consumeRateLimit({ payload: fx.payload } as never, 'upload', key)
    expect((await commit()).status).toBe(401)
    expect((await commit('teacher')).status).toBe(403)
    expect((await commit(site, 'forged')).status).toBe(409)
    const throttled = await commit(site)
    expect(throttled.status).toBe(429)
    expect(throttled.headers.get('retry-after')).toBeTruthy()
    expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
    expect((await send('check', files, site)).status).toBe(200)
  } finally {
    await clearRateLimitBuckets(fx.payload, `upload:${key}`)
  }
})

it('reports malformed and unsupported files and imports valid files from the same ZIP', async () => {
  expect((await send('check', [], 'siteAdmin')).status).toBe(400)
  const first = plan('99.partialFirst')
  const last = plan('99.partialLast')
  const zip = new JSZip()
    .file('first.json', JSON.stringify(first))
    .file('nested/last.JSON', JSON.stringify(last))
    .file('bad.json', '{malformed')
    .file('invalid.json', JSON.stringify({ ...first, LESSONS: [] }))
    .file('notes.txt', 'Notes')
    .file('unsupported.js', 'const notes = 1')
  const rejected = ['bad.json', 'invalid.json', 'notes.txt', 'unsupported.js']
  const malformedSet = new JSZip()
    .file('LESSONS.json', '{')
    .file('valid.json', JSON.stringify(plan('99.refusedSet')))
  const checked = await importChecked([
    await archive(malformedSet, 'malformed.zip'),
    new File(['corrupt archive'], 'corrupt.zip'),
    await archive(zip),
  ])
  for (const file of ['malformed.zip/LESSONS.json', 'malformed.zip/valid.json', 'corrupt.zip']) {
    const row = checked.rows.find((row) => row.file === file)
    expect(row).toMatchObject({ status: 'refused' })
    expect(checked.imported).not.toContain(row?.id)
  }
  for (const name of rejected) {
    const row = checked.rows.find(({ file }) => file.endsWith(`/${name}`))
    expect(row).toBeDefined()
    expect(['refused', 'unrecognised']).toContain(row?.status)
    expect(checked.imported).not.toContain(row?.id)
  }
  expect(checked.imported).toEqual(
    checked.rows.filter(({ status }) => status === 'new').map(({ id }) => id),
  )
  expect(checked.imported).toHaveLength(2)
  const copies = await fx.payload.find({
    collection: 'lesson-bundle-versions',
    where: { 'meta.substrand_id': { in: ['99.partialFirst', '99.partialLast'] } },
    depth: 0,
  })
  expect(copies.docs).toHaveLength(2)
  for (const version of copies.docs) {
    expect(version.semver).toBe('1.0.0')
    expect(version.lessons?.[0].resourceLinks?.map(({ phase }) => phase)).toEqual([
      ...RESOURCE_PHASE_KEYS,
    ])
    const stored = await fx.payload.findByID({
      collection: 'lesson-plans',
      id: relId(version.lessonPlan)!,
      depth: 0,
    })
    expect(relId(stored.officialVersion)).toBe(version.id)
  }

  zip.file('bad.json', JSON.stringify(plan('99.partialFixed1')))
  zip.file('invalid.json', JSON.stringify(plan('99.partialFixed2')))
  const corrected = await importChecked([await archive(zip)])
  expect(corrected.imported).toHaveLength(2)
  expect(corrected.rows.filter(({ status }) => status === 'unchanged')).toHaveLength(2)
  const before = await fx.payload.count({ collection: 'lesson-bundle-versions' })
  const unchanged = await importChecked([await archive(zip)])
  expect(unchanged.imported).toEqual([])
  expect(unchanged.rows.filter(({ status }) => status === 'unchanged')).toHaveLength(4)
  const invalid = await importChecked([await archive(new JSZip().file('bad.json', '{'))])
  expect(invalid.rows).toMatchObject([{ file: 'mixed.zip/bad.json', status: 'unrecognised' }])
  expect(invalid.imported).toEqual([])
  expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
})

it('checks taxonomy and Official changes together and creates only the approved subjects and grades', async () => {
  const site = 'siteAdmin'
  const existing = plan('99.taxonomyExisting')
  await importChecked([makeFile('existing.json', existing)])
  const changed = { ...existing, META: { ...existing.META, titleDoc: `${MARK}Taxonomy revised` } }
  const subject = `${MARK}Upload Geography`
  const newPlan = (id: string, name: string, grade: number) => {
    const data = plan(id, grade)
    return { ...data, META: { ...data.META, subject: name } }
  }
  const files = [
    await archive(
      new JSZip()
        .file('existing.json', JSON.stringify(changed))
        .file('geo9a.json', JSON.stringify(newPlan('99.taxGeo9a', subject, 9)))
        .file('geo9b.json', JSON.stringify(newPlan('99.taxGeo9b', subject, 9)))
        .file('geo10.json', JSON.stringify(newPlan('99.taxGeo10', subject, 10)))
        .file('bio8.json', JSON.stringify(newPlan('99.taxBio8', fx.subject.name, 8))),
    ),
  ]
  const counts = async () =>
    Promise.all(
      (['subjects', 'subject-grades', 'lesson-bundle-versions'] as const).map((collection) =>
        fx.payload.count({ collection }),
      ),
    )
  const before = await counts()
  const choices: UploadChoices = {
    ...noChoices,
    taxonomy: [
      { subject, grade: 9 },
      { subject: fx.subject.name, grade: 8 },
    ],
    replaceAll: true,
    planUpdate: 'add-version',
  }
  expect((await send('check', files, undefined, choices)).status).toBe(401)
  for (const role of ['teacher', 'editor', 'subjectAdmin'] as const)
    expect((await send('check', files, role, choices)).status).toBe(403)
  for (const taxonomy of [
    null,
    { subject, grade: 9 },
    [{ subject: '', grade: 9 }],
    [{ subject, grade: 9.5 }],
  ]) {
    const form = new FormData()
    form.append('files', files[0]!)
    form.set('choices', JSON.stringify({ ...noChoices, taxonomy }))
    expect((await post(form, site)).status).toBe(400)
  }
  const stray = await send('check', files, site, {
    ...choices,
    taxonomy: [{ subject: `${MARK}History`, grade: 9 }],
  })
  expect(stray.status).toBe(400)
  expect(await stray.text()).toContain('not needed by these files')

  const review = await body<UploadReport>(await send('check', files, site))
  expect(review.taxonomyDecided).toBe(false)
  expect(review.missing).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        subject,
        grade: 9,
        newSubject: true,
        files: ['mixed.zip/geo9a.json', 'mixed.zip/geo9b.json'],
      }),
      expect.objectContaining({
        subject,
        grade: 10,
        newSubject: true,
        files: ['mixed.zip/geo10.json'],
      }),
      expect.objectContaining({
        subject: fx.subject.name,
        grade: 8,
        newSubject: false,
        files: ['mixed.zip/bio8.json'],
      }),
    ]),
  )
  expect(review.missing).toHaveLength(3)
  expect(review.rows).toContainEqual(
    expect.objectContaining({ file: 'mixed.zip/existing.json', status: 'replace' }),
  )
  expect(
    (
      await send(
        'import',
        review.uploadId,
        site,
        noChoices,
        review.checkToken,
        await confirm(review, site),
      )
    ).status,
  ).toBe(409)
  const caseOnly = await body<UploadReport>(
    await send(
      'check',
      [makeFile('case.json', newPlan('99.taxCase', fx.subject.name.toUpperCase(), 12))],
      site,
    ),
  )
  expect(caseOnly.missing).toEqual([])
  expect(caseOnly.rows).toMatchObject([
    { status: 'refused', detail: expect.stringContaining('only in capitals or spacing') },
  ])
  expect(await counts()).toEqual(before)

  const approved = await body<UploadReport>(await send('check', files, site, choices))
  const imported = await body<UploadReport>(
    await send(
      'import',
      approved.uploadId,
      site,
      choices,
      approved.checkToken,
      await confirm(approved, site, choices),
      fx.password,
    ),
  )
  expect(imported.created).toEqual(
    expect.arrayContaining([
      { subject, grade: 9, newSubject: true },
      { subject: fx.subject.name, grade: 8, newSubject: false },
    ]),
  )
  expect(imported.created).toHaveLength(2)
  expect(imported.rows.find(({ file }) => file.endsWith('/geo10.json'))).toMatchObject({
    status: 'refused',
    detail: expect.stringContaining('Not created'),
  })
  expect(imported.imported).toHaveLength(4)
  const after = await counts()
  expect(after.map(({ totalDocs }, index) => totalDocs - before[index]!.totalDocs)).toEqual([
    1, 2, 4,
  ])
}, 60_000)

it('keeps invalid presentation files and unpaired aids out of the import', async () => {
  const badPhase = {
    ...specFixture,
    slides: [{ ...specFixture.slides[0], phase: 'made-up' }],
  }
  const badAids = {
    aids: [{ ...aids.aids[0], sections: [{ table: [[]] }] }],
  }
  const malformed = [
    ['L1.spec.json', 'lesson-deck', rawPilotSpec],
    ['L2.spec.json', 'lesson-deck', badPhase],
    ['L3.aids.json', 'teacher-aids', badAids],
  ] as const
  const zip = new JSZip()
  const declared = Object.fromEntries(
    malformed.map(([file, kind, data]) => {
      const contents = JSON.stringify(data)
      zip.file(file, contents)
      return [file, { kind, sha256: sha256(contents) }]
    }),
  )
  zip.file(
    'LESSONS.json',
    JSON.stringify({
      format: 1,
      release: { id: 'invalid-deck-files', date: '2026-12-17' },
      schemaVersion: '1.0.0',
      minProgram: '1.08',
      files: declared,
    }),
  )
  const before = await fx.payload.count({ collection: 'decks' })
  const invalid = await importChecked([await archive(zip)])
  for (const [file, detail] of [
    ['L1.spec.json', 'glance.big_ideas: required field missing'],
    ['L2.spec.json', 'phase'],
    ['L3.aids.json', 'sections[0].table[0]: has 0 item(s), needs at least 1'],
  ]) {
    expect(invalid.rows.find((row) => row.file.endsWith(`/${file}`))).toMatchObject({
      status: 'unrecognised',
      detail: expect.stringContaining(detail),
    })
  }
  expect(invalid.imported).toEqual([])

  const misplaced = new JSZip()
    .file('specs/L9.spec.json', JSON.stringify(specFixture))
    .file('other/L9.aids.json', JSON.stringify(aids))
  const unpaired = await body<UploadReport>(
    await send('check', [await archive(misplaced)], 'siteAdmin', {
      ...noChoices,
      destinations: { '1': { plan: fx.plan.id, lesson: 99 } },
    }),
  )
  expect(unpaired.rows.find(({ file }) => file.endsWith('/L9.spec.json'))).toMatchObject({
    status: 'check',
    detail: expect.stringContaining("isn't here any more"),
  })
  expect(unpaired.rows.find(({ file }) => file.endsWith('/L9.aids.json'))).toMatchObject({
    status: 'check',
    detail: expect.stringContaining('Its presentation is in another folder'),
  })
  const alone = await importChecked([makeFile('L1.aids.json', aids)])
  expect(alone.imported).toEqual([])
  expect(alone.rows[0]).toMatchObject({
    status: 'check',
    detail: expect.stringContaining("Its presentation isn't in this upload"),
  })

  const picturesOnly = await importChecked([
    await archive(
      new JSZip()
        .file('manifest.json', '{}')
        .file(`art/${specFixture.hero.art_id}.png`, 'invalid picture'),
    ),
  ])
  expect(picturesOnly.imported).toEqual([])
  expect(await fx.payload.count({ collection: 'decks' })).toEqual(before)
})
