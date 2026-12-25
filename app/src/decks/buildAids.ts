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

type LessonIds = { unitId?: string; lessonId?: string }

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
  // The builder reads the unit and lesson IDs it writes into the files from the spec and the aids,
  // which may leave them out. The lesson plan fills them in; an older plan without IDs has none, so
  // then the aids' own do. Files that name different lessons still stop the builder.
  const { unitId, lessonId } = { ...aids, ...planIds(data, lessonNumber), ...spec } as LessonIds
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-aids-'))
  try {
    await writeFile(join(dir, 'data.json'), JSON.stringify(data))
    await writeFile(join(dir, 'spec.json'), JSON.stringify({ ...spec, unitId, lessonId }))
    await writeFile(join(dir, 'aids.json'), JSON.stringify({ unitId, lessonId, ...aids }))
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
      // The builder fixes the dates and link ids itself, but zips for UNIX. ⚑ Zip again as before
      // issue 1212, so a file without document IDs keeps the same bytes.
      const bytes = await normaliseOfficeZip(await readFile(join(out, name)))
      zip.file(name, bytes, { date: timestamp })
    }
    if (referenceFiguresPdf) {
      const dated = await stampPdf(referenceFiguresPdf, timestamp)
      const documentId = (spec as { documents?: DeckDocuments }).documents?.ReferenceFigures
      const pdf = documentId
        ? await addPdfIdentity(dated, {
            documentId,
            kind: 'ReferenceFigures',
            // A deck with figures was built, so its lesson plan has both IDs.
            unitId: unitId!,
            lessonId: lessonId!,
            docPropsVersion: DOC_PROPS_VERSION,
          })
        : dated
      zip.file('ReferenceFigures.pdf', pdf, { date: timestamp })
    }
    return await zip.generateAsync({ type: 'nodebuffer' })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

/** The lesson's IDs in the lesson plan; a plan from before contract 1.2.0 has none. */
function planIds(data: AresDataObject, lessonNumber: number): LessonIds {
  const { unitId } = data.META as LessonIds
  const lessons = data.LESSONS as ({ number: number } & LessonIds)[]
  const lessonId = lessons.find(({ number }) => number === lessonNumber)?.lessonId
  return { ...(unitId ? { unitId } : {}), ...(lessonId ? { lessonId } : {}) }
}

/** pdf-lib records when a PDF was made; replace both dates so the bytes depend only on `timestamp`. */
async function stampPdf(bytes: Buffer, timestamp: Date): Promise<Buffer> {
  const pdf = await PDFDocument.load(bytes, { updateMetadata: false })
  pdf.setCreationDate(timestamp)
  pdf.setModificationDate(timestamp)
  return Buffer.from(await pdf.save())
}
