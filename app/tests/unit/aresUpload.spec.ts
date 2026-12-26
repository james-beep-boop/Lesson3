import { randomUUID } from 'node:crypto'
import { access, mkdir, rm, stat, utimes } from 'node:fs/promises'
import { join } from 'node:path'
import JSZip from 'jszip'
import type { PayloadRequest } from 'payload'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'

import bundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import deck from '../../src/decks/vendor/fixtures/L9.spec.json'
import indices from '../fixtures/Codex_Essential_Mathematics_Indices_data.json'
import { pilotV2, pilotV2Plan, pilotV2Release, withAresIds } from '../helpers/pilotV2Fixture'
import { deckAidsErrors } from '../../src/decks/aids'
import { deckImportFingerprint, readDeckUpload } from '../../src/decks/importFiles'
import { deckArtIds, deckSpecErrors } from '../../src/decks/spec'
import { comparableDeckContent, storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import {
  deckDestinations,
  deckLesson,
  deckPlacementWarnings,
  hintsAgree,
} from '../../src/ingest/aresUpload/deckMatching'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import {
  ARES_PART_BYTES,
  MAX_ARES_MEMORY_ZIP_BYTES,
  MAX_ARES_ZIP_ENTRIES,
} from '../../src/ingest/aresUpload/limits'
import { recogniseFile } from '../../src/ingest/aresUpload/registry'
import { reviewGroups } from '../../src/ingest/aresUpload/reviewGroups'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import {
  appendStagedPart,
  cancelAresUpload,
  checkTemporaryUpload,
  stagedZipStatus,
  startStagedZip,
  withCheckedUpload,
} from '../../src/ingest/aresUpload/stagedZip'
import {
  shortFileName,
  type PlanDestination,
  type UploadChoices,
  type UploadInput,
  type UploadRow,
} from '../../src/ingest/aresUpload/types'
import {
  aresUploadDirectory,
  expiresAfter,
  sweepExpiredAresUploads,
} from '../../src/ingest/aresUpload/uploadTempDirectory'
import { pictureSentence } from '../../src/ingest/aresUpload/deckPictures'
import { SUPPORTED_SCHEMA_VERSIONS } from '../../src/ingest/contract'
import { sha256 } from '../../src/ingest/lessonManifest'

function file(path: string, data: string, declared?: string): UploadInput {
  return {
    id: '1',
    file: path,
    path,
    set: 'batch',
    bytes: Buffer.from(data),
    warnings: [],
    declared,
  }
}
const plan: PlanDestination = {
  id: 1,
  official: 1,
  subjectGrade: 1,
  subject: 'Biology',
  grade: 10,
  title: 'Cell Structure',
  substrandId: '1.1',
  prefix: 'Biology_Cell_Structure',
  outputDir: bundle.META.outputDir,
  lessons: bundle.LESSONS.map(({ number, title }) => ({ number, title })),
}

describe('combined ARES upload recognition', () => {
  it('skips hidden system files inside a ZIP before reading or indexing them', async () => {
    const zip = new JSZip().file('plan.json', JSON.stringify(bundle))
    zip.file('._plan.json', 'not json')
    zip.file('__MACOSX/plan.json', 'not json')
    zip.file('art/._picture.png', 'not an image')
    zip.file('.DS_Store', 'metadata')
    const clean = await readAresUpload([
      new File(
        [
          await new JSZip()
            .file('plan.json', JSON.stringify(bundle))
            .generateAsync({ type: 'arraybuffer' }),
        ],
        'clean.zip',
      ),
    ])
    const withJunk = await readAresUpload([
      new File([await zip.generateAsync({ type: 'arraybuffer' })], 'with-junk.zip'),
    ])
    expect(withJunk.inputs.map(({ path, bytes }) => [path, bytes])).toEqual(
      clean.inputs.map(({ path, bytes }) => [path, bytes]),
    )
    expect(withJunk.systemJunkSkipped).toBe(4)
  })

  it('accepts the counts of a mixed release beyond the old ZIP and JSON limits', async () => {
    const zip = new JSZip().file('plan.json', JSON.stringify(bundle))
    for (let i = 0; i < 2_100; i++) zip.file(`quizzes/${i}.json`, '{}')
    const { inputs } = await readAresUpload([
      new File([await zip.generateAsync({ type: 'arraybuffer' })], 'release.zip'),
    ])
    expect(inputs).toHaveLength(2_101)
    expect((await recogniseFile(inputs[0])).match?.kind).toBe('lesson-plan')
  })

  it('refuses ZIPs over the compressed size or actual directory limits', async () => {
    const oversized = {
      name: 'too-large.zip',
      size: MAX_ARES_MEMORY_ZIP_BYTES + 1,
      arrayBuffer: () => {
        throw new Error('The file should not be read.')
      },
      stream: () => {
        throw new Error('The file should not be read.')
      },
    }
    await expect(readAresUpload([oversized])).rejects.toThrow('256 MB')
    const zip = new JSZip()
    for (let i = 0; i <= MAX_ARES_ZIP_ENTRIES; i++) zip.file(`${i}.json`, '')
    const { inputs } = await readAresUpload([
      new File([await zip.generateAsync({ type: 'arraybuffer' })], 'too-many.zip'),
    ])
    expect(inputs).toHaveLength(1)
    expect(inputs[0].error).toContain(`Too many ZIP entries (max ${MAX_ARES_ZIP_ENTRIES})`)
  })

  it('checks complete staged bytes and removes the copy after import', async () => {
    const zip = new JSZip().file('data.bin', Buffer.alloc(ARES_PART_BYTES, 42))
    const file = new File([await zip.generateAsync({ type: 'arraybuffer' })], 'release.zip')
    const id = await startStagedZip(1, file.name, file.size)
    const first = new File([file.slice(0, ARES_PART_BYTES)], 'part')
    const last = new File([file.slice(ARES_PART_BYTES)], 'part')
    try {
      const check = () => checkTemporaryUpload(1, { stagedZip: id }, async (upload) => upload)
      await expect(appendStagedPart(2, id, 0, first)).rejects.toMatchObject({ status: 404 })
      await expect(appendStagedPart(1, id, 0, last)).rejects.toMatchObject({ status: 400 })
      await expect(appendStagedPart(1, id, ARES_PART_BYTES, first)).rejects.toMatchObject({
        status: 409,
      })
      await expect(check()).rejects.toMatchObject({ status: 409 })
      await appendStagedPart(1, id, 0, first)
      await appendStagedPart(1, id, ARES_PART_BYTES, last)
      const staged = await check()
      expect(staged.digest).toBe((await readAresUpload([file])).digest)
      const imported = await withCheckedUpload(1, id, 'import', async (read) => {
        expect((await read()).digest).toBe(staged.digest)
        return Response.json({})
      })
      expect(imported.ok).toBe(true)
      await expect(
        withCheckedUpload(1, id, 'import', async () => Response.json({})),
      ).rejects.toMatchObject({ status: 409 })
    } finally {
      await cancelAresUpload(1, id).catch((error) => {
        if (error.status !== 404) throw error
      })
    }
  })

  it('keeps paused parts for an hour without activity and removes them immediately on cancel', async () => {
    const file = { name: 'plans.zip', size: ARES_PART_BYTES + 1, lastModified: 123456 }
    const part = new File([new Uint8Array(ARES_PART_BYTES)], 'part')
    const start = async () => {
      const id = await startStagedZip(1, file.name, file.size, file.lastModified)
      await appendStagedPart(1, id, 0, part)
      return id
    }

    const cancelled = await start()
    const cancelledPath = aresUploadDirectory(cancelled)
    expect((await stat(join(cancelledPath, '0'))).size).toBe(ARES_PART_BYTES)
    await cancelAresUpload(1, cancelled)
    await expect(access(cancelledPath)).rejects.toMatchObject({ code: 'ENOENT' })

    const id = await start()
    const now = Date.now()
    const minute = 60_000
    const clock = vi.spyOn(Date, 'now')
    try {
      clock.mockReturnValue(now + expiresAfter - minute)
      expect(stagedZipStatus(1, null, file)).toEqual({
        id,
        name: file.name,
        size: file.size,
        received: ARES_PART_BYTES,
      })
      clock.mockReturnValue(now + expiresAfter + minute)
      expect(stagedZipStatus(1, id, file)?.received).toBe(ARES_PART_BYTES)
      clock.mockReturnValue(now + 2 * expiresAfter + 2 * minute)
      expect(() => stagedZipStatus(1, id, file)).toThrow(expect.objectContaining({ status: 404 }))
      await expect(
        appendStagedPart(1, id, ARES_PART_BYTES, new File(['a'], 'part')),
      ).rejects.toMatchObject({ status: 404 })
      await vi.waitFor(async () => {
        await expect(access(aresUploadDirectory(id))).rejects.toMatchObject({ code: 'ENOENT' })
      })
    } finally {
      clock.mockRestore()
      await cancelAresUpload(1, id).catch((error) => {
        if (error.status !== 404) throw error
      })
    }
  })

  it('sweeps expired leftover directories and preserves recent or active uploads', async () => {
    const expired = aresUploadDirectory(randomUUID())
    const activeId = randomUUID()
    const active = aresUploadDirectory(activeId)
    const recent = aresUploadDirectory(randomUUID())
    const old = new Date(Date.now() - expiresAfter - 1000)
    try {
      for (const directory of [expired, active, recent]) await mkdir(directory, { mode: 0o700 })
      await utimes(expired, old, old)
      await utimes(active, old, old)
      await sweepExpiredAresUploads((id) => id === activeId)
      await expect(access(expired)).rejects.toMatchObject({ code: 'ENOENT' })
      await expect(access(active)).resolves.toBeUndefined()
      await expect(access(recent)).resolves.toBeUndefined()
      // The same sweep on server start has no live uploads.
      await sweepExpiredAresUploads()
      await expect(access(active)).rejects.toMatchObject({ code: 'ENOENT' })
    } finally {
      for (const directory of [expired, active, recent])
        await rm(directory, { recursive: true, force: true })
    }
  })

  it('checks the contents of renamed plans, deck specs, aids and supporting files', async () => {
    const checks = [
      [file('L3.spec.json', JSON.stringify(bundle)), 'lesson-plan'],
      [file('notes.json', JSON.stringify(deck)), 'lesson-deck'],
      [file('revised.json', '{"aids":[]}'), 'teacher-aids'],
      [file('Biology_Cell_Structure_L9_QuickCheck.pdf', '%PDF-1.7'), 'supporting-file'],
    ] as const
    for (const [input, kind] of checks) {
      expect((await recogniseFile(input)).match).toMatchObject({
        kind,
        format: kind === 'lesson-plan' ? bundle.schemaVersion : undefined,
      })
    }
    expect(
      (await recogniseFile(file('Biology_Cell_Structure_L9_QuickCheck.pdf', 'Not a PDF'))).match,
    ).toBeUndefined()
    expect(
      (await recogniseFile(file('L1.spec.json', 'throw new Error("never execute this")'))).match,
    ).toBeUndefined()
  })

  it.each([
    ['an unsupported version', { schemaVersion: '99.0.0' }, /schemaVersion: value "99\.0\.0"/],
    [
      'a missing contract field',
      { SUMMARY_TABLE: undefined },
      /SUMMARY_TABLE: required field missing/,
    ],
    [
      'missing learning outcomes',
      { LESSONS: [{ ...bundle.LESSONS[0], slo: undefined }] },
      /Lesson 1: Specific learning outcomes are missing\./,
    ],
  ])('reports %s in a lesson plan without a manifest', async (_label, changes, reason) => {
    const input = file('notes.json', JSON.stringify({ ...bundle, ...changes }))
    const result = await recogniseFile(input)
    expect(result.match).toBeUndefined()
    expect(result.reason).toMatch(reason)
  })

  it('omits kind-specific errors when unrelated JSON has no manifest', async () => {
    const result = await recogniseFile(file('L1.spec.json', '{}'))
    expect(result.match).toBeUndefined()
    expect(result.reason).toBeUndefined()
  })

  it('checks Word package contents before accepting a document name', async () => {
    const zip = new JSZip()
      .file('[Content_Types].xml', '<Types/>')
      .file('word/document.xml', '<document/>')
    const input = {
      ...file('Biology_Cell_Structure_L9_AnswerKey.docx', ''),
      bytes: await zip.generateAsync({ type: 'nodebuffer' }),
    }
    expect((await recogniseFile(input)).match?.kind).toBe('supporting-file')
    zip.remove('word/document.xml')
    input.bytes = await zip.generateAsync({ type: 'nodebuffer' })
    expect((await recogniseFile(input)).match).toBeUndefined()
  })

  it('uses a manifest kind, validates the declared shape, and never parses an unknown kind', async () => {
    const text = JSON.stringify(deck)
    const zip = new JSZip()
      .file('default.json', text)
      .file('deck.json', text)
      .file('extra.json', text)
      .file('quiz.json', '{broken')
    zip.file(
      'LESSONS.json',
      JSON.stringify({
        format: 1,
        release: { id: 'test-release', date: '2026-12-01' },
        minProgram: '1.08',
        schemaVersion: '1.0.0',
        files: {
          'default.json': { sha256: sha256(text) },
          'deck.json': { sha256: sha256('different bytes'), kind: 'lesson-deck' },
          'quiz.json': { sha256: sha256('{broken'), kind: 'quiz' },
          'missing.json': { sha256: sha256(text), kind: 'lesson-deck' },
        },
      }),
    )
    const { inputs } = await readAresUpload([
      new File([await zip.generateAsync({ type: 'arraybuffer' })], 'with-manifest.zip'),
    ])
    const get = (path: string) => inputs.find((entry) => entry.path === path)!
    const wrongKind = await recogniseFile(get('default.json'))
    expect(wrongKind.match).toBeUndefined()
    expect(wrongKind.reason).toBe('The lesson plan fields are missing.')
    expect((await recogniseFile(get('deck.json'))).match?.kind).toBe('lesson-deck')
    expect(get('deck.json').warnings).toEqual([expect.stringContaining('Looks damaged')])
    expect(get('extra.json').warnings).toEqual([
      'The file is missing from the list in LESSONS.json.',
    ])
    expect(get('LESSONS.json').warnings).toEqual([
      'missing.json. Listed in LESSONS.json but missing from the lesson set.',
    ])
    expect(await recogniseFile(get('quiz.json'))).toEqual({ waiting: 'quiz' })
    expect(get('quiz.json').json).toBeUndefined()
  })

  it('retains a folder root for hints and reads its manifest using relative paths', async () => {
    const source = JSON.stringify(deck)
    const manifest = JSON.stringify({
      format: 1,
      release: { id: 'test-folder', date: '2026-12-01' },
      minProgram: '1.08',
      schemaVersion: '1.0.0',
      files: {
        'SS1.1_Cell_Structure/L9.spec.json': { sha256: sha256(source), kind: 'lesson-deck' },
      },
    })
    const { inputs } = await readAresUpload(
      [new File([manifest], 'LESSONS.json'), new File([source], 'L9.spec.json')],
      ['Biology/LESSONS.json', 'Biology/SS1.1_Cell_Structure/L9.spec.json'],
    )
    expect(inputs).toHaveLength(2)
    expect(inputs[1].declared).toBe('lesson-deck')
    expect(hintsAgree(inputs[1].path, plan, 9)).toBe(true)
  })

  it('reads a presentation named by a standard release manifest', async () => {
    const text = JSON.stringify(deck)
    const zip = new JSZip().file('presentation.json', text).file(
      'LESSONS.json',
      JSON.stringify({
        format: 1,
        release: { id: 'published', date: '2026-12-12' },
        minProgram: '1.0',
        schemaVersion: '1.2.0',
        files: { 'presentation.json': { sha256: sha256(text), kind: 'lesson-deck' } },
      }),
    )
    const { inputs } = await readAresUpload([
      new File([await zip.generateAsync({ type: 'arraybuffer' })], 'published.zip'),
    ])
    const presentation = inputs.find(({ path }) => path === 'presentation.json')!
    expect((await recogniseFile(presentation)).match?.kind).toBe('lesson-deck')
    expect(presentation.warnings).toEqual([])
    expect(presentation.release).toEqual({ id: 'published', date: '2026-12-12' })
  })
})

it.each([
  { scenario: 'two identical copies', copies: 2, conflict: false },
  { scenario: 'three identical copies', copies: 3, conflict: false },
  { scenario: 'one different copy among three', copies: 3, conflict: true },
])('checks shared pictures in a ZIP with $scenario', async ({ copies, conflict }) => {
  const artId = 'shared_pic'
  const png = (background: string) =>
    sharp({ create: { width: 8, height: 8, channels: 3, background } })
      .png()
      .toBuffer()
  const picture = await png('#2e7d32')
  const lastCopy = conflict ? await png('#1565c0') : picture
  const zip = new JSZip()
  const titles = Array.from({ length: copies }, (_, index) => `Shared picture ${index + 1}`)
  for (const [index, title] of titles.entries()) {
    const substrandId = `1.${index + 1}`
    const folder = `SS${substrandId}`
    const lessonPlan = withAresIds(
      {
        ...bundle,
        META: {
          ...bundle.META,
          substrand_id: substrandId,
          substrand_name: title,
          filePrefix: `Biology_Shared_picture_${index + 1}`,
        },
        FINAL_EXPLANATION: null,
      },
      `SHAR0${index}`,
    )
    const spec = {
      ...deck,
      unitId: lessonPlan.META.unitId,
      lessonId: lessonPlan.LESSONS[8].lessonId,
      hero: { ...deck.hero, art_id: artId },
    }
    zip.file(`${folder}/plan.json`, JSON.stringify(lessonPlan))
    zip.file(`${folder}/L9.spec.json`, JSON.stringify(spec))
    zip.file(`${folder}/art/${artId}.png`, index === copies - 1 ? lastCopy : picture)
  }

  const { inputs, digest } = await readAresUpload([
    new File([await zip.generateAsync({ type: 'arraybuffer' })], 'shared.zip'),
  ])
  const req = {
    user: { collection: 'users', roles: ['siteAdmin'] },
    payload: {
      find: async ({ collection }: { collection: string }) => ({
        docs: ['subjects', 'subject-grades'].includes(collection) ? [{ id: 1 }] : [],
      }),
    },
  } as unknown as PayloadRequest
  const choices = { destinations: {}, replaceAll: false, replace: [] }
  const { report } = await checkAresUpload(req, inputs, digest, choices)
  const selected = selectedRows(report.rows, choices)
  const presentations = report.rows.filter(({ kind }) => kind === 'lesson-deck')
  expect(
    presentations.filter(({ id }) => selected.has(id)),
    JSON.stringify(report.rows, null, 2),
  ).toHaveLength(copies)

  const pictures = report.rows.filter(({ kind }) => kind === 'deck-art')
  expect(pictures).toHaveLength(copies)
  const [first, ...duplicates] = pictures
  if (conflict) {
    for (const row of pictures)
      expect(row).toMatchObject({
        status: 'check',
        detail: 'Two different pictures are both called shared_pic. Keep one and upload again.',
      })
  } else {
    expect(first).toMatchObject({ status: 'new', file: 'shared.zip/SS1.1/art/shared_pic.png' })
    expect(first.requires).toEqual(expect.arrayContaining(presentations.map(({ id }) => id)))
    expect(first.sentence).toBe(
      `Picture used in ${titles.map((title, index) => `Biology Grade 10 · 1.${index + 1} ${title}, Lesson 9`).join('; ')}.`,
    )
    for (const row of duplicates)
      expect(row).toMatchObject({
        status: 'info',
        sentence: 'Same picture as …/SS1.1/art/shared_pic.png; uploaded once.',
      })
  }
  expect(pictures.filter(({ id }) => selected.has(id))).toEqual(conflict ? [] : [first])
})

describe('plain-language report rows', () => {
  // Checks a ZIP of these files as a Site administrator. `stored` lists the picture names a
  // presentation already in the app uses.
  async function checkZip(
    files: Record<string, string | Buffer>,
    stored: string[] = [],
    destinations: UploadChoices['destinations'] = {},
  ) {
    const zip = new JSZip()
    for (const [name, content] of Object.entries(files)) zip.file(name, content)
    const { inputs, digest } = await readAresUpload([
      new File([await zip.generateAsync({ type: 'arraybuffer' })], 'pkg.zip'),
    ])
    const req = {
      user: { collection: 'users', roles: ['siteAdmin'] },
      payload: {
        find: async ({ collection, where }: { collection: string; where?: unknown }) => ({
          docs: ['subjects', 'subject-grades'].includes(collection)
            ? [{ id: 1 }]
            : collection === 'supporting-files' &&
                stored.some((name) => JSON.stringify(where).includes(`"equals":"${name}"`))
              ? [{ id: 9 }]
              : [],
        }),
      },
    } as unknown as PayloadRequest
    const choices = { destinations, replaceAll: false, replace: [] }
    const { report } = await checkAresUpload(req, inputs, digest, choices)
    const row = (path: string) => report.rows.find(({ file }) => file === `pkg.zip/${path}`)!
    return { report, row }
  }
  const release = () => pilotV2Release()
  const json = (value: unknown) => JSON.stringify(value)

  it('keeps the release and document notes of a plan in its details, so it can fold', async () => {
    const { plan } = release()
    const text = json({ ...plan, FINAL_EXPLANATION: null })
    const { row } = await checkZip({
      'LESSONS.json': json({
        format: 1,
        release: { id: 'r1', date: '2026-12-01' },
        minProgram: '1.08',
        schemaVersion: '1.2.0',
        files: { 'plan.json': { sha256: sha256(text), kind: 'lesson-plan' } },
      }),
      'plan.json': text,
    })
    expect(row('plan.json')).toMatchObject({ status: 'new', warnings: [] })
    expect(row('plan.json').detail).toMatch(
      /^Added as the Official lesson plan \(version 1\.0\.0\)\. From ARES release r1, dated 2026-12-01\. Technical details: FINAL_EXPLANATION has no sections/,
    )
  })

  it('explains a refused lesson set once, on its list of files', async () => {
    const { plan } = release()
    const { report, row } = await checkZip({
      'LESSONS.json': json({
        format: 2,
        release: { id: 'r2', date: '2026-12-01' },
        minProgram: '1.08',
        schemaVersion: '1.2.0',
        files: {},
      }),
      'plan.json': json(plan),
      'L01.spec.json': json(pilotV2[1].spec),
      'notes.txt': 'notes',
    })
    expect(row('LESSONS.json')).toMatchObject({
      status: 'refused',
      sentence: 'List of the files in this ARES release. The lesson set was not uploaded.',
      detail: expect.stringMatching(
        /^These files are newer than this app\. Ask your technician .* Technical details: set format 2/,
      ),
    })
    const companions = report.rows.filter(({ file }) => file !== 'pkg.zip/LESSONS.json')
    expect(companions).toHaveLength(3)
    for (const companion of companions) {
      expect(companion).toMatchObject({
        status: 'refused',
        sentence:
          "This file comes with a lesson set that couldn't be uploaded (see pkg.zip/LESSONS.json).",
      })
      expect(companion.detail).toBeUndefined()
    }
  })

  it('says where a handout’s presentation is, or that it is missing', async () => {
    const { plan, 1: first } = release()
    const moved = await checkZip({
      'SS2.1/plan.json': json({ ...plan, FINAL_EXPLANATION: null }),
      'SS2.1/slides/L01.spec.json': json(first.spec),
      'SS2.1/handouts/L01.aids.json': json(first.aids),
    })
    expect(moved.row('SS2.1/handouts/L01.aids.json')).toMatchObject({
      status: 'check',
      detail:
        'Its presentation is in another folder (…/SS2.1/slides/L01.spec.json). Put the two files in the same folder and upload again.',
    })
    const alone = await checkZip({ 'L01.aids.json': json(first.aids) })
    expect(alone.row('L01.aids.json')).toMatchObject({
      status: 'check',
      detail:
        "Its presentation isn't in this upload. Upload the two files together, in the same folder.",
    })
  })

  it('pairs handouts with their presentations even when some or all slides are omitted', async () => {
    const { plan, 1: first, 9: ninth } = release()
    const noSlide = { kind: 'blank_task', title: 'Try it', sections: [] }
    const { row } = await checkZip({
      'SS2.1/plan.json': json({ ...plan, FINAL_EXPLANATION: null }),
      'SS2.1/L01.spec.json': json(first.spec),
      'SS2.1/L01.aids.json': json({ aids: [noSlide] }),
      'SS2.1/L09.spec.json': json(ninth.spec),
      'SS2.1/L09.aids.json': json({ ...ninth.aids, aids: [noSlide, ...ninth.aids.aids] }),
    })
    for (const lesson of ['L01', 'L09']) {
      const deck = row(`SS2.1/${lesson}.spec.json`)
      expect(deck.status).toBe('new')
      expect(row(`SS2.1/${lesson}.aids.json`)).toMatchObject({
        kind: 'teacher-aids',
        status: 'new',
        detail: 'Kept with its presentation.',
        requires: [deck.id],
      })
    }
  })

  it.each([
    [[], 'No presentation in this upload or in the app uses this picture.'],
    [
      ['lonely_pic'],
      'A presentation already in the app uses this picture. A picture is added only with its presentation, so upload the two together.',
    ],
  ])(
    'explains a picture without a presentation in the upload (stored: %j)',
    async (stored, detail) => {
      const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
        .png()
        .toBuffer()
      const { row } = await checkZip({ 'art/lonely_pic.png': png }, stored)
      expect(row('art/lonely_pic.png')).toMatchObject({ status: 'check', detail })
    },
  )

  it('names the presentation a picture waits for', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
      .png()
      .toBuffer()
    const { 1: first } = release()
    const [artId] = deckArtIds(first.spec)
    const { row } = await checkZip({
      'SS2.1/L01.spec.json': json(first.spec),
      [`SS2.1/art/${artId}.png`]: png,
    })
    expect(row('SS2.1/L01.spec.json').status).toBe('check')
    expect(row(`SS2.1/art/${artId}.png`)).toMatchObject({
      status: 'check',
      detail: 'Decide on its presentation (pkg.zip/SS2.1/L01.spec.json) first.',
    })
  })

  // Issue 908: the review groups these by type, so every follow-only file is counted with its group.
  it('marks presentations waiting for plans, unreadable ones, the files that follow them and build logs', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
      .png()
      .toBuffer()
    const biology = release()
    const physics = release()
    const other = release()
    const [artId] = deckArtIds(biology[1].spec)
    const plantNutrition = 'pkg/Biology/Grade_10/SS2.1_Plant_Nutrition'
    const cellDivision = 'pkg/Biology/Grade_10/SS1.2_Cell_Division'
    const { report, row } = await checkZip({
      [`${plantNutrition}/L01.spec.json`]: json(biology[1].spec),
      [`${plantNutrition}/L01.aids.json`]: json(biology[1].aids),
      [`${plantNutrition}/L09.spec.json`]: json(biology[9].spec),
      [`${plantNutrition}/L09.aids.json`]: json(biology[9].aids),
      [`${plantNutrition}/art/${artId}.png`]: png,
      [`${plantNutrition}/L01.buildlog.json`]: json({ steps: [] }),
      [`${plantNutrition}/L09.buildlog.json`]: 'not JSON at all',
      'pkg/Physics/SS1.1_Measurement/L01.spec.json': json(physics[1].spec),
      [`${cellDivision}/L09.spec.json`]: '{ "slides": [',
      [`${cellDivision}/L9.aids.json`]: json(other[9].aids),
      [`${cellDivision}/art/lonely_pic.png`]: png,
    })
    expect(row(`${plantNutrition}/L01.spec.json`)).toMatchObject({
      status: 'check',
      waitingForPlan: 'Biology 2.1 Plant Nutrition',
    })
    expect(row('pkg/Physics/SS1.1_Measurement/L01.spec.json').waitingForPlan).toBe(
      'Physics 1.1 Measurement',
    )
    expect(row(`${plantNutrition}/L01.aids.json`).follows).toBe(
      row(`${plantNutrition}/L01.spec.json`).id,
    )
    expect(row(`${plantNutrition}/art/${artId}.png`).follows).toBeDefined()
    expect(row(`${cellDivision}/L09.spec.json`).unreadable).toBe(
      'Biology 1.2 Cell Division, Lesson 9',
    )
    expect(row(`${cellDivision}/art/lonely_pic.png`)).toMatchObject({ orphan: true })
    for (const log of ['L01', 'L09'])
      expect(row(`${plantNutrition}/${log}.buildlog.json`)).toMatchObject({
        status: 'info',
        skipped: 'build-log',
        warnings: [],
      })

    const groups = reviewGroups(report.rows)
    const files = (rows: UploadRow[]) => rows.map(({ file }) => file.replace('pkg.zip/', '')).sort()
    expect(groups.changed).toBeUndefined()
    expect(groups.waiting!.substrands).toEqual([
      { name: 'Biology 2.1 Plant Nutrition', count: 2 },
      { name: 'Physics 1.1 Measurement', count: 1 },
    ])
    expect(files(groups.waiting!.followers)).toEqual([
      `${plantNutrition}/L01.aids.json`,
      `${plantNutrition}/L09.aids.json`,
      `${plantNutrition}/art/${artId}.png`,
    ])
    expect(files(groups.unreadable!.rows)).toEqual([`${cellDivision}/L09.spec.json`])
    expect(files(groups.unreadable!.followers)).toEqual([
      `${cellDivision}/L9.aids.json`,
      `${cellDivision}/art/lonely_pic.png`,
    ])
    expect(groups.unreadable!.followers.find(({ kind }) => kind === 'teacher-aids')?.detail).toBe(
      "Its presentation (…/Grade_10/SS1.2_Cell_Division/L09.spec.json) couldn't be read.",
    )
    expect(files(groups.skipped)).toEqual([
      `${plantNutrition}/L01.buildlog.json`,
      `${plantNutrition}/L09.buildlog.json`,
    ])
    // Nothing is left to list on its own.
    expect(groups.others).toEqual([])
    expect(groups.following.size).toBe(0)
  })

  it('groups all problem types from one mixed upload, including dependencies of a changed presentation', async () => {
    const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
      .png()
      .toBuffer()
    const changed = release()
    const waiting = release()
    const unreadable = release()
    const [changedArtId] = deckArtIds(changed[1].spec)
    const waitingSpec = {
      ...waiting[1].spec,
      hero: { ...waiting[1].spec.hero, art_id: 'waiting_picture' },
    }
    const [waitingArtId] = deckArtIds(waitingSpec)
    const changedFolder = 'pkg/Biology/Grade_10/SS1.1_Cell_Structure'
    const plantNutrition = 'pkg/Biology/Grade_10/SS2.1_Plant_Nutrition'
    const physics = 'pkg/Physics/Grade_10/SS1.1_Measurement'
    const cellDivision = 'pkg/Biology/Grade_10/SS1.2_Cell_Division'
    const { report, row } = await checkZip({
      [`${changedFolder}/L01.spec.json`]: json(changed[1].spec),
      [`${changedFolder}/L01.aids.json`]: json(changed[1].aids),
      [`${changedFolder}/art/${changedArtId}.png`]: png,
      [`${plantNutrition}/L01.spec.json`]: json(waitingSpec),
      [`${plantNutrition}/L01.aids.json`]: json(waiting[1].aids),
      [`${plantNutrition}/art/${waitingArtId}.png`]: png,
      [`${plantNutrition}/L09.spec.json`]: json(waiting[9].spec),
      [`${plantNutrition}/L09.aids.json`]: json(waiting[9].aids),
      [`${plantNutrition}/L01.buildlog.json`]: json({ steps: [] }),
      [`${plantNutrition}/L09.buildlog.json`]: 'not JSON at all',
      [`${physics}/L01.spec.json`]: json(release()[1].spec),
      [`${cellDivision}/L09.spec.json`]: '{ "slides": [',
      [`${cellDivision}/L9.aids.json`]: json(unreadable[9].aids),
      [`${cellDivision}/art/lonely_pic.png`]: png,
      '.DS_Store': 'metadata',
      '__MACOSX/._metadata': 'metadata',
    })

    // The checker has already attached both files to this presentation. Marking the trio changed
    // here isolates the grouping contract without needing a database-backed Official.
    const changedSpec = row(`${changedFolder}/L01.spec.json`)
    changedSpec.status = 'replace'
    delete changedSpec.waitingForPlan
    for (const path of [
      `${changedFolder}/L01.aids.json`,
      `${changedFolder}/art/${changedArtId}.png`,
    ]) {
      const companion = row(path)
      companion.status = 'replace'
      companion.requires = [changedSpec.id]
    }
    expect(row(`${changedFolder}/L01.aids.json`).follows).toBe(
      row(`${changedFolder}/L01.spec.json`).id,
    )
    expect(row(`${changedFolder}/art/${changedArtId}.png`).follows).toBe(
      row(`${changedFolder}/L01.spec.json`).id,
    )
    const groups = reviewGroups(report.rows)
    const files = (rows: UploadRow[]) => rows.map(({ file }) => file.replace('pkg.zip/', '')).sort()

    expect(files(groups.changed!.rows)).toEqual([`${changedFolder}/L01.spec.json`])
    expect(files(groups.changed!.followers)).toEqual([
      `${changedFolder}/L01.aids.json`,
      `${changedFolder}/art/${changedArtId}.png`,
    ])
    expect(groups.waiting!.substrands).toEqual([
      { name: 'Biology 2.1 Plant Nutrition', count: 2 },
      { name: 'Physics 1.1 Measurement', count: 1 },
    ])
    expect(files(groups.waiting!.followers)).toEqual([
      `${plantNutrition}/L01.aids.json`,
      `${plantNutrition}/L09.aids.json`,
      `${plantNutrition}/art/${waitingArtId}.png`,
    ])
    expect(files(groups.unreadable!.rows)).toEqual([`${cellDivision}/L09.spec.json`])
    expect(files(groups.unreadable!.followers)).toEqual([
      `${cellDivision}/L9.aids.json`,
      `${cellDivision}/art/lonely_pic.png`,
    ])
    expect(files(groups.skipped)).toEqual([
      `${plantNutrition}/L01.buildlog.json`,
      `${plantNutrition}/L09.buildlog.json`,
    ])
    expect(groups.others).toEqual([])
    expect(groups.following.size).toBe(0)
  })

  it('keeps separate advice for handouts missing a spec in their own folder and lesson', async () => {
    const biology = 'Biology/SS1.2_Cell_Division'
    const physics = 'Physics/SS1.1_Measurement'
    const { 1: first, 9: ninth } = release()
    const unpaired = [`${biology}/L01.aids.json`, `${physics}/L09.aids.json`]
    const { report, row } = await checkZip({
      [`${biology}/L09.spec.json`]: '{ "slides": [',
      [unpaired[0]]: json(first.aids),
      [unpaired[1]]: json(ninth.aids),
    })

    const groups = reviewGroups(report.rows)
    expect(groups.others).toEqual(unpaired.map(row))
    expect(groups.unreadable?.followers).toEqual([])
    for (const path of unpaired)
      expect(row(path).detail).toBe(
        "Its presentation isn't in this upload. Upload the two files together, in the same folder.",
      )
  })

  it('says a presentation waits for its lesson plan only when no plan here knows it', async () => {
    const { plan, 9: ninth } = release()
    const folder = 'pkg/Biology/Grade_10/SS1.1_Cell_Structure'
    const unknownLesson = json({ ...ninth.spec, lessonId: `ARES-L-${'Q'.repeat(8)}` })
    const otherUnit = json({ ...ninth.spec, unitId: `ARES-U-${'Q'.repeat(8)}` })
    const files = {
      [`${folder}/plan.json`]: json({ ...plan, FINAL_EXPLANATION: null }),
      // The plan here is for this unit, but its lessons don't include this one.
      [`${folder}/L09.spec.json`]: unknownLesson,
      // The plan here has this lesson, under a different unit.
      [`${folder}/L10.spec.json`]: otherUnit,
      // Nothing here knows this one: it waits for its plan.
      'pkg/Physics/SS1.1_Measurement/L01.spec.json': json(pilotV2Release()[1].spec),
    }
    const { report, row } = await checkZip(files)
    for (const path of [`${folder}/L09.spec.json`, `${folder}/L10.spec.json`]) {
      expect(row(path).status, path).toBe('check')
      expect(row(path).waitingForPlan, path).toBeUndefined()
    }
    expect(row('pkg/Physics/SS1.1_Measurement/L01.spec.json').waitingForPlan).toBe(
      'Physics 1.1 Measurement',
    )
    expect(reviewGroups(report.rows).waiting!.rows).toHaveLength(1)

    // A lesson chosen by hand in a plan that lacks the presentation's lesson is not waiting.
    const physics = row('pkg/Physics/SS1.1_Measurement/L01.spec.json')
    // A plan in the upload is offered under the negative of its file's id.
    const planId = -Number(row(`${folder}/plan.json`).id)
    const chosen = await checkZip(files, [], { [physics.id]: { plan: planId, lesson: 1 } })
    const chosenRow = chosen.row('pkg/Physics/SS1.1_Measurement/L01.spec.json')
    expect(chosenRow.status).toBe('check')
    expect(chosenRow.waitingForPlan).toBeUndefined()
    expect(reviewGroups(chosen.report.rows).waiting).toBeUndefined()
  })

  it('tells used ID files from ones with no presentation', async () => {
    const { plan, 1: first, 9: ninth } = release()
    const { row } = await checkZip({
      'SS2.1/plan.json': json({ ...plan, FINAL_EXPLANATION: null }),
      'SS2.1/L01.spec.json': json(first.spec),
      'SS2.1/L01.ids.json': json(first.ids),
      'SS2.1/L09.ids.json': json(ninth.ids),
    })
    expect(row('SS2.1/L01.spec.json').status).toBe('new')
    expect(row('SS2.1/L01.ids.json')).toMatchObject({ status: 'info', idFile: 'used' })
    expect(row('SS2.1/L09.ids.json')).toMatchObject({
      status: 'info',
      idFile: 'unused',
      sentence:
        "ID file. Its presentation is missing from this upload or couldn't be read, so it was not used. It is not kept.",
    })
  })

  it('names a lesson plan format only when it is older than the newest one', async () => {
    const newest = SUPPORTED_SCHEMA_VERSIONS.at(-1)!
    const older = { ...bundle, schemaVersion: '1.0.0' }
    const input = (raw: object) => {
      const bytes = Buffer.from(JSON.stringify(raw))
      return { id: '1', file: 'plan.json', path: 'plan.json', set: '', bytes, warnings: [] }
    }
    expect((await recogniseFile(input(older))).match).toMatchObject({ format: '1.0.0' })
    const r2 = withAresIds({ ...bundle, FINAL_EXPLANATION: null })
    expect((await recogniseFile(input(r2))).match).toMatchObject({ format: '1.2.0' })
    expect(indices.schemaVersion).toBe(newest)
    const current = (await recogniseFile(input(indices))).match
    expect(current?.kind).toBe('lesson-plan')
    expect(current?.format).toBeUndefined()
  })

  it('says which lessons use a picture, grouped by sub-strand', () => {
    const chemistry = { ...plan, id: 2, subject: 'Chemistry', substrandId: '2.1', title: 'Acids' }
    expect(pictureSentence([{ plan, lesson: 3 }])).toBe(
      'Picture used in Biology Grade 10 · 1.1 Cell Structure, Lesson 3.',
    )
    expect(
      pictureSentence([
        { plan: chemistry, lesson: 4 },
        { plan: chemistry, lesson: 3 },
      ]),
    ).toBe('Picture used in Chemistry Grade 10 · 2.1 Acids, Lessons 3 and 4.')
    expect(
      pictureSentence([
        { plan, lesson: 9 },
        { plan: chemistry, lesson: 5 },
        { plan: chemistry, lesson: 2 },
        { plan: chemistry, lesson: 3 },
      ]),
    ).toBe(
      'Picture used in Biology Grade 10 · 1.1 Cell Structure, Lesson 9; Chemistry Grade 10 · 2.1 Acids, Lessons 2, 3 and 5.',
    )
  })

  it.each([
    ['plan.json', 'plan.json'],
    ['pkg.zip/plan.json', 'pkg.zip/plan.json'],
    ['pkg.zip/Biology/L1.spec.json', 'pkg.zip/Biology/L1.spec.json'],
    [
      'pilot.zip/pilot/presentations/Chemistry/SS2.1_Acids_and_Bases/L08.spec.json',
      '…/Chemistry/SS2.1_Acids_and_Bases/L08.spec.json',
    ],
  ])('shortens %s to the last two folders and the name', (path, short) => {
    expect(shortFileName(path)).toBe(short)
  })
})

