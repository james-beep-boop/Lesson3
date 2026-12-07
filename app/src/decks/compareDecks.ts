import JSZip from 'jszip'

export type DeckDifference = {
  part: string
  kind: 'missing-in-a' | 'missing-in-b' | 'content'
  slide?: number
}

export type DeckComparison = { same: boolean; differences: DeckDifference[] }

const CORE = 'docProps/core.xml'
// PptxGenJS writes the build time here. Only these two values are ignored; the tags stay compared.
const BUILD_STAMP = /(<dcterms:(created|modified)\b[^>]*>)[^<]*(<\/dcterms:\2>)/g
const SLIDE_PART = /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)(\d+)\.xml$/

async function partContents(pptx: Buffer, label: string): Promise<Map<string, Buffer>> {
  const zip = await JSZip.loadAsync(pptx).catch((error: Error) => {
    throw new Error(`deck ${label} is not a PPTX (ZIP) file: ${error.message}`)
  })
  const parts = new Map<string, Buffer>()
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue
    let bytes = Buffer.from(await file.async('uint8array'))
    if (file.name === CORE) bytes = Buffer.from(bytes.toString('utf8').replace(BUILD_STAMP, '$1$3'))
    parts.set(file.name, bytes)
  }
  return parts
}

/**
 * Compare two PPTX files by the uncompressed content of every part. Compression, entry order, ZIP
 * entry dates and the build time in docProps/core.xml are ignored; everything else must match.
 */
export async function compareDecks(a: Buffer, b: Buffer): Promise<DeckComparison> {
  const [partsA, partsB] = await Promise.all([partContents(a, 'A'), partContents(b, 'B')])
  const names = [...new Set([...partsA.keys(), ...partsB.keys()])].sort((x, y) =>
    x.localeCompare(y, 'en', { numeric: true }),
  )
  const differences: DeckDifference[] = []
  for (const part of names) {
    const bytesA = partsA.get(part)
    const bytesB = partsB.get(part)
    const kind = !bytesA ? 'missing-in-a' : !bytesB ? 'missing-in-b' : 'content'
    if (kind === 'content' && bytesA!.equals(bytesB!)) continue
    const slide = SLIDE_PART.exec(part)?.[1]
    differences.push(slide ? { part, kind, slide: Number(slide) } : { part, kind })
  }
  return { same: differences.length === 0, differences }
}
