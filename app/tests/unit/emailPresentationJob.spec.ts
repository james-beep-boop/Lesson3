/**
 * Issue 654: the email job sends presentations like a lesson plan, but a file of
 * EMAIL_ATTACHMENT_LIMIT_BYTES (10 MB) or more goes as a sign-in link to the presentation, with no
 * attachment. One presentation and the all-presentations ZIP both follow the rule. The render path is
 * faked; the ZIP is the real one (`zipStream`), so its size is the real size. The links go through
 * sign-in (`/login?next=`) and name each presentation version sent, never "whatever is Official now".
 */
import JSZip from 'jszip'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Bytes per lesson number's rendered file. */
const slides = new Map<number, number>()
const sizeOf = (lesson: number) => slides.get(lesson) ?? 1024
const rendered: number[] = []
vi.mock('../../src/decks/renderVersion', () => ({
  deckVersionRenderer: vi.fn(async (_req: unknown, { lessonNumber }: { lessonNumber: number }) => ({
    slidesScope: `slides-${lessonNumber}`,
    timestamp: new Date('2026-12-07T00:00:00Z'),
    file: async (_kind: 'pptx' | 'pdf') => {
      rendered.push(lessonNumber)
      // A render takes time, as a real conversion does: a late one would show after the email.
      await new Promise((resolve) => setTimeout(resolve, 5))
      return Buffer.alloc(sizeOf(lessonNumber), lessonNumber)
    },
  })),
  DECK_RENDER_VERSION: 'test',
}))

/** Nothing is written to (or read from) the artifact cache by an email. */
const putArtifactStream = vi.fn()
vi.mock('../../src/generator/artifactCache', () => ({
  artifactKey: () => 'zip-key',
  putArtifactStream: (...args: unknown[]) => putArtifactStream(...args),
  openArtifact: vi.fn(),
  hasArtifact: vi.fn(),
  ArtifactTooLargeError: class extends Error {},
}))

/** Usage counts (issue 877): what the job counts, read here instead of written to a database. */
const countUsage = vi.fn(async (..._args: unknown[]) => {})
vi.mock('../../src/lib/usageCounts', async (original) => ({
  ...(await original<typeof import('../../src/lib/usageCounts')>()),
  countUsage: (...args: unknown[]) => countUsage(...args),
}))

/** A lesson plan email reads its ZIP from the cache; here it is always there. */
vi.mock('../../src/generator/exportArtifacts', async (original) => ({
  ...(await original<typeof import('../../src/generator/exportArtifacts')>()),
  loadCachedExportZip: vi.fn(async () => Buffer.from('zip')),
}))

import { emailVersionArtifactTask } from '../../src/jobs/emailVersionArtifact'
import { lessonKeyAt } from '../../src/lib/usageCounts'
const LIMIT = 10 * 1024 * 1024
const plan = {
  'lesson-bundle-versions': {
    id: 11,
    lessonPlan: 5,
    title: 'Cells',
    semver: '1.0.0',
    meta: { substrand_id: '1.1', substrand_name: 'Cells', filePrefix: 'Cells' },
    lessons: [1, 2, 3, 4].map((number) => ({ number })),
  },
  'lesson-plans': { id: 5, title: 'BIOLOGY GRADE 10: CELLS', officialVersion: 11 },
}
/** Presentation version id → its version and its presentation (lesson number = deck id - 1). */
const deckVersions = [7, 8, 9].map((id) => ({
  id,
  deck: id - 4,
  semver: `1.0.${id - 5}`,
  createdAt: '2026-12-07T00:00:00Z',
  spec: {},
}))
const decks = [3, 4, 5].map((id) => ({
  id,
  lessonPlan: 5,
  substrandId: '1.1',
  lessonNumber: id - 1,
}))