describe('deck title matching', () => {
  it('finds the same lessons in a batch while normalising each plan and each presentation once', () => {
    const shorter = { ...plan, id: 2, lessons: plan.lessons.slice(1) }
    const reordered = { ...plan, lessons: [...plan.lessons].reverse() }
    const current = { ...plan, lessons: [...plan.lessons] }
    const plans = [shorter, reordered, current]
    const anotherLesson = { ...deck, lesson_title_short: deck.unit_map_titles[0] }
    expect(deckLesson(deck, plan)).toBe(9)
    expect(deckLesson(anotherLesson, plan)).toBe(1)

    const normalize = vi.spyOn(String.prototype, 'normalize')
    try {
      const wrongLength = deckLesson(deck, shorter)
      const first = deckDestinations(deck, plans)
      const next = deckDestinations(anotherLesson, plans)
      const normalizations = normalize.mock.calls.length
      expect(wrongLength).toBeNull()
      expect(first).toEqual([{ plan: current, lesson: 9 }])
      expect(next).toEqual([{ plan: current, lesson: 1 }])
      expect(normalizations).toBe(2 * plan.lessons.length + 2 * (deck.unit_map_titles.length + 1))
    } finally {
      normalize.mockRestore()
    }
  })

  it('matches Mark’s lesson 9 by all 12 titles despite letter case and punctuation', () => {
    expect(deckLesson(deck, plan)).toBe(9)
    const changed = {
      ...deck,
      unit_map_titles: deck.unit_map_titles.map((title) =>
        title.toUpperCase().replace(/[.:-]/g, ''),
      ),
      lesson_title_short: 'SPECIALISED plant cells!',
    }
    expect(deckLesson(changed, plan)).toBe(9)
    expect(hintsAgree('Biology/SS1.1_Cell_Structure/notes.json', plan, 9)).toBe(true)
    expect(hintsAgree('Chemistry/SS1.1_Cell_Structure/L9.spec.json', plan, 9)).toBe(false)
    expect(hintsAgree('Biology/SS1.1_Cell_Structure/L8.spec.json', plan, 9)).toBe(false)
    expect(hintsAgree('other-folder/notes.json', plan, 9)).toBe(false)
  })

  it('distinguishes plans sharing a sub-strand ID and signals when the titles are ambiguous or unmatched', () => {
    const grade11 = {
      ...plan,
      id: 2,
      grade: 11,
      outputDir: 'v2/Grade11/Biology/SS1.1_Cell_Structure',
      lessons: plan.lessons.map((lesson, index) =>
        index === 0 ? { ...lesson, title: 'A different first lesson' } : lesson,
      ),
    }
    expect([plan, grade11].filter((target) => deckLesson(deck, target) !== null)).toEqual([plan])
    expect(hintsAgree('Grade11/Biology/SS1.1_Cell_Structure/L9.spec.json', grade11, 9)).toBe(true)
    expect(hintsAgree('Grade11/Biology/SS1.1_Cell_Structure/L9.spec.json', plan, 9)).toBe(false)
    const both = [plan, { ...grade11, lessons: plan.lessons }]
    expect(both.filter((target) => deckLesson(deck, target) !== null)).toHaveLength(2)
    expect(
      both.filter(
        (target) => deckLesson({ ...deck, unit_map_titles: ['Unrelated'] }, target) !== null,
      ),
    ).toHaveLength(0)
    expect(
      deckLesson({ ...deck, unit_map_titles: [...deck.unit_map_titles].reverse() }, plan),
    ).toBeNull()
  })
})

