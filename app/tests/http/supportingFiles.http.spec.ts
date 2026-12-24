import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { CleanupDocument, DuplicateDocuments } from '../../src/lib/documentCleanup'
import type { DeletedItem } from '../../src/lib/deletedItems'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'
import { importDocuments } from '../helpers/importDocuments'

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const collection = '/api/supporting-files'
const roles: RoleKey[] = ['siteAdmin', 'subjectAdmin', 'editor', 'teacher']
const tokens: Partial<Record<RoleKey, string>> = {}
const pdf = new Uint8Array(
  await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)),
)
const missingId = 2_147_483_647
const prefix = `${MARK}Cleanup`
const outsidePrefix = `${MARK}Outside`
let fx: RoleFixture
let otherPlanId: number

function wire(path: string, role?: RoleKey, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (role) headers.set('Authorization', `JWT ${tokens[role]}`)
  return fetch(base + path, { ...init, headers })
}

function attemptCreate(role?: RoleKey, padding = 0) {
  const body = new FormData()
  body.append(
    '_payload',
    JSON.stringify({
      lessonPlan: fx.plan.id,
      kind: 'quick-check',
      title: `${MARK}Quick check worksheet`,
    }),
  )
  body.append(
    'file',
    new File([pdf, new Uint8Array(padding)], 'worksheet.pdf', { type: 'application/pdf' }),
  )
  return wire(collection, role, { method: 'POST', body })
}

const remove = (id: number, role?: RoleKey) =>
  wire(`${collection}/${id}`, role, { method: 'DELETE' })

