/**
 * Student document vs teacher key, over the WIRE, against the real running (production-mode) app.
 *
 * Until the 2026-10 generator re-pin, a single "Final Explanation" document was titled *Student Assessment
 * Document* yet printed the exemplar answers beside each prompt. It is now two documents from the same data:
 * the student version (blank answer space, no exemplars) and a teacher key. This pins, end to end:
 *   - a version with a final explanation exports six documents, DOCX and PDF, with exact names;
 *   - the exemplar answer reaches ONLY the teacher key — never the student document;
 *   - the key follows the plan's existing read access (401 / 400 / 404 on the new tag);
 *   - each of the six downloads on its own too, although the saved text holds a broken character and a
 *     typed diagram (issue 1284: upstream's own build refuses both);
 *   - attribution is rendered in each deliverable out of the production image (`js-yaml` and the
 *     attribution config both have to be present there — a missing one fails the first export, here).
 *
 * HOW IT RUNS: same as `endpoints.http.spec.ts` (running app + the DB it serves; `E2E_BASE_URL`).
 */
import { randomUUID } from 'node:crypto'

import JSZip from 'jszip'
import { describe, it, beforeAll, afterAll, expect } from 'vitest'

import {
  MARK,
  minimalBundleContent,
  setupRoleFixture,
  type RoleFixture,
  type RoleKey,
} from '../helpers/fixtures.js'
import { attributionText, xmlText } from '../helpers/attributionText'
import { login, url } from '../helpers/httpWire.js'

const ROLES: RoleKey[] = ['siteAdmin', 'editor', 'teacher']
const EXEMPLAR = `EXEMPLAR-${randomUUID()}`
const PREFIX = 'KeyProbe'
const FILES = {
  lessonSequence: `${PREFIX}_CBE_LessonSequence`,
  finalExplanation: `${PREFIX}_FinalExplanation`,
  teacherKey: `${PREFIX}_FinalExplanation_TeacherKey`,
  summaryTable: `${PREFIX}_SummaryTable`,
  compactTeacherGuide: `${PREFIX}_CompactTeacherGuide`,
  studentSummaryTable: `${PREFIX}_StudentSummaryTable`,
}

let fx: RoleFixture
let withFe: { id: number; lessons?: unknown[] }
const token: Record<string, string> = {}
const auth = (key: RoleKey) => ({ Authorization: `JWT ${token[key]}` })

async function prepare(id: number, key: RoleKey, as: 'docx' | 'pdf') {
  const prep = await fetch(url(`/api/lesson-bundle-versions/${id}/export?as=${as}`), {
    method: 'POST',
    headers: auth(key),
  })
  expect([200, 202]).toContain(prep.status)
  if (prep.status === 200) return
  const { statusUrl } = (await prep.json()) as { statusUrl: string }
  const deadline = Date.now() + 170_000
  for (;;) {
    const s = (await (await fetch(url(statusUrl), { headers: auth(key) })).json()) as {
      state?: string
      message?: string
    }
    if (s.state === 'ready') return
    if (s.state === 'error') throw new Error(`export errored: ${s.message}`)
    if (Date.now() > deadline) throw new Error('export not ready in time')
    await new Promise((r) => setTimeout(r, 1500))
  }
}

const exportZip = async (id: number, as: 'docx' | 'pdf') => {
  await prepare(id, 'teacher', as)
  const res = await fetch(url(`/api/lesson-bundle-versions/${id}/export?as=${as}`), {
    headers: auth('teacher'),
  })
  expect(res.status).toBe(200)
  return JSZip.loadAsync(Buffer.from(await res.arrayBuffer()))
}

const docXml = async (docx: Buffer, part = 'document') =>
  (await JSZip.loadAsync(docx)).file(`word/${part}.xml`)!.async('string')
const xmlOf = async (zip: JSZip, name: string, part?: string) =>
  docXml(await zip.files[name]!.async('nodebuffer'), part)