type Where = { id?: { in?: number[] } }
function fakePayload() {
  return {
    findByID: vi.fn(async ({ collection, id }: { collection: string; id: number }) =>
      collection === 'deck-versions'
        ? deckVersions.find((v) => v.id === id)
        : collection === 'decks'
          ? decks.find((d) => d.id === id)
          : collection === 'users'
            ? { id, email: 'ann@example.com' }
            : plan[collection as keyof typeof plan],
    ),
    find: vi.fn(async ({ collection, where }: { collection: string; where?: Where }) => {
      const ids = where?.id?.in ?? []
      const rows = collection === 'deck-versions' ? deckVersions : decks
      return { docs: rows.filter((row) => ids.includes(row.id)) }
    }),
    sendEmail: vi.fn(async (_message: Record<string, unknown>) => {}),
    // The SMTP adapter the app uses when SMTP is configured (Payload's fallback is 'console').
    email: { name: 'nodemailer' },
    logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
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
  delete process.env.SERVER_URL
})
afterEach(() => {
  delete process.env.ADMIN_URL
  delete process.env.SERVER_URL
  slides.clear()
  rendered.length = 0
  putArtifactStream.mockClear()
  countUsage.mockClear()
})

/** The page that opens presentation version `id` of lesson `n`, its files made with plan version 11,
 *  the one it was sent with: the Official page may show another (issue 654 review). */
const pageOf = (n: number, id: number) => `/lessons/5?presentation=${id}&planVersion=11#lesson-${n}`
/** The sign-in link that opens that page once signed in. */
const linkTo = (n: number, id: number, base = 'https://lessons.example') =>
  `${base}/login?next=${encodeURIComponent(pageOf(n, id))}`

describe('emailing one presentation', () => {
  it.each([1024, LIMIT - 1])('attaches a %i-byte file under the limit', async (size) => {
    slides.set(2, size)
    const mail = await run({ deckVersionId: 7 })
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
      slides.set(2, size)
      const mail = await run({ deckVersionId: 7, kind: 'pptx' })
      expect(mail.attachments).toBeUndefined()
      expect(mail.text).toContain('Cells_L2_Slides.pptx is too large to attach (10 MB or more).')
      expect(mail.text).toContain(`Sign in to open it: ${linkTo(2, 7)}`)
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
  it('fails an old queued PowerPoint ZIP job with a logged reason', async () => {
    const payload = fakePayload()
    await expect(
      (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
        input: {
          versionId: 11,
          kind: 'pptx',
          to: 'a@example.com',
          requestedByUserId: 1,
          requestedByName: 'Ann',
          deckVersionIds: [7, 8],
        },
        req: { payload },
      } as never),
    ).rejects.toThrow('Bulk presentation email kind "pptx" is no longer supported; expected pdf')
    expect(payload.logger.error).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'pptx' }),
      'emailVersionArtifact failed',
    )
    expect(payload.sendEmail).not.toHaveBeenCalled()
  })

  it('attaches a ZIP under the limit, holding each presentation sent, in lesson order', async () => {
    const mail = await run({ deckVersionIds: [7, 8] })
    expect(mail.subject).toBe('Presentations: Cells')
    expect(mail.attachments?.map(({ filename }) => filename)).toEqual(['Cells_Slides_pdf.zip'])
    const zip = await JSZip.loadAsync(mail.attachments![0]!.content)
    expect(Object.keys(zip.files)).toEqual(['Cells_L2_Slides.pdf', 'Cells_L3_Slides.pdf'])
    expect(mail.text).toContain('It is attached as Cells_Slides_pdf.zip.')
    expect(putArtifactStream).not.toHaveBeenCalled()
  })

  it.each([
    ['one file over the limit', [LIMIT + 1, 1024, 1024]],
    ['files together over the limit', [LIMIT / 2, LIMIT / 2, 1024]],
    ['files whose ZIP reaches the limit only with its headers', [LIMIT - 100, 50, 50]],
  ])(
    'sends %s as a sign-in link to each presentation version sent, without caching the ZIP',
    async (_, sizes) => {
      sizes.forEach((size, index) => slides.set(index + 2, size))
      const mail = await run({ deckVersionIds: [7, 8, 9] })
      expect(mail.attachments).toBeUndefined()
      expect(mail.text).toContain('Cells_Slides_pdf.zip is too large to attach (10 MB or more).')
      expect(mail.text).toContain(
        'Sign in to open each presentation:\n\n' +
          [
            `Lesson 2 presentation (1.0.2): ${linkTo(2, 7)}`,
            `Lesson 3 presentation (1.0.3): ${linkTo(3, 8)}`,
            `Lesson 4 presentation (1.0.4): ${linkTo(4, 9)}`,
          ].join('\n'),
      )
      // Pinned to the versions sent: never "the plan's presentations", which may have changed.
      expect(mail.text).not.toContain('version=11')
      expect(putArtifactStream).not.toHaveBeenCalled()
    },
  )

  it.each([
    ['the first file', [LIMIT + 1, 1024, 1024], [2]],
    ['the first two files', [LIMIT / 2, LIMIT / 2, 1024], [2, 3]],
  ])(
    'renders nothing more once %s reach the limit, even after the email is sent',
    async (_, sizes, used) => {
      sizes.forEach((size, index) => slides.set(index + 2, size))
      const mail = await run({ deckVersionIds: [7, 8, 9] })
      expect(mail.attachments).toBeUndefined()
      // Long enough for every remaining render to have started and finished.
      await new Promise((resolve) => setTimeout(resolve, 100))
      expect(rendered).toEqual(used)
    },
  )

  it.each([
    [[7, 1234, 9], '1 of the 3 presentations', 'it was', 'Lesson 3 presentation'],
    [
      [1234, 8, 5678],
      '2 of the 3 presentations',
      'they were',
      'Lesson 2 presentation, Lesson 4 presentation',
    ],
    [
      [1234, 5678, 9],
      '2 of the 3 presentations',
      'they were',
      'Lesson 2 presentation, Lesson 3 presentation',
    ],
  ])('names the missing ones of %j: %s', async (ids, count, verb, named) => {
    const mail = await run({ deckVersionIds: ids, deckLessonNumbers: [2, 3, 4] })
    expect(mail.attachments).toHaveLength(1)
    expect(mail.text).toContain(
      `${count} could not be included because ${verb} removed after this email was requested: ${named}.`,
    )
  })

  it('names a presentation whose presentation record is gone, not only its version', async () => {
    const saved = decks.splice(1, 1) // lesson 3's presentation (deck 4, version 8)
    try {
      const mail = await run({ deckVersionIds: [7, 8, 9], deckLessonNumbers: [2, 3, 4] })
      expect(mail.text).toContain('requested: Lesson 3 presentation.')
    } finally {
      decks.splice(1, 0, ...saved)
    }
  })

  it('says nothing is missing when every presentation is there', async () => {
    const mail = await run({ deckVersionIds: [7, 8, 9] })
    expect(mail.text).not.toContain('could not be included')
  })

  it('fails, sending nothing, when none of them exists any more', async () => {
    const payload = fakePayload()
    await expect(
      (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
        input: { versionId: 11, kind: 'pdf', to: 'a@example.com', deckVersionIds: [1234] },
        req: { payload },
      } as never),
    ).rejects.toThrow(/None of the presentations/)
    expect(payload.sendEmail).not.toHaveBeenCalled()
  })
})