const ids = { unitId: 'ARES-U-1234ABCD', lessonId: 'ARES-L-1234ABCD' }

it('accepts optional ARES IDs on specs and aids, and validates each supplied value', () => {
  for (const [validate, content] of [
    [deckSpecErrors, deck],
    [deckAidsErrors, { aids: [] }],
  ] as const) {
    expect(validate(content)).toEqual([])
    expect(validate({ ...content, ...ids })).toEqual([])
    expect(
      validate({ ...content, unitId: 'ARES-U-IOUL2026', lessonId: 'ARES-L-UILO2026' }),
    ).toEqual([])
    expect(validate({ ...content, lessonId: ids.lessonId })).toEqual([])
    expect(validate({ ...content, unitId: ids.unitId })).toEqual([])
    for (const unitId of ['ARES-L-1234ABCD', 'ARES-U-1234ABCa', 'ARES-U-1234ABC', null])
      expect(validate({ ...content, unitId })[0]).toMatch(/^unitId:/)
    for (const lessonId of ['ARES-U-1234ABCD', 'ARES-L-1234ABCD9', 'ARES-L-1234-BCD', 42])
      expect(validate({ ...content, lessonId })[0]).toMatch(/^lessonId:/)
  }
})

it('keeps IDs out of presentation import and save content comparisons', () => {
  const aids = { aids: [] }
  const content = { title: deck.lesson_title_short, lessonNumber: 9, artIds: new Set<string>() }
  expect(
    deckImportFingerprint({ ...content, raw: { ...deck, ...ids }, aids: { ...aids, ...ids } }),
  ).toBe(deckImportFingerprint({ ...content, raw: deck, aids }))
  expect(
    comparableDeckContent({
      spec: storeDeckSpec({ ...deck, ...ids }),
      ...storeDeckAids({ ...aids, ...ids }),
    }),
  ).toBe(comparableDeckContent({ spec: storeDeckSpec(deck), ...storeDeckAids(aids) }))
})