// Three tests read the SAME cold DOCX export; prepare, download and unzip it once.
let docxZip: Promise<JSZip> | undefined
const docxZipOf = () => (docxZip ??= exportZip(withFe.id, 'docx'))

const docUrl = (id: number, doc: string, as: 'docx' | 'pdf') =>
  `/api/lesson-bundle-versions/${id}/export/doc?doc=${doc}&as=${as}`

beforeAll(async () => {
  fx = await setupRoleFixture()
  const base = minimalBundleContent()
  withFe = (await fx.payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '7.1.0',
      title: `${MARK}teacher-key`,
      ...base,
      lessons: base.lessons.map((lesson) => ({ ...lesson, overview: 'Draw \uFFFDthis:\n+-----+' })),
      meta: { ...base.meta, filePrefix: PREFIX },
      finalExplanation: {
        subjectLabel: 'Biology',
        instructions: 'Explain your thinking.',
        sections: [{ title: 'Evidence', prompt: 'What happened?', exemplar: EXEMPLAR }],
        rubric: [{ criterion: 'Clarity', excellent: '4', proficient: '3', developing: '2' }],
      },
      summaryTable: {
        subStrand: 'Probe',
        drivingQuestion: 'Why?',
        lessons: [{ number: 1, title: 'One', observed: 'o', learned: 'l', explained: 'e' }],
      },
    } as never,
    overrideAccess: true,
  })) as { id: number; lessons?: unknown[] }
  await fx.payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { officialVersion: withFe.id },
    overrideAccess: true,
  })
  const tokens: string[] = []
  for (const key of ROLES) tokens.push(await login(fx.users[key].email, fx.password))
  ROLES.forEach((key, i) => (token[key] = tokens[i]!))
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('a version with a final explanation exports six documents', () => {
  it('DOCX zip: exactly the six expected names', async () => {
    const zip = await docxZipOf()
    expect(Object.keys(zip.files).sort()).toEqual(
      Object.values(FILES)
        .map((name) => `${name}.docx`)
        .sort(),
    )
  }, 200_000)

  it('PDF zip: the same six names, every file a real PDF', async () => {
    const zip = await exportZip(withFe.id, 'pdf')
    expect(Object.keys(zip.files).sort()).toEqual(
      Object.values(FILES)
        .map((name) => `${name}.pdf`)
        .sort(),
    )
    for (const name of Object.keys(zip.files)) {
      const head = (await zip.files[name]!.async('nodebuffer')).subarray(0, 4).toString('latin1')
      expect(head, name).toBe('%PDF')
    }
  }, 200_000)

  it('the exemplar answer is in the teacher key and NEVER in the student document', async () => {
    const zip = await docxZipOf()
    const student = await xmlOf(zip, `${PREFIX}_FinalExplanation.docx`)
    const key = await xmlOf(zip, `${PREFIX}_FinalExplanation_TeacherKey.docx`)
    expect(student).not.toContain(EXEMPLAR)
    expect(student).toContain('Write your answer here')
    expect(student).toContain('Student number')
    expect(student).not.toContain('Student Name')
    expect(key).toContain(EXEMPLAR)
    expect(key).toContain('do not give to students')
  }, 200_000)

  it('attribution is rendered in every deliverable, from the production image', async () => {
    const zip = await docxZipOf()
    const credits = attributionText()
    for (const name of Object.keys(zip.files)) {
      expect(xmlText(await xmlOf(zip, name, 'footer1')), name).toBe(credits.footer)
    }
    const text = xmlText(await xmlOf(zip, `${FILES.lessonSequence}.docx`))
    for (const line of credits.header) expect(text).toContain(line)
  }, 200_000)

  it.each(Object.entries(FILES))(
    '%s downloads on its own',
    async (doc, name) => {
      await prepare(withFe.id, 'teacher', 'docx')
      const res = await fetch(url(docUrl(withFe.id, doc, 'docx')), { headers: auth('teacher') })
      expect(res.status).toBe(200)
      expect(res.headers.get('content-disposition')).toBe(`attachment; filename="${name}.docx"`)
      const text = xmlText(await docXml(Buffer.from(await res.arrayBuffer())))
      expect(text).not.toContain('\uFFFD')
      if (doc === 'lessonSequence') expect(text).toContain('Draw this:+-----+')
    },
    200_000,
  )
})