describe('too large to attach, on a site whose address a recipient cannot open', () => {
  /** Run the job expecting it to fail; the emails it sent. */
  const refused = async (input: Record<string, unknown>) => {
    const payload = fakePayload()
    await expect(
      (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
        input: {
          versionId: 11,
          kind: 'pdf',
          to: 'colleague@example.com',
          requestedByUserId: 1,
          requestedByName: 'Ann',
          ...input,
        },
        req: { payload },
      } as never),
    ).rejects.toThrow(/no usable address for emailed links/)
    return payload.sendEmail.mock.calls.map(([mail]) => mail as { to: string; text: string })
  }

  it.each([
    ['no address set', undefined, undefined],
    ['localhost', 'http://localhost:3001', undefined],
    ['a loopback address', 'http://127.0.0.1:3000', undefined],
    ['the IPv6 loopback', 'http://[::1]:3000', undefined],
    ['localhost in both addresses', 'http://localhost:3001', 'http://localhost:3000'],
    ['an unparseable address', 'lessons', undefined],
  ])(
    '%s: sends the recipient nothing, tells the sender why, and fails',
    async (_, admin, server) => {
      if (admin === undefined) delete process.env.ADMIN_URL
      else process.env.ADMIN_URL = admin
      if (server !== undefined) process.env.SERVER_URL = server
      slides.set(2, LIMIT)
      for (const input of [{ deckVersionId: 7 }, { deckVersionIds: [7, 8] }]) {
        const mails = await refused(input)
        expect(mails).toHaveLength(1)
        expect(mails[0]!.to).toBe('ann@example.com')
        expect(mails[0]!.text).toContain('Your email to colleague@example.com was not sent.')
        expect(mails[0]!.text).toContain('too large to attach (10 MB or more)')
        expect(mails[0]!.text).toContain('"Address in emailed links"')
        expect(mails[0]!.text).not.toContain('/login')
      }
    },
  )

  it('uses SERVER_URL when ADMIN_URL is still the localhost template', async () => {
    process.env.ADMIN_URL = 'http://localhost:3001'
    process.env.SERVER_URL = 'https://school.example'
    slides.set(2, LIMIT)
    const mail = await run({ deckVersionId: 7 })
    expect(mail.text).toContain(`Sign in to open it: ${linkTo(2, 7, 'https://school.example')}`)
  })

  it('falls back to SERVER_URL when it is a real address, as every other emailed link does', async () => {
    delete process.env.ADMIN_URL
    process.env.SERVER_URL = 'https://school.example'
    slides.set(2, LIMIT)
    const mail = await run({ deckVersionId: 7 })
    expect(mail.text).toContain(`Sign in to open it: ${linkTo(2, 7, 'https://school.example')}`)
  })

  it('still attaches a file under the limit: it needs no link', async () => {
    process.env.ADMIN_URL = 'http://localhost:3001'
    const mail = await run({ deckVersionId: 7 })
    expect(mail.attachments).toHaveLength(1)
  })
})

