import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'

import type { AresDataObject } from '../generator'
import { normaliseOfficeZip } from '.'

const run = promisify(execFile)

export async function buildAidsZip(
  spec: object,
  data: AresDataObject,
  lessonNumber: number,
  aids: object,
  /** Written as the dates in the ZIP and its documents, so the same inputs give the same bytes. */
  timestamp: Date,
  referenceFiguresPdf?: Buffer | null,
): Promise<Buffer> {
  const script = join(process.cwd(), 'src/decks/vendor/generators/presentations/build_aids.js')
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-aids-'))
  try {
    await writeFile(join(dir, 'data.json'), JSON.stringify(data))
    await writeFile(join(dir, 'spec.json'), JSON.stringify(spec))
    await writeFile(join(dir, 'aids.json'), JSON.stringify(aids))
    await run(
      process.execPath,
      [script, 'data.json', String(lessonNumber), 'spec.json', 'aids.json', 'out'],
      {
        cwd: dir,
        // In dev, NODE_OPTIONS preloads a file relative to the app root.
        env: { NODE_ENV: process.env.NODE_ENV },
      },
    )

    const out = join(dir, 'out')
    const zip = new JSZip()
    for (const name of (await readdir(out)).sort()) {
      const bytes = await readFile(join(out, name))
      zip.file(name, name.endsWith('.docx') ? await normaliseOfficeZip(bytes, timestamp) : bytes, {
        date: timestamp,
      })
    }
    if (referenceFiguresPdf) {
      zip.file('ReferenceFigures.pdf', await stampPdf(referenceFiguresPdf, timestamp), {
        date: timestamp,
      })
    }
    return await zip.generateAsync({ type: 'nodebuffer' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** pdf-lib records when a PDF was made; replace both dates so the bytes depend only on `timestamp`. */
async function stampPdf(bytes: Buffer, timestamp: Date): Promise<Buffer> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
  pdf.setCreationDate(timestamp)
  pdf.setModificationDate(timestamp)
  return Buffer.from(await pdf.save())
}