describe('per-document download of the teacher key follows the plan’s read access', () => {
  it('401 without auth', async () => {
    const res = await fetch(url(docUrl(withFe.id, 'teacherKey', 'docx')))
    expect(res.status).toBe(401)
  })

  it('a Teacher (read access) gets the key as a DOCX attachment with the key filename', async () => {
    await prepare(withFe.id, 'teacher', 'docx')
    const res = await fetch(url(docUrl(withFe.id, 'teacherKey', 'docx')), {
      headers: auth('teacher'),
    })
    expect(res.status).toBe(200)
    const disposition = res.headers.get('content-disposition') ?? ''
    expect(disposition).toBe(`attachment; filename="${PREFIX}_FinalExplanation_TeacherKey.docx"`)
    expect(await docXml(Buffer.from(await res.arrayBuffer()))).toContain(EXEMPLAR)
  }, 200_000)

  it('the student document served by the same endpoint has no exemplar', async () => {
    await prepare(withFe.id, 'teacher', 'docx')
    const res = await fetch(url(docUrl(withFe.id, 'finalExplanation', 'docx')), {
      headers: auth('teacher'),
    })
    expect(res.status).toBe(200)
    expect(await docXml(Buffer.from(await res.arrayBuffer()))).not.toContain(EXEMPLAR)
  }, 200_000)

  it('404 for the key on a version that has no final explanation', async () => {
    await prepare(fx.version.id, 'editor', 'docx')
    const res = await fetch(url(docUrl(fx.version.id, 'teacherKey', 'docx')), {
      headers: auth('editor'),
    })
    expect(res.status).toBe(404)
  }, 200_000)

  it('400 on a near-miss tag (the tag list is exact)', async () => {
    const res = await fetch(url(docUrl(withFe.id, 'teacherkey', 'docx')), {
      headers: auth('teacher'),
    })
    expect(res.status).toBe(400)
  })
})

describe('preview-as-PDF accepts the new tag with the unchanged edit gate', () => {
  const previewUrl = (id: number, doc: string) =>
    `/api/lesson-bundle-versions/${id}/preview-pdf?doc=${doc}`
  // The plan's REAL lessons: an empty overlay is a structural change and is refused (422) before the
  // missing-document check is reached.
  const overlay = (lessons: unknown[] = withFe.lessons ?? []) => {
    const form = new FormData()
    form.set('data', JSON.stringify({ lessons }))
    return form
  }

  it('a plain Teacher is refused (404, edit-gated like every preview)', async () => {
    const res = await fetch(url(previewUrl(withFe.id, 'teacherKey')), {
      method: 'POST',
      headers: auth('teacher'),
      body: overlay(),
    })
    expect(res.status).toBe(404)
  })

  it('a Teacher with editing access gets the key as an inline PDF', async () => {
    const res = await fetch(url(previewUrl(withFe.id, 'teacherKey')), {
      method: 'POST',
      headers: auth('editor'),
      body: overlay(),
    })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-type')).toBe('application/pdf')
    expect((res.headers.get('content-disposition') ?? '').startsWith('inline; filename="')).toBe(
      true,
    )
    expect(
      Buffer.from(await res.arrayBuffer())
        .subarray(0, 4)
        .toString('latin1'),
    ).toBe('%PDF')
  }, 200_000)

  it('404 for the key on a version without a final explanation', async () => {
    const res = await fetch(url(previewUrl(fx.version.id, 'teacherKey')), {
      method: 'POST',
      headers: auth('editor'),
      body: overlay((fx.version as unknown as { lessons?: unknown[] }).lessons ?? []),
    })
    expect(res.status).toBe(404)
  })
})