function importPdf(title: string, role: RoleKey, bytes: BlobPart = pdf) {
  return importDocuments(
    fx.payload,
    tokens[role]!,
    [new File([bytes], title, { type: 'application/pdf' })],
    title,
  )
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const content = minimalBundleContent()
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      meta: { ...content.meta, filePrefix: prefix },
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '1.0.1',
      title: `${MARK}Plan with summary`,
      lessons: [
        {
          ...content.lessons[0],
          number: 1,
          framework: content.lessons[0].framework.map((phase) => ({
            ...phase,
            phase: 'Predict Phase' as const,
          })),
        },
      ],
      summaryTable: { lessons: [{ number: 1, title: 'Lesson One', observed: 'What we saw' }] },
    },
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: version.id },
  })
  const otherGrade = await fx.payload.create({
    collection: 'subject-grades',
    data: { subject: fx.subject.id, grade: 11 },
  })
  const otherPlan = await fx.payload.create({
    collection: 'lesson-plans',
    data: { subjectGrade: otherGrade.id, title: `${MARK}Outside assigned grade` },
  })
  otherPlanId = otherPlan.id
  const outside = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      meta: { ...content.meta, filePrefix: outsidePrefix, substrand_name: `${MARK}Outside` },
      lessonPlan: otherPlanId,
      subjectGrade: otherGrade.id,
      semver: '1.0.0',
      title: `${MARK}Outside`,
    } as never,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: otherPlanId,
    data: { officialVersion: outside.id },
  })
  for (const role of roles) {
    const response = await wire('/api/users/login', undefined, {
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

describe('supporting files', () => {
  it('requires authentication and refuses creation through the collection for every role', async () => {
    expect((await attemptCreate()).status).toBe(401)
    for (const role of roles) {
      expect((await attemptCreate(role)).status).toBe(403)
    }
    expect((await remove(missingId, 'siteAdmin')).status).toBe(404)
  })

  // Nobody may create through the collection, so Payload's own 403 shows it read the whole upload.
  it('leaves a direct upload of a few MB to Payload’s upload limits (issue 1182)', async () => {
    expect((await attemptCreate('siteAdmin', 5_000_000)).status).toBe(403)
  })

  it('lists bundle and lesson files after generated documents and lets every signed-in role download', async () => {
    const key = await importPdf(`${prefix}_L1_AnswerKey.pdf`, 'siteAdmin')
    const quiz = await importPdf(`${prefix}_QuickCheck.pdf`, 'siteAdmin')
    const download = `${collection}/file/${quiz.filename}`
    expect((await wire(download)).status).toBe(401)
    expect((await wire(`${collection}/file/missing.pdf`, 'teacher')).status).toBe(404)
    for (const role of roles) {
      const response = await wire(download, role)
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/pdf')
      expect(response.headers.get('content-disposition')).toContain('attachment')
      expect(new Uint8Array(await response.arrayBuffer())).toEqual(pdf)
    }

    const catalogue = async (role: RoleKey) => {
      const page = await wire('/', undefined, {
        headers: { Cookie: `payload-token=${tokens[role]}` },
      })
      expect(page.status).toBe(200)
      return page.text()
    }
    // A plain teacher's row has no Supporting documents list: those are on the lesson page's More menu.
    const teacherHtml = await catalogue('teacher')
    expect(teacherHtml).toContain(`href="/lessons/${fx.plan.id}"`)
    expect(teacherHtml).not.toContain(quiz.filename)
    expect(teacherHtml).not.toContain('Supporting documents (')
    // A Teacher with editing access for this subject-grade keeps the list on the row.
    const html = await catalogue('editor')
    // Each file is a button that fetches it, never a link (issue 1109).
    const buttonIndex = html.indexOf(`>${quiz.title}</button>`)
    expect(buttonIndex).toBeGreaterThanOrEqual(0)
    const start = html.lastIndexOf('<details', buttonIndex)
    const disclosure = html.slice(start, html.indexOf('</details>', buttonIndex))
    expect(disclosure).toContain('<summary>Supporting documents (5)</summary>')
    expect(disclosure).toContain(`>${key.title}</button>`)
    expect(html).not.toContain(`href="${collection}/file/`)
    for (const label of ['Summary table', 'Compact Teacher Guide', 'Student Summary Table']) {
      expect(disclosure.indexOf(label)).toBeGreaterThanOrEqual(0)
      expect(disclosure.indexOf(label)).toBeLessThan(disclosure.indexOf('Quick Check'))
    }
    expect(disclosure.indexOf('Quick Check')).toBeLessThan(disclosure.indexOf('Answer Key'))
    expect(disclosure).toContain('Lesson 1 ·')

    const update = await wire(`${collection}/${quiz.id}`, 'siteAdmin', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ title: 'Changed' }),
    })
    expect(update.status).toBe(403)
    expect((await remove(quiz.id)).status).toBe(401)
    for (const role of ['teacher', 'editor'] as const) {
      expect((await remove(quiz.id, role)).status).toBe(403)
    }
    expect((await remove(quiz.id, 'subjectAdmin')).status).toBe(200)
    expect((await remove(quiz.id, 'siteAdmin')).status).toBe(404)
    expect((await wire(download, 'teacher')).status).toBe(404)
    expect((await remove(key.id, 'siteAdmin')).status).toBe(200)
  })

  it('refuses a delete with an oversized chunked body before deleting (issue 1182)', async () => {
    const file = await importPdf(`${prefix}_L1_MaterialsTeacherKey.pdf`, 'siteAdmin')
    const init = {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      // A stream has no known length, so fetch sends it chunked.
      body: new Response(JSON.stringify({ padding: 'x'.repeat(4_000_000) })).body,
      duplex: 'half',
    }
    expect((await wire(`${collection}/${file.id}`, 'siteAdmin', init)).status).toBe(413)
    expect((await wire(`${collection}/file/${file.filename}`, 'siteAdmin')).status).toBe(200)
    expect((await remove(file.id, 'siteAdmin')).status).toBe(200)
  })

  it('lets site administrators manage files across grades', async () => {
    const file = await importPdf(`${outsidePrefix}_StudentMaterials.pdf`, 'siteAdmin')
    expect((await remove(file.id, 'subjectAdmin')).status).toBe(403)
    expect((await remove(file.id, 'siteAdmin')).status).toBe(200)
  })

  it('finds changed and identical files in scope and lets an administrator restore the older copy', async () => {
    const title = `${prefix}_L1_StudentMaterials.pdf`
    const old = await importPdf(title, 'siteAdmin')
    const newest = await importPdf(
      title,
      'siteAdmin',
      Buffer.concat([pdf, Buffer.from('\n% Updated materials\n')]),
    )
    const otherKind = await importPdf(`${prefix}_L1_AssessmentMaterials.pdf`, 'siteAdmin')
    const outside = await importPdf(`${outsidePrefix}_StudentMaterials.pdf`, 'siteAdmin')

    async function rows<T>(view: string, role: RoleKey): Promise<T[]> {
      const response = await wire(`/api/manage/document-cleanup?view=${view}`, role)
      expect(response.status).toBe(200)
      expect(response.headers.get('cache-control')).toContain('no-store')
      return (await response.json()).rows
    }
    const own = await rows<CleanupDocument>('find', 'subjectAdmin')
    expect(own).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: old.id,
          title,
          gradeId: fx.subjectGrade.id,
          lesson: 1,
          kind: 'student-materials',
        }),
        expect.objectContaining({ id: newest.id }),
      ]),
    )
    expect(own.every((row) => row.gradeId === fx.subjectGrade.id && row.kind !== 'deck-art')).toBe(
      true,
    )
    expect(
      (await rows<CleanupDocument>('find', 'siteAdmin')).some(({ id }) => id === outside.id),
    ).toBe(true)
    const groups = await rows<DuplicateDocuments>('duplicates', 'subjectAdmin')
    const ids = (group: DuplicateDocuments) => group.files.map(({ id }) => id)
    expect(
      groups
        .find((group) => group.reason === 'attachment' && ids(group).includes(old.id))
        ?.files.map(({ id }) => id),
    ).toEqual([newest.id, old.id])
    expect(
      groups
        .find((group) => group.reason === 'content' && ids(group).includes(old.id))
        ?.files.map(({ id }) => id),
    ).toEqual([otherKind.id, old.id])
    expect(groups.flatMap(ids)).not.toContain(outside.id)
    expect((await remove(outside.id, 'subjectAdmin')).status).toBe(403)

    expect((await remove(old.id, 'subjectAdmin')).status).toBe(200)
    const remaining = await rows<CleanupDocument>('find', 'subjectAdmin')
    expect(remaining.filter((row) => row.title === title).map(({ id }) => id)).toEqual([newest.id])
    const response = await wire('/api/recently-deleted', 'subjectAdmin')
    const held = ((await response.json()).items as DeletedItem[]).find(
      (item) => item.title === title,
    )
    expect(held).toMatchObject({ kind: 'supporting-files', daysLeft: 30 })
    expect(
      (await wire(`/api/recently-deleted/${held!.id}/restore`, 'subjectAdmin', { method: 'POST' }))
        .status,
    ).toBe(200)
    const restored = await wire(`${collection}/file/${old.filename}`, 'subjectAdmin')
    expect(restored.status).toBe(200)
    expect(new Uint8Array(await restored.arrayBuffer())).toEqual(pdf)

    // A deck-art record with matching bytes is still excluded from both lists.
    const picture = await fx.payload.create({
      collection: 'supporting-files',
      context: { importingSupportingFiles: true },
      data: { kind: 'deck-art', lessonPlan: fx.plan.id, title: `${MARK}Picture` },
      file: {
        name: 'picture.pdf',
        mimetype: 'application/pdf',
        data: Buffer.from(pdf),
        size: pdf.length,
      },
    })
    expect((await rows<CleanupDocument>('find', 'siteAdmin')).map(({ id }) => id)).not.toContain(
      picture.id,
    )
    expect((await rows<DuplicateDocuments>('duplicates', 'siteAdmin')).flatMap(ids)).not.toContain(
      picture.id,
    )
  }, 90_000)

  it('imports a document over 10 MB with its bytes intact', async () => {
    // Payload's PDF check reads only the last 1 KB for `%%EOF` and `xref`, so padding appended after the
    // trailer makes the file invalid. The padding goes in a comment after the header instead: the file
    // stays a valid PDF and the size is still over Next's 10 MB proxy buffer.
    const newline = pdf.indexOf(10) + 1
    const large = Buffer.concat([
      pdf.subarray(0, newline),
      Buffer.from('%'),
      Buffer.alloc(11 * 1024 * 1024, 32),
      Buffer.from('\n'),
      pdf.subarray(newline),
    ])
    const saved = await importPdf(`${prefix}_StudentMaterials.pdf`, 'siteAdmin', large)
    try {
      expect(saved.filesize).toBe(large.length)
      const response = await wire(`${collection}/file/${saved.filename}`, 'siteAdmin')
      expect(Buffer.from(await response.arrayBuffer()).equals(large)).toBe(true)
    } finally {
      expect((await remove(saved.id, 'siteAdmin')).status).toBe(200)
    }
  })
})