describe('usage counts (issue 877): an email counts once the mail server has taken it', () => {
  const requester = { id: 1, collection: 'users' }
  const lesson = (n: number) => ({
    planId: 5,
    lessonKey: lessonKeyAt(plan['lesson-bundle-versions'], n),
  })

  it('counts a lesson plan, a presentation and each lesson of a ZIP for the person who asked', async () => {
    await run({ kind: 'docx' })
    expect(countUsage).toHaveBeenLastCalledWith(expect.anything(), requester, 'emailed', [
      { planId: 5 },
    ])
    await run({ deckVersionId: 7 })
    expect(countUsage).toHaveBeenLastCalledWith(expect.anything(), requester, 'emailed', [
      lesson(2),
    ])
    await run({ deckVersionIds: [7, 8, 9] })
    expect(countUsage).toHaveBeenLastCalledWith(expect.anything(), requester, 'emailed', [
      lesson(2),
      lesson(3),
      lesson(4),
    ])
    expect(lesson(2).lessonKey).not.toBe(lesson(3).lessonKey)
  })

  it.each([
    ['a lesson plan', { kind: 'docx' }],
    ['a presentation', { deckVersionId: 7 }],
    ['a ZIP of presentations', { deckVersionIds: [7, 8] }],
  ])('counts nothing when only the console adapter logs %s (no SMTP)', async (_, input) => {
    const payload = fakePayload()
    payload.email.name = 'console'
    await (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
      input: {
        versionId: 11,
        kind: 'pdf',
        to: 'a@example.com',
        requestedByUserId: 1,
        requestedByName: 'Ann',
        ...input,
      },
      req: { payload },
    } as never)
    expect(payload.sendEmail).toHaveBeenCalledTimes(1)
    expect(countUsage).not.toHaveBeenCalled()
    // A lesson plan email may build the files: without this they lack their document IDs (issue 1165).
    if ('kind' in input)
      expect(payload.findByID).toHaveBeenCalledWith(
        expect.objectContaining({ collection: 'lesson-bundle-versions', showHiddenFields: true }),
      )
  })

  it.each([
    ['a lesson plan', { kind: 'docx' }],
    ['a presentation', { deckVersionId: 7 }],
    ['a ZIP of presentations', { deckVersionIds: [7, 8] }],
  ])('counts nothing when the mail server refuses %s', async (_, input) => {
    const payload = fakePayload()
    payload.sendEmail.mockRejectedValue(new Error('550 refused'))
    await expect(
      (emailVersionArtifactTask.handler as (args: never) => Promise<unknown>)({
        input: {
          versionId: 11,
          kind: 'pdf',
          to: 'a@example.com',
          requestedByUserId: 1,
          requestedByName: 'Ann',
          ...input,
        },
        req: { payload },
      } as never),
    ).rejects.toThrow('550 refused')
    expect(countUsage).not.toHaveBeenCalled()
  })
})
