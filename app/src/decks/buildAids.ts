import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'

import '../generator/attributionEnvironment'
import type { AresDataObject } from '../generator'
import { withoutBrokenCharacters } from '../lib/brokenCharacters'
import { addPdfIdentity, DOC_PROPS_VERSION } from '../generator/pdfIdentity'
import { runBuilder } from './runner/runBuilder'
import type { DeckDocuments } from './spec'

type LessonIds = { unitId?: string; lessonId?: string }

export class HandoutDrawingError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause })
    this.name = 'HandoutDrawingError'
  }
}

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
  const script = join(process.cwd(), 'src/decks/runner/buildAids.ts')
  // The builder reads the unit and lesson IDs it writes into the files from the spec and the aids,
  // which may leave them out. The lesson plan fills them in; an older plan without IDs has none, so
  // then the aids' own do. Files that name different lessons still stop the builder.
  const { unitId, lessonId } = { ...aids, ...planIds(data, lessonNumber), ...spec } as LessonIds
  // ARES's Teacher Notes always print a slide label for each handout. Fill in a label for
  // printing only, leaving the uploaded handout and its stored fields as supplied.
  const handouts = (aids as { aids: { slide?: string }[] }).aids.map((handout) =>
    handout.slide?.trim() ? handout : { ...handout, slide: 'No slide listed' },
  )
  const dir = await mkdtemp(join(tmpdir(), 'lesson3-aids-'))
  try {
    const inputs = {
      'data.json': data,
      'spec.json': { ...spec, unitId, lessonId },
      'aids.json': { unitId, lessonId, ...aids, aids: handouts },
    }
    for (const [name, input] of Object.entries(inputs))
      await writeFile(join(dir, name), JSON.stringify(withoutBrokenCharacters(input)))
    try {
      await runBuilder(
        script,
        ['data.json', String(lessonNumber), 'spec.json', 'aids.json', 'out'],
        dir,
        { timeout: 5 * 60_000, killSignal: 'SIGKILL', env: { HOME: homedir() } },
      )
    } catch (cause) {
      const message = await readFile(join(dir, 'figure-error.txt'), 'utf8').catch(() => null)
      if (message) throw new HandoutDrawingError(message, cause)
      throw cause
    }

    const out = join(dir, 'out')
    const zip = new JSZip()
    for (const name of (await readdir(out)).sort()) {
      zip.file(name, await readFile(join(out, name)), { date: timestamp })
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
