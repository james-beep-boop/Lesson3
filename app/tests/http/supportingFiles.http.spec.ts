import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import type { SupportingFile } from '../../src/payload-types'
import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures'

const base = process.env.E2E_BASE_URL ?? 'http://app:3000'
const collection = '/api/supporting-files'
const roles: RoleKey[] = ['siteAdmin', 'subjectAdmin', 'editor', 'teacher']
const tokens: Partial<Record<RoleKey, string>> = {}
const pdf = new Uint8Array(
  await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)),
)
const missingId = 2_147_483_647
let fx: RoleFixture
let otherPlanId: number

function wire(path: string, role?: RoleKey, init: RequestInit = {}) {
  const headers = new Headers(init.headers)
  if (role) headers.set('Authorization', `JWT ${tokens[role]}`)
  return fetch(base + path, { ...init, headers })
}

function upload(role?: RoleKey, data: Partial<SupportingFile> = {}, content: BlobPart = pdf) {
  const body = new FormData()
  body.append(
    '_payload',
    JSON.stringify({
      lessonPlan: fx.plan.id,
      kind: 'quick-check',
      title: `${MARK}Quick check worksheet`,
      ...data,
    }),
  )
  body.append('file', new File([content], 'worksheet.pdf', { type: 'application/pdf' }))
  return wire(collection, role, { method: 'POST', body })
}

const remove = (id: number, role?: RoleKey) =>
  wire(`${collection}/${id}`, role, { method: 'DELETE' })

async function expectUpload(response: Response): Promise<SupportingFile> {
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(201)
  return body.doc
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const content = minimalBundleContent()
  const version = await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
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
  it('requires authentication and limits uploads to the administrators of the sub-strand', async () => {
    expect((await upload()).status).toBe(401)
    for (const role of ['teacher', 'editor'] as const) {
      expect((await upload(role)).status).toBe(403)
    }
    expect((await upload('subjectAdmin', { lessonPlan: otherPlanId })).status).toBe(403)
    expect((await upload('subjectAdmin', { lessonPlan: missingId })).status).toBe(404)
    expect((await upload('subjectAdmin', { lessonNumber: 2 })).status).toBe(400)
  })

  it('lists bundle and lesson files after generated documents and lets every signed-in role download', async () => {
    const key = await expectUpload(
      await upload('siteAdmin', {
        kind: 'answer-key',
        title: `${MARK}Answer sheet`,
        lessonNumber: 1,
      }),
    )
    const quiz = await expectUpload(await upload('subjectAdmin'))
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
    expect(teacherHtml).not.toContain(`${collection}/file/`)
    expect(teacherHtml).not.toContain('Supporting documents (')
    // A Teacher with editing access for this subject-grade keeps the list on the row.
    const html = await catalogue('editor')
    const linkIndex = html.indexOf(`href="${download}"`)
    expect(linkIndex).toBeGreaterThanOrEqual(0)
    const start = html.lastIndexOf('<details', linkIndex)
    const disclosure = html.slice(start, html.indexOf('</details>', linkIndex))
    expect(disclosure).toContain('<summary>Supporting documents (5)</summary>')
    expect(disclosure).toContain(`href="${collection}/file/${key.filename}"`)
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

  it('lets site administrators manage files across grades', async () => {
    const file = await expectUpload(await upload('siteAdmin', { lessonPlan: otherPlanId }))
    expect((await remove(file.id, 'subjectAdmin')).status).toBe(403)
    expect((await remove(file.id, 'siteAdmin')).status).toBe(200)
  })

  it('stores a direct upload over 10 MB with its bytes intact', async () => {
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
    const saved = await expectUpload(await upload('siteAdmin', {}, large))
    try {
      expect(saved.filesize).toBe(large.length)
      const response = await wire(`${collection}/file/${saved.filename}`, 'siteAdmin')
      expect(Buffer.from(await response.arrayBuffer()).equals(large)).toBe(true)
    } finally {
      expect((await remove(saved.id, 'siteAdmin')).status).toBe(200)
    }
  })
})
