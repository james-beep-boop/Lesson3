/**
 * Issue 654: the email job sends presentations like a lesson plan, but a file of
 * EMAIL_ATTACHMENT_LIMIT_BYTES (5 MB) or more goes as a sign-in link to the presentation, with no
 * attachment. One presentation and the all-presentations ZIP both follow the rule. The render path and
 * the artifact cache are faked: the job's own decisions are under test, not the slides.
 */
import { Readable } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const slides = { size: 1024 }
const file = vi.fn(async (_kind: 'pptx' | 'pdf') => Buffer.alloc(slides.size, 1))
vi.mock('../../src/decks/renderVersion', () => ({
  deckVersionRenderer: vi.fn(async () => ({ file })),
}))

const cache: { zip: { stream: Readable; size: number } | null } = { zip: null }
const openArtifact = vi.fn(async () => cache.zip)
vi.mock('../../src/generator/artifactCache', () => ({
  openArtifact: () => openArtifact(),
}))

const writePlanDeckZip = vi.fn(async () => {})
const planDeckZipFor = vi.fn(async () => ({
  key: 'zip-key',
  kind: 'pdf',
  renderers: [],
  planVersionId: 11,
  filename: 'Cells_Slides_pdf.zip',
}))
vi.mock('../../src/endpoints/downloadPlanDecks', () => ({
  planDeckZipFor: () => planDeckZipFor(),
  writePlanDeckZip: () => writePlanDeckZip(),
}))

import { emailVersionArtifactTask } from '../../src/jobs/emailVersionArtifact'
import { EMAIL_ATTACHMENT_LIMIT_BYTES } from '../../src/lib/emailAddress'

const LIMIT = EMAIL_ATTACHMENT_LIMIT_BYTES
const records: Record<string, Record<string, unknown>> = {
  'deck-versions': { id: 7, deck: 3, semver: '1.0.2', createdAt: '2026-12-07T00:00:00Z', spec: {} },
  decks: { id: 3, lessonPlan: 5, lessonNumber: 2 },
  'lesson-plans': { id: 5, title: 'BIOLOGY GRADE 10: CELLS', officialVersion: 11 },
  'lesson-bundle-versions': {
    id: 11,
    lessonPlan: 5,
    title: 'Cells',
    semver: '1.0.0',
    meta: { substrand_name: 'Cells', filePrefix: 'Cells' },
  },
}

function fakePayload() {
  return {
    findByID: vi.fn(async ({ collection }: { collection: string }) => records[collection]),
    find: vi.fn(async ({ collection }: { collection: string }) => ({
      docs: [records[collection]],
    })),
    sendEmail: vi.fn(async (_message: Record<string, unknown>) => {}),
    logger: { info: vi.fn(), error: vi.fn() },
  }
}

const run = async (input: Record<string, unknown>) => {
  const payload = fakePayload()
  await (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
    input: {
      versionId: 11,
      kind: 'pdf',
      to: 'colleague@example.com',
      requestedByUserId: 1,
      requestedByName: 'Ann',
      ...input,
    },
    req: { payload },
  } as never)
  expect(payload.sendEmail).toHaveBeenCalledTimes(1)
  return payload.sendEmail.mock.calls[0]![0] as {
    subject: string
    text: string
    attachments?: { filename: string; content: Buffer }[]
  }
}

beforeEach(() => {
  process.env.ADMIN_URL = 'https://lessons.example'
})
afterEach(() => {
  delete process.env.ADMIN_URL
  file.mockClear()
  openArtifact.mockClear()
  writePlanDeckZip.mockClear()
  cache.zip = null
})

describe('emailing one presentation', () => {
  it.each([1024, LIMIT - 1])('attaches a %i-byte file under the limit', async (size) => {
    slides.size = size
    const mail = await run({ deckVersionId: 7 })
    expect(file).toHaveBeenCalledWith('pdf')
    expect(mail.subject).toBe('Presentation: Cells · Lesson 2 presentation (1.0.2)')
    expect(mail.attachments).toHaveLength(1)
    expect(mail.attachments![0]!.filename).toBe('Cells_L2_Slides.pdf')
    expect(mail.attachments![0]!.content.length).toBe(size)
    expect(mail.text).toContain('It is attached as Cells_L2_Slides.pdf.')
    expect(mail.text).not.toContain('Sign in')
  })

  it.each([LIMIT, LIMIT * 3])(
    'sends a %i-byte file as a sign-in link to the presentation, with no attachment',
    async (size) => {
      slides.size = size
      const mail = await run({ deckVersionId: 7, kind: 'pptx' })
      expect(file).toHaveBeenCalledWith('pptx')
      expect(mail.attachments).toBeUndefined()
      expect(mail.text).toContain('Cells_L2_Slides.pptx is too large to attach')
      expect(mail.text).toContain(
        'Sign in to open it: https://lessons.example/lessons/5?presentation=7#lesson-2',
      )
    },
  )

  it('refuses a lesson-plan kind for slides', async () => {
    const payload = fakePayload()
    await expect(
      (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
        input: { versionId: 11, kind: 'docx', to: 'a@example.com', deckVersionId: 7 },
        req: { payload },
      } as never),
    ).rejects.toThrow(/presentation kind/)
    expect(payload.sendEmail).not.toHaveBeenCalled()
  })
})

describe('emailing all presentations as one ZIP', () => {
  const zipOf = (size: number) => {
    const stream = Readable.from([Buffer.alloc(size, 2)])
    cache.zip = { stream, size }
    return stream
  }

  it('attaches a ZIP under the limit, making it first when the cache has none', async () => {
    openArtifact.mockImplementationOnce(async () => null)
    zipOf(2048)
    const mail = await run({ deckVersionIds: [7] })
    expect(writePlanDeckZip).toHaveBeenCalledTimes(1)
    expect(mail.subject).toBe('Presentations: Cells')
    expect(mail.attachments?.map(({ filename, content }) => [filename, content.length])).toEqual([
      ['Cells_Slides_pdf.zip', 2048],
    ])
  })

  it('sends a ZIP of 5 MB or more as a link to the lesson plan version, never read into memory', async () => {
    const stream = zipOf(LIMIT)
    const mail = await run({ deckVersionIds: [7] })
    expect(writePlanDeckZip).not.toHaveBeenCalled()
    expect(mail.attachments).toBeUndefined()
    expect(mail.text).toContain('Cells_Slides_pdf.zip is too large to attach')
    expect(mail.text).toContain('Sign in to open it: https://lessons.example/lessons/5?version=11')
    expect(stream.destroyed).toBe(true)
  })
})
