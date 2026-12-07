import JSZip from 'jszip'

export type DeckDifference = {
  part: string
  kind: 'missing-in-a' | 'missing-in-b' | 'content'
  slide?: number
}

export type DeckComparison = { same: boolean; differences: DeckDifference[] }

const CORE = 'docProps/core.xml'
// The build time exactly as PptxGenJS writes it (the form normaliseOfficeZip in ./index.ts also
// rewrites). Only the value inside this markup is ignored; any other form of the element is
// compared byte for byte. Comments, CDATA sections and processing instructions are matched first
// and kept, so stamp-shaped text inside them is still compared.
const BUILD_STAMP =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|(<dcterms:(created|modified) xsi:type="dcterms:W3CDTF">)[^<]*(<\/dcterms:\2>)/g
const SLIDE_PART = /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)(\d+)\.xml$/

type Codec = { decode: (bytes: Buffer) => string; encode: (text: string) => Buffer }
// Latin-1 maps every byte to one character and back, so UTF-8 (or any 8-bit encoding) round-trips
// exactly, and the ASCII markup the pattern looks for reads the same.
const BYTES: Codec = {
  decode: (bytes) => bytes.toString('latin1'),
  encode: (text) => Buffer.from(text, 'latin1'),
}
const UTF16LE: Codec = {
  decode: (bytes) => bytes.toString('utf16le'),
  encode: (text) => Buffer.from(text, 'utf16le'),
}
const UTF16BE: Codec = {
  decode: (bytes) => Buffer.from(bytes).swap16().toString('utf16le'),
  encode: (text) => Buffer.from(text, 'utf16le').swap16(),
}

/** UTF-16 is recognised by its byte-order mark or by `<` as its first character (XML 1.0 F.1). */
function codecOf(bytes: Buffer): Codec {
  const [first, second] = bytes
  if ((first === 0xff && second === 0xfe) || (first === 0x3c && second === 0x00)) return UTF16LE
  if ((first === 0xfe && second === 0xff) || (first === 0x00 && second === 0x3c)) return UTF16BE
  return BYTES
}

function withoutBuildStamp(bytes: Buffer): Buffer {
  const codec = codecOf(bytes)
  // UTF-16 needs whole code units. A part that does not decode back to exactly its own bytes is
  // compared as it is, so no byte is ever dropped from the comparison.
  if (codec !== BYTES && bytes.length % 2) return bytes
  const text = codec.decode(bytes)
  if (!codec.encode(text).equals(bytes)) return bytes
  return codec.encode(
    text.replace(BUILD_STAMP, (match, open?: string, _name?: string, close?: string) =>
      open ? open + close : match,
    ),
  )
}

async function partContents(pptx: Buffer, label: string): Promise<Map<string, Buffer>> {
  const zip = await JSZip.loadAsync(pptx).catch((error: Error) => {
    throw new Error(`deck ${label} is not a PPTX (ZIP) file: ${error.message}`)
  })
  const parts = new Map<string, Buffer>()
  for (const file of Object.values(zip.files)) {
    if (file.dir) continue
    const bytes = Buffer.from(await file.async('uint8array'))
    parts.set(file.name, file.name === CORE ? withoutBuildStamp(bytes) : bytes)
  }
  return parts
}

/**
 * Compare two PPTX files by the uncompressed content of every part JSZip reads from them.
 * Compression, entry order, ZIP entry dates and the PptxGenJS build time in docProps/core.xml are
 * ignored; everything else must match. Throws only when JSZip cannot read a file.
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
