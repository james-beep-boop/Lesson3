import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PayloadRequest } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'

import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import type { PlanDestination, UploadInput } from '../../src/ingest/aresUpload/types'
import { checkSupportingFiles } from '../../src/ingest/importSupportingFiles'
import { sha256 } from '../../src/ingest/lessonManifest'
import { parseSupportingFileName } from '../../src/ingest/supportingFileNames'
import type { SupportingFile } from '../../src/payload-types'

const plan: PlanDestination = {
  id: 1,
  official: 2,
  subjectGrade: 3,
  subject: 'Biology',
  grade: 10,
  title: 'Cells',
  substrandId: '1.1',
  prefix: 'Biology_Cells',
  outputDir: '',
  lessons: [{ number: 1, title: 'Cells' }],
}

let directory: string
let png: Buffer
const pdf = Buffer.from('%PDF-1.7')

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'ares-stored-files-'))
  png = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#000' } })
    .png()
    .toBuffer()
  await writeFile(join(directory, 'legacy.png'), png)
  await writeFile(join(directory, 'legacy.pdf'), pdf)
})

afterAll(async () => {
  await rm(directory, { recursive: true, force: true })
})

function request(row: Partial<SupportingFile>) {
  const find = vi.fn(async () => ({ docs: [{ id: 4, ...row }] }))
  const req = {
    user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
    payload: {
      secret: 'stored-files-test',
      find,
      findByID: async () => ({ officialVersion: null }),
      collections: {
        'supporting-files': { config: { upload: { staticDir: directory } } },
      },
    },
  } as unknown as PayloadRequest
  return { req, find }
}

it.each([
  { source: 'indexed', filename: 'missing.png', fingerprint: true, status: 'unchanged' },
  { source: 'direct', filename: 'missing.png', fingerprint: true, status: 'unchanged' },
  { source: 'indexed', filename: 'legacy.png', fingerprint: false, status: 'unchanged' },
  { source: 'direct', filename: 'legacy.png', fingerprint: false, status: 'unchanged' },
  { source: 'indexed', filename: 'missing.png', fingerprint: false, status: 'replace' },
  { source: 'indexed', filename: '../legacy.png', fingerprint: true, status: 'replace' },
])(
  'checks a $source picture against $filename with fingerprint $fingerprint',
  async ({ source, filename, fingerprint, status }) => {
    const hash = sha256(png)
    const { req, find } = request({ filename, contentHash: fingerprint ? `sha256:${hash}` : null })
    const path = 'cells.png'
    const input: UploadInput = {
      id: '1',
      file: path,
      path,
      set: 'batch',
      bytes: source === 'direct' ? png : Buffer.alloc(0),
      picture:
        source === 'indexed'
          ? { name: path, mimetype: 'image/png', size: png.length, hash, read: vi.fn() }
          : undefined,
      declared: 'deck-art',
      warnings: [],
    }
    const { report } = await checkAresUpload(
      req,
      [input],
      hash,
      { destinations: {}, replace: [] },
      {
        setup: {
          matches: () => {},
          pictureUses: new Map([['cells', [{ plan, lesson: 1, waiting: false }]]]),
        },
      },
    )
    expect(report.rows[0]).toMatchObject({ status })
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'supporting-files',
        select: { filename: true, contentHash: true },
      }),
    )
  },
)

it.each([
  { filename: 'missing.pdf', fingerprint: true, status: 'alreadyHere' },
  { filename: 'legacy.pdf', fingerprint: false, status: 'alreadyHere' },
  { filename: 'missing.pdf', fingerprint: false, status: 'matched' },
])(
  'checks a document against $filename with fingerprint $fingerprint',
  async ({ filename, fingerprint, status }) => {
    const hash = sha256(pdf)
    const file = 'Biology_Cells_L1_StudentMaterials.pdf'
    const name = parseSupportingFileName(file)!
    const { req, find } = request({
      filename,
      contentHash: fingerprint ? `sha256:${hash}` : null,
      filesize: pdf.length,
      lessonPlan: plan.id,
      lessonNumber: 1,
      kind: name.kind,
    })
    const { rows } = await checkSupportingFiles([{ file, name, bytes: pdf, hash }], req, () => ({
      target: plan,
      lessonNumber: 1,
    }))
    expect(rows[0]).toMatchObject({ status })
    expect(find).toHaveBeenCalledWith(
      expect.objectContaining({
        collection: 'supporting-files',
        select: expect.objectContaining({ contentHash: true }),
      }),
    )
  },
)
