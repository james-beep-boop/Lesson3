import { beforeAll, afterAll, describe, it, expect } from 'vitest'
import type { UploadChoices, UploadReport } from '../../src/ingest/aresUpload/types'
import {
  aresUploadForm,
  aresUploadRequest,
  importAresFixture,
  importCheckedUpload,
  noUploadChoices,
  uploadJson,
  uploadResponse,
} from '../helpers/aresUpload'
/** Upload permission gates and token binding over HTTP, on a migrated disposable database. */
import JSZip from 'jszip'
import {
  setupRoleFixture,
  MARK,
  minimalResourceLinks,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { relId } from '../../src/lib/relId'
import { sha256 } from '../../src/ingest/lessonManifest'
import { contractDrift } from '../../src/ingest/contract'

let fx: RoleFixture
const tokens: Partial<Record<RoleKey, string>> = {}
const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const raw = (
  id: string,
  text: string,
  subject = fx.subject.name,
  grade = fx.subjectGrade.grade,
) => ({
  schemaVersion: '1.0.0',
  META: {
    subject,
    grade,
    substrand_id: id,
    substrand_name: `${MARK}${id}`,
    titleDoc: `${MARK}${text}`,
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
async function archive(id: string, text: string, release: string) {
  const content = JSON.stringify(raw(id, text))
  const zip = new JSZip().file('a.json', content).file(
    'LESSONS.json',
    JSON.stringify({
      format: 1,
      release: { id: release, date: '2026-11-14' },
      schemaVersion: '1.0.0',
      minProgram: '1.08',
      files: { 'a.json': { sha256: sha256(content), kind: 'lesson-plan' } },
    }),
  )
  return new File([await zip.generateAsync({ type: 'arraybuffer' })], 'lessons.zip')
}
const send = () => aresUploadRequest(base, { Authorization: `JWT ${tokens.siteAdmin}` })
const addVersion: UploadChoices = {
  ...noUploadChoices,
  replaceAll: true,
  planUpdate: 'add-version',
}
const check = async (files: File[], choices = noUploadChoices) =>
  uploadResponse<UploadReport>(await send()(aresUploadForm('check', files, choices)))

async function uploadedPlan(substrandId: string) {
  const {
    docs: [version],
  } = await fx.payload.find({
    collection: 'lesson-bundle-versions',
    where: {
      'meta.substrand_id': { equals: substrandId },
      subjectGrade: { equals: fx.subjectGrade.id },
    },
    depth: 0,
    limit: 1,
  })
  if (!version) throw new Error(`No uploaded plan for ${substrandId}.`)
  return fx.payload.findByID({
    collection: 'lesson-plans',
    id: relId(version.lessonPlan)!,
    depth: 0,
  })
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const role of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as RoleKey[]) {
    const response = await fetch(`${base}/api/users/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: fx.users[role].email, password: fx.password }),
    })
    expect(response.status).toBe(200)
    tokens[role] = (await response.json()).token
  }
}, 60_000)
afterAll(async () => {
  await fx?.teardown()
})
describe('ARES release upload', () => {
  it('round trips R2 and keeps permanent lesson IDs when lessons and sub-strands are renumbered', async () => {
    const source = raw('99.r2', 'R2 lessons')
    const unitId = 'ARES-U-00000606'
    const firstId = 'ARES-L-00000601'
    const secondId = 'ARES-L-00000602'
    const identified = {
      ...source,
      schemaVersion: '1.2.0',
      META: { ...source.META, unitId },
      LESSONS: [
        { ...source.LESSONS[0], lessonId: firstId },
        { ...source.LESSONS[0], number: 2, title: 'Second lesson', lessonId: secondId },
      ],
    }
    const file = (data: unknown) => [uploadJson('r2.json', data)]
    const download = (version: number, role?: RoleKey) =>
      fetch(`${base}/api/lesson-bundle-versions/${version}/ares-export`, {
        headers: role ? { Authorization: `JWT ${tokens[role]}` } : {},
      })
    const readPlan = (id: number) =>
      fx.payload.findByID({ collection: 'lesson-plans', id, depth: 0 })
    const first = await importAresFixture(send(), file(identified))
    expect(first.imported).toHaveLength(1)
    const { id } = await uploadedPlan('99.r2')
    const original = relId((await readPlan(id)).officialVersion)!
    expect((await download(original)).status).toBe(401)
    expect((await download(999_999_999, 'teacher')).status).toBe(404)
    const response = await download(original, 'teacher')
    expect(response.status).toBe(200)
    const exported = await response.json()
    expect(contractDrift(exported)).toEqual([])
    expect(exported).toMatchObject(identified)
    const repeated = await importAresFixture(send(), file(exported))
    expect(repeated.rows).toMatchObject([{ status: 'unchanged' }])
    expect(repeated.imported).toEqual([])

    const reordered = {
      ...identified,
      META: { ...identified.META, substrand_id: '99.r2-moved' },
      LESSONS: [...identified.LESSONS]
        .reverse()
        .map((row, index) => ({ ...row, number: index + 1 })),
    }
    const review = await check(file(reordered), addVersion)
    expect(review.rows).toMatchObject([{ status: 'replace' }])
    const changed = await uploadResponse<UploadReport>(
      await importCheckedUpload(send(), review, addVersion, fx.password),
    )
    expect(changed.imported).toHaveLength(1)
    const official = relId((await readPlan(id)).officialVersion)!
    expect(await (await download(official, 'teacher')).json()).toMatchObject(reordered)
    const stored = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: official,
      depth: 0,
    })
    expect(stored.semver).toBe('2.0.0')
    expect(relId(stored.sourceVersion)).toBe(original)

    // Admins can edit these lessons, but a save uses the source's IDs and row membership.
    const body = new FormData()
    body.set(
      'data',
      JSON.stringify({
        ...stored,
        meta: { ...stored.meta, unitId: 'ARES-U-00000607' },
        lessons: stored.lessons!.map((row) => ({
          ...row,
          overview: 'Edited',
          lessonId: 'ARES-L-00000607',
        })),
      }),
    )
    const saved = await fetch(`${base}/api/lesson-bundle-versions/${official}/save-as-new`, {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.siteAdmin}` },
      body,
    })
    expect(saved.status).toBe(200)
    const savedJson = await (await download((await saved.json()).id, 'editor')).json()
    expect(savedJson.META.unitId).toBe(unitId)
    expect(savedJson.LESSONS.map((row: { lessonId: string }) => row.lessonId)).toEqual([
      secondId,
      firstId,
    ])
    expect(contractDrift(savedJson)).toEqual([])

    const withoutOneLesson = { ...reordered, LESSONS: reordered.LESSONS.slice(0, 1) }
    const retirement = await check(file(withoutOneLesson))
    expect(retirement.rows).toMatchObject([
      { status: 'replace', retirement: true, individual: true },
    ])
    expect(retirement.rows[0]?.warnings?.join(' ')).toContain(firstId)
    const otherUnit = {
      ...identified,
      META: { ...identified.META, unitId: 'ARES-U-00000608', substrand_id: '99.reused' },
    }
    const swappedIds = {
      ...reordered,
      LESSONS: reordered.LESSONS.map((row, index) => ({
        ...row,
        lessonId: reordered.LESSONS[1 - index].lessonId,
      })),
    }
    for (const [file, reason] of [
      [otherUnit, `already belongs to unit ${unitId}`],
      [swappedIds, 'lesson IDs do not match'],
      [source, 'Upload the 1.2.0 file'],
    ] as const) {
      const refused = await check([uploadJson('r2.json', file)])
      expect(refused.rows).toMatchObject([
        { status: 'refused', detail: expect.stringContaining(reason) },
      ])
    }
    expect(relId((await readPlan(id)).officialVersion)).toBe(official)
    expect(
      (
        await fx.payload.count({
          collection: 'lesson-bundle-versions',
          where: { lessonPlan: { equals: id } },
        })
      ).totalDocs,
    ).toBe(3)
  })
  it('previews, rejects missing/forged/stale tokens, confirms and messages once', async () => {
    const first = await importAresFixture(send(), [await archive('99.releaseWire', 'A', 'Nov')])
    expect(first.imported).toHaveLength(1)
    const { id } = await uploadedPlan('99.releaseWire')
    const files = [await archive('99.releaseWire', 'B', 'Dec')]
    const before = await fx.payload.count({ collection: 'lesson-bundle-versions' })
    const preview = await check(files, addVersion)
    expect(preview.rows).toContainEqual(
      expect.objectContaining({ kind: 'lesson-plan', status: 'replace' }),
    )
    expect((await send()(aresUploadForm('import', preview, addVersion))).status).toBe(409)
    expect((await send()(aresUploadForm('import', preview, addVersion, 'forged'))).status).toBe(409)
    expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
    // Change the current Official under the reviewer's feet.
    await fx.payload.update({ collection: 'lesson-plans', id, data: { officialVersion: null } })
    expect((await importCheckedUpload(send(), preview, addVersion, fx.password)).status).toBe(409)
    expect(await fx.payload.count({ collection: 'lesson-bundle-versions' })).toEqual(before)
    const beforeMessages = await fx.payload.count({ collection: 'messages' })
    const confirmed = await importAresFixture(send(), files)
    expect(confirmed.imported).toHaveLength(1)
    expect(confirmed.rows).toContainEqual(
      expect.objectContaining({ kind: 'lesson-plan', status: 'new' }),
    )
    expect((await fx.payload.count({ collection: 'messages' })).totalDocs).toBe(
      beforeMessages.totalDocs + 1,
    )
    const message = (
      await fx.payload.find({ collection: 'messages', sort: '-id', limit: 1, depth: 0 })
    ).docs[0]
    expect(relId(message.sender)).toBe(fx.users.siteAdmin.id)
    expect(relId(message.recipient)).toBe(fx.users.subjectAdmin.id)
    expect(message.body).toContain(`/lessons/${id}`)
    // A later ARES Official can be replaced using the exact preview token.
    const versions = (
      await fx.payload.find({
        collection: 'lesson-bundle-versions',
        where: { lessonPlan: { equals: id } },
        sort: '-id',
        depth: 0,
      })
    ).docs
    await fx.payload.update({
      collection: 'lesson-plans',
      id,
      data: { officialVersion: versions[0].id },
    })
    const thirdFiles = [await archive('99.releaseWire', 'C', 'Jan')]
    const moved = await importAresFixture(send(), thirdFiles, addVersion, fx.password)
    expect(moved.imported).toHaveLength(1)
    expect(moved.rows).toContainEqual(
      expect.objectContaining({ kind: 'lesson-plan', status: 'replace' }),
    )
    const plan = await fx.payload.findByID({ collection: 'lesson-plans', id, depth: 0 })
    expect(relId(plan.officialChangedFrom)).toBe(versions[0].id)
    expect(plan.officialChangedBy).toBe(fx.users.siteAdmin.id)
    expect(plan.officialChangeSource).toBe('upload')
    const current = relId(plan.officialVersion)
    const manual = await fetch(
      `${base}/api/lesson-bundle-versions/${versions[0].id}/make-official`,
      {
        method: 'POST',
        headers: { Authorization: `JWT ${tokens.subjectAdmin}` },
      },
    )
    expect(manual.status).toBe(200)
    const changed = await fx.payload.findByID({ collection: 'lesson-plans', id, depth: 0 })
    expect(relId(changed.officialChangedBy)).toBe(fx.users.subjectAdmin.id)
    expect(changed.officialChangeSource).toBe('manual')
    expect(relId(changed.officialChangedFrom)).toBe(current)
  })
  it('retains the 5,000-character limit for authenticated messages', async () => {
    const response = await fetch(`${base}/api/messages`, {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.teacher}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ recipient: fx.users.siteAdmin.id, body: 'x'.repeat(5001) }),
    })
    expect(response.status).toBe(400)
  })
})