it('places a Chemistry presentation with older titles and a different KICD folder number by ID', () => {
  const chemistry = {
    ...plan,
    subject: 'Chemistry',
    substrandId: '3.1',
    title: 'Acids and Bases',
    outputDir: 'Grade10/Chemistry/SS3.1_Acids_and_Bases',
    unitId: ids.unitId,
    lessonIds: [ids.lessonId],
    lessons: [{ number: 1, title: 'Reviewing acids and bases' }],
  }
  const spec = { ...deck, ...ids }
  const path = 'Grade10/Chemistry/SS2.1_Acids_and_Bases/L1.spec.json'
  expect(deckDestinations(spec, [plan, chemistry])).toEqual([{ plan: chemistry, lesson: 1 }])
  expect(deckDestinations({ ...deck, lessonId: ids.lessonId }, [plan, chemistry])).toEqual([
    { plan: chemistry, lesson: 1 },
  ])
  // The lesson ID decides, so a folder that names another sub-strand is not worth a warning.
  expect(deckPlacementWarnings(path, spec, chemistry, 1)).toEqual([])
  // The file name still is, and so are titles that fit another lesson.
  expect(deckPlacementWarnings(path.replace('L1.', 'L3.'), spec, chemistry, 1)).toEqual([
    'The file name says Lesson 3. Placed by lesson ID on Chemistry Grade 10 · 3.1 Acids and Bases · Lesson 1, Reviewing acids and bases.',
  ])
  expect(deckDestinations({ ...spec, unitId: 'ARES-U-DIFFER01' }, [plan, chemistry])).toEqual([])
  expect(deckDestinations({ ...spec, lessonId: 'ARES-L-DIFFER01' }, [plan, chemistry])).toEqual([])
  expect(deckDestinations(spec, [plan])).toEqual([{ plan, lesson: 9 }])
  expect(deckDestinations(deck, [plan, chemistry])).toEqual([{ plan, lesson: 9 }])
})

