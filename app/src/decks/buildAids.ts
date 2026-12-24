import { execFile } from 'node:child_process'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'

import '../generator/attributionEnvironment'
import type { AresDataObject } from '../generator'
import { addPdfIdentity, DOC_PROPS_VERSION } from '../generator/pdfIdentity'
import type { DeckDocuments } from './spec'

const require = createRequire(import.meta.url)
const { normaliseOfficeZip } = require('../generator/vendor/lib/normalise.js') as {
  normaliseOfficeZip: (docx: Buffer) => Promise<Buffer>
}
const run = promisify(execFile)

export async function buildAidsZip(
  spec: object,
  data: AresDataObject,
  lessonNumber: number,
  aids: object,
  /**
   * Written as the dates of the ZIP's entries, so the same inputs give the same bytes. build_aids.js
   * stamps its own documents with one fixed date (`lib/normalise.js`, issue 712).
   */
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
        // Without ATTRIBUTION_YAML the builder would read upstream's copy, whose year is not fixed.
        env: {
          NODE_ENV: process.env.NODE_ENV,
          ATTRIBUTION_YAML: process.env.ATTRIBUTION_YAML,
        },
      },
    )

    const out = join(dir, 'out')
    const zip = new JSZip()
    for (const name of (await readdir(out)).sort()) {
      // The credits links in the footer have random ids; name them as the lesson-plan files do.
      const bytes = await normaliseOfficeZip(await readFile(join(out, name)))
      zip.file(name, bytes, { date: timestamp })
    }
    if (referenceFiguresPdf) {
      const dated = await stampPdf(referenceFiguresPdf, timestamp)
      const documentId = (spec as { documents?: DeckDocuments }).documents?.ReferenceFigures
      const pdf = documentId
        ? await addPdfIdentity(dated, referenceFiguresIdentity(documentId, data, lessonNumber))
        : dated
      zip.file('ReferenceFigures.pdf', pdf, { date: timestamp })
    }
    return await zip.generateAsync({ type: 'nodebuffer' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The properties ARES writes into its own files (issue 1201). A built deck's plan has both IDs. */
function referenceFiguresIdentity(documentId: string, data: AresDataObject, lessonNumber: number) {
  const { unitId } = data.META as { unitId: string }
  const lessons = data.LESSONS as { number: number; lessonId: string }[]
  const { lessonId } = lessons.find(({ number }) => number === lessonNumber)!
  return {
    documentId,
    kind: 'ReferenceFigures',
    unitId,
    lessonId,
    docPropsVersion: DOC_PROPS_VERSION,
  }
}

/** pdf-lib records when a PDF was made; replace both dates so the bytes depend only on `timestamp`. */
async function stampPdf(bytes: Buffer, timestamp: Date): Promise<Buffer> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
  pdf.setCreationDate(timestamp)
  pdf.setModificationDate(timestamp)
  return Buffer.from(await pdf.save())
}
