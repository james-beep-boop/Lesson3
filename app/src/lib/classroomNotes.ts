/**
 * A teacher's own speaker notes beside the Official presentation (issue 1093; contract
 * `docs/CLASSROOM-MANAGER-API.md` §6). The notes are read back from the PowerPoint the builder made,
 * never composed again here, so they are the words that file shows.
 */
import JSZip from 'jszip'

import { compareVersionOrder } from './semver'

type BuiltSlide = {
  /** The slide's page in the PDF, which leaves out hidden slides; null for a hidden slide. */
  pdfPage: number | null
  notes: string
}

/** The notes body as `build_deck.js` (`withNotes`) writes it: one paragraph for each line. */
const NOTES_BODY = /<p:ph[^>]*type="body"[^>]*\/>[\s\S]*?<p:txBody>([\s\S]*?)<\/p:txBody>/

const plainText = (xml: string) =>
  xml.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')

function notesText(xml: string): string {
  const body = NOTES_BODY.exec(xml)?.[1]
  if (body === undefined)
    throw new Error('Could not read the speaker notes of a built presentation.')
  return [...body.matchAll(/<a:p>([\s\S]*?)<\/a:p>/g)]
    .map(([, line]) =>
      [...line!.matchAll(/<a:t>([^<]*)<\/a:t>/g)].map(([, text]) => plainText(text!)).join(''),
    )
    .join('\n')
}

/** Every slide of a PowerPoint made by our builder, in order. */
export async function readBuiltSlides(pptx: Buffer): Promise<BuiltSlide[]> {
  const zip = await JSZip.loadAsync(pptx)
  const read = (path: string) => {
    const part = zip.file(path)
    if (!part) throw new Error(`${path} is missing from a built presentation.`)
    return part.async('string')
  }
  const count = zip.file(/^ppt\/slides\/slide\d+\.xml$/).length
  const slides = await Promise.all(
    Array.from({ length: count }, async (_, index) => {
      const [slide, notes] = await Promise.all([
        read(`ppt/slides/slide${index + 1}.xml`),
        read(`ppt/notesSlides/notesSlide${index + 1}.xml`),
      ])
      return { hidden: /<p:sld [^>]*show="0"/.test(slide), notes: notesText(notes) }
    }),
  )
  let pages = 0
  return slides.map(({ hidden, notes }) => ({ pdfPage: hidden ? null : ++pages, notes }))
}

type BuiltVersion = {
  version: { semver: string; round?: number | null }
  slides: BuiltSlide[]
}

/**
 * The favorite's notes at the Official deck's positions, by slide order: nobody can add, remove or
 * reorder slides. If a new ARES release did change the number of slides, every note is still
 * returned, marked as written for an older version, and a slide the Official deck does not have
 * gets no PDF page.
 */
export function notesBesideOfficial(official: BuiltVersion, favorite: BuiltVersion) {
  return {
    officialVersion: official.version.semver,
    favoriteVersion: favorite.version.semver,
    // The same rule as the "newer Official version" notice (`NewerOfficialPresentationNotice`).
    writtenForOlderVersion:
      compareVersionOrder(official.version, favorite.version) > 0 ||
      official.slides.length !== favorite.slides.length,
    slides: favorite.slides.map(({ notes }, index) => ({
      slide: index + 1,
      pdfPage: official.slides[index]?.pdfPage ?? null,
      notes,
    })),
  }
}