it('does not warn about pilot titles when placement uses lesson ID, and keeps the title fallback warning', () => {
  const pilot = pilotV2Plan()
  const destination: PlanDestination = {
    ...plan,
    unitId: pilot.META.unitId,
    lessonIds: pilot.LESSONS.map(({ lessonId }) => lessonId),
    lessons: pilot.LESSONS.map(({ number, title }) => ({ number, title })),
    outputDir: pilot.META.outputDir,
    substrandId: pilot.META.substrand_id,
    title: pilot.META.substrand_name,
  }
  const spec = pilotV2[1].spec as Record<string, unknown>
  const id = spec.lessonId
  expect(
    deckPlacementWarnings('Biology/SS2.1_Plant_Nutrition/L1.spec.json', spec, destination, 1),
  ).not.toContainEqual(expect.stringContaining('titles or lesson order differ'))
  const withoutId = { ...spec }
  delete withoutId.lessonId
  delete withoutId.unitId
  expect(
    deckPlacementWarnings(
      'Biology/SS2.1_Plant_Nutrition/L1.spec.json',
      withoutId,
      { ...destination, lessonIds: undefined },
      1,
    ),
  ).toContainEqual(expect.stringContaining('titles or lesson order differ'))
  expect(id).toBe(destination.lessonIds?.[0])
})

