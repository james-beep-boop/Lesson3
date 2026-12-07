import JSZip from 'jszip'

import { window } from '../lib/domWindow'

export type DeckDifference = {
  part: string
  kind: 'missing-in-a' | 'missing-in-b' | 'content'
  slide?: number
}

export type DeckComparison = { same: boolean; differences: DeckDifference[] }

const CORE = 'docProps/core.xml'
// Every PowerPoint package has these two parts, with these root elements. Any other ZIP is refused
// rather than compared.
const REQUIRED_PARTS = { '[Content_Types].xml': 'Types', 'ppt/presentation.xml': 'presentation' }
const XML_PART = /\.(?:xml|rels)$/
// PptxGenJS writes the build time as the text of these two elements. Only that text is ignored.
// Comments, CDATA sections and processing instructions are matched first and kept, so markup
// that merely looks like a stamp inside them is still compared. Attribute values may hold `>`.
const BUILD_STAMP =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>|(<dcterms:(created|modified)\b(?:[^>"']|"[^"]*"|'[^']*')*>)[^<]*(<\/dcterms:\2\s*>)/g
const SLIDE_PART = /^ppt\/(?:slides\/slide|notesSlides\/notesSlide)(\d+)\.xml$/

type Codec = {
  label: 'utf-8' | 'utf-16le' | 'utf-16be'
  decode: (bytes: Buffer) => string
  encode: (text: string) => Buffer
}
// Latin-1 maps every byte to one character and back, so UTF-8 (or any 8-bit encoding) round-trips
// exactly, and the ASCII markup the pattern looks for reads the same.
const BYTES: Codec = {
  label: 'utf-8',
  decode: (bytes) => bytes.toString('latin1'),
  encode: (text) => Buffer.from(text, 'latin1'),
}
const UTF16LE: Codec = {
  label: 'utf-16le',
  decode: (bytes) => bytes.toString('utf16le'),
  encode: (text) => Buffer.from(text, 'utf16le'),
}
const UTF16BE: Codec = {
  label: 'utf-16be',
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

function withoutBuildStamp(bytes: Buffer, label: string): Buffer {
  const codec = codecOf(bytes)
  const text = codec.decode(bytes)
  // Never let a decoding quirk (an odd byte count, say) hide bytes from the comparison.
  if (!codec.encode(text).equals(bytes)) {
    throw new Error(`deck ${label}: ${CORE} could not be read exactly in its own encoding`)
  }
  return codec.encode(
    text.replace(BUILD_STAMP, (match, open?: string, _name?: string, close?: string) =>
      open ? open + close : match,
    ),
  )
}

/** The XML root element of a part, or an error when its bytes are not well-formed XML. */
function rootElement(bytes: Buffer, part: string, label: string): string {
  let text: string
  try {
    text = new TextDecoder(codecOf(bytes).label, { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`deck ${label}: ${part} is not valid UTF-8 or UTF-16 text`)
  }
  const document = new window.DOMParser().parseFromString(text, 'application/xml')
  if (document.getElementsByTagName('parsererror').length || !document.documentElement) {
    throw new Error(`deck ${label}: ${part} is not well-formed XML`)
  }
  return document.documentElement.localName
}

async function partContents(pptx: Buffer, label: string): Promise<Map<string, Buffer>> {
  // checkCRC32 makes a damaged entry fail here instead of comparing as if it were intact.
  // createFolders: false keeps zip.files to the entries actually in the archive.
  const zip = await JSZip.loadAsync(pptx, { checkCRC32: true, createFolders: false }).catch(
    (error: Error) => {
      throw new Error(`deck ${label} is not a PPTX (ZIP) file: ${error.message}`)
    },
  )
  // JSZip keys entries by a cleaned-up name, so `a//b`, `a/./b` or a repeated name would silently
  // replace another entry. Refuse any archive where that happened: compare the central directory's
  // entry count, and each entry's name as stored.
  const files = Object.values(zip.files)
  const recorded = pptx.readUInt16LE(pptx.lastIndexOf('PK\x05\x06') + 10)
  const renamed = files.find(
    (file) => file.unsafeOriginalName !== undefined && file.unsafeOriginalName !== file.name,
  )
  if (recorded !== files.length || renamed) {
    throw new Error(
      `deck ${label} has entries with repeated or ambiguous names` +
        (renamed ? ` (${renamed.unsafeOriginalName})` : ''),
    )
  }
  const parts = new Map<string, Buffer>()
  for (const file of files) {
    if (file.dir) continue
    const bytes = Buffer.from(await file.async('uint8array'))
    // A part that cannot be read as XML (empty, cut short, garbled) makes the file bad, not "same".
    if (XML_PART.test(file.name)) {
      const root = rootElement(bytes, file.name, label)
      const expected = REQUIRED_PARTS[file.name as keyof typeof REQUIRED_PARTS]
      if (expected && root !== expected) {
        throw new Error(`deck ${label}: ${file.name} is not a ${expected} part (root <${root}>)`)
      }
    }
    parts.set(file.name, file.name === CORE ? withoutBuildStamp(bytes, label) : bytes)
  }
  const missing = Object.keys(REQUIRED_PARTS).filter((name) => !parts.has(name))
  if (missing.length) {
    throw new Error(`deck ${label} is not a PowerPoint file: no ${missing.join(' or ')}`)
  }
  return parts
}

/**
 * Compare two PPTX files by the uncompressed content of every part. Compression, entry order, ZIP
 * entry dates and the build time in docProps/core.xml are ignored; everything else must match.
 * Throws when either file is not a readable PowerPoint package.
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