it('uses IDs to pair aids in the original presentation upload and checks sidecars', async () => {
  const spec = { ...deck, ...ids }
  const aids = { ...ids, aids: [] }
  const files = [
    new File([JSON.stringify(spec)], 'L9.spec.json'),
    new File([JSON.stringify(aids)], 'L4.aids.json'),
    new File([JSON.stringify(ids)], 'L09.ids.json'),
    new File(['{}'], 'L9.layout.json'),
  ]
  const input = await readDeckUpload(files, 4)
  expect(input.specs[0]).toMatchObject({ raw: spec, aids })
  const badIds = new File([JSON.stringify({ ...ids, unitId: 'ARES-U-DIFFER01' })], 'L09.ids.json')
  await expect(readDeckUpload([files[0], badIds])).rejects.toThrow('IDs disagree')
})

it.each([
  ['acids.json', 1, 'L01.ids.json'],
  ['bases.json', 12, 'L12.ids.json'],
] as const)(
  'checks the IDs file for a loose upload of %s into lesson %d',
  async (name, number, sidecar) => {
    const raw = { ...deck, ...ids }
    const spec = new File([JSON.stringify(raw)], name)
    const good = new File([JSON.stringify(ids)], sidecar)
    const bad = new File([JSON.stringify({ ...ids, lessonId: 'ARES-L-DIFFER01' })], sidecar)
    await expect(readDeckUpload([spec, good], number)).resolves.toMatchObject({ specs: [{ raw }] })
    await expect(readDeckUpload([spec, bad], number)).rejects.toThrow('IDs disagree')
  },
)

it('requires separate consent for person-saved versions and skips their dependent files', () => {
  const rows = [
    { id: '1', status: 'new', file: 'new.json' },
    { id: '2', status: 'replace', file: 'imported.json' },
    { id: '3', status: 'replace', individual: true, file: 'saved.json' },
    { id: '4', status: 'new', requires: ['3'], file: 'aids.json' },
  ].map((row) => ({ sentence: '', ...row })) as UploadRow[]
  expect([...selectedRows(rows, { destinations: {}, replaceAll: true, replace: [] })]).toEqual([
    '1',
    '2',
  ])
  expect([
    ...selectedRows(rows, { destinations: {}, replaceAll: false, replace: ['3', '2'] }),
  ]).toEqual(['1', '3', '4'])
})
