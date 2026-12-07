import { posix } from 'node:path'

import JSZip from 'jszip'

import { window } from '../lib/domWindow'

export type DeckDifference = {
  part: string
  kind: 'missing-in-a' | 'missing-in-b' | 'content'
  slide?: number
}

export type DeckComparison = { same: boolean; differences: DeckDifference[] }

const CORE = 'docProps/core.xml'
// A PowerPoint package names its main part in _rels/.rels (an officeDocument relationship) and
// gives that part a presentation content type in [Content_Types].xml. Any other ZIP is refused
// rather than compared.
const CONTENT_TYPES = '[Content_Types].xml'
const PACKAGE_RELS = '_rels/.rels'
const PRESENTATION_TYPE = /\.(?:presentation|slideshow|template)(?:\.macroEnabled)?\.main\+xml$/
const XML_PART = /\.(?:xml|rels)$/
// jsdom's DOMParser reports a parse failure as a document with this root.
const PARSE_ERROR_NS = 'http://www.mozilla.org/newlayout/xml/parsererror.xml'

// PptxGenJS writes the build time as the value of dcterms:created and dcterms:modified. Only that
// value (text and CDATA contents) is ignored, under whatever prefix the document binds to the
// dcterms namespace. Comments, CDATA sections and processing instructions outside those elements
// are matched first and kept, so stamp-like text inside them is still compared.
const SKIPPED = String.raw`<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\?[\s\S]*?\?>`
const ATTRIBUTES = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`
const CONTENT = String.raw`(?:[^<]|<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>)*`
const DCTERMS_BINDING = /\sxmlns(?::([^\s=]+))?\s*=\s*(["'])http:\/\/purl\.org\/dc\/terms\/\2/g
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
  const markup = text.replace(new RegExp(SKIPPED, 'g'), '')
  const prefixes = [...new Set([...markup.matchAll(DCTERMS_BINDING)].map(([, prefix]) => prefix))]
  if (!prefixes.length) return bytes
  const qualified = prefixes
    .map((prefix) => (prefix ? `${prefix.replace(/[.*+?^${}()|[\]\\-]/g, '\\$&')}:` : ''))
    .join('|')
  const stamp = new RegExp(
    `${SKIPPED}|(<((?:${qualified})(?:created|modified))(?=[\\s>])${ATTRIBUTES}>)(${CONTENT})(</\\2\\s*>)`,
    'g',
  )
  return codec.encode(
    text.replace(stamp, (match, open?: string, _name?: string, value?: string, close?: string) =>
      open
        ? open +
          value!.replace(
            /<!\[CDATA\[[\s\S]*?\]\]>|<!--[\s\S]*?-->|<\?[\s\S]*?\?>|[^<]+/g,
            (piece) =>
              piece.startsWith('<![CDATA[') ? '<![CDATA[]]>' : piece.startsWith('<') ? piece : '',
          ) +
          close
        : match,
    ),
  )
}

/** A part parsed as XML, or an error when its bytes are not well-formed XML. */
function parseXml(bytes: Buffer, part: string, label: string): Document {
  let text: string
  try {
    text = new TextDecoder(codecOf(bytes).label, { fatal: true }).decode(bytes)
  } catch {
    throw new Error(`deck ${label}: ${part} is not valid UTF-8 or UTF-16 text`)
  }
  const document = new window.DOMParser().parseFromString(text, 'application/xml')
  const root = document.documentElement
  if (!root || (root.localName === 'parsererror' && root.namespaceURI === PARSE_ERROR_NS)) {
    throw new Error(`deck ${label}: ${part} is not well-formed XML`)
  }
  return document
}

/** The number of entries the archive's central directory lists, from its ZIP64 record if it has one. */
function recordedEntryCount(zip: Buffer): number {
  const end = zip.lastIndexOf('PK\x05\x06')
  const count = zip.readUInt16LE(end + 10)
  if (count !== 0xffff) return count
  // ZIP64: the old field holds 0xffff and the locator just before it points at the real record.
  const locator = end - 20
  if (locator < 0 || zip.readUInt32LE(locator) !== 0x07064b50) return count
  return Number(zip.readBigUInt64LE(Number(zip.readBigUInt64LE(locator + 8)) + 32))
}

/** The name of the package's presentation part, checked against its relationship and content type. */
function presentationPart(xml: Map<string, Document>, label: string): string {
  const types = xml.get(CONTENT_TYPES)?.documentElement
  const rels = xml.get(PACKAGE_RELS)?.documentElement
  if (!types || !rels) {
    const missing = [CONTENT_TYPES, PACKAGE_RELS].filter((name) => !xml.has(name))
    throw new Error(`deck ${label} is not a PowerPoint file: no ${missing.join(' or ')}`)
  }
  for (const [name, root, expected] of [
    [CONTENT_TYPES, types, 'Types'],
    [PACKAGE_RELS, rels, 'Relationships'],
  ] as const) {
    if (root.localName !== expected) {
      throw new Error(`deck ${label}: ${name} is not a ${expected} part`)
    }
  }
  const main = Array.from(rels.getElementsByTagNameNS('*', 'Relationship')).find((relationship) =>
    relationship.getAttribute('Type')?.endsWith('/officeDocument'),
  )
  if (!main) {
    throw new Error(`deck ${label} is not a PowerPoint file: ${PACKAGE_RELS} names no main part`)
  }
  const target = posix.normalize((main.getAttribute('Target') ?? '').replace(/^\//, ''))
  const override = Array.from(types.getElementsByTagNameNS('*', 'Override')).find(
    (entry) => entry.getAttribute('PartName')?.replace(/^\//, '') === target,
  )
  if (!PRESENTATION_TYPE.test(override?.getAttribute('ContentType') ?? '')) {
    throw new Error(`deck ${label} is not a PowerPoint file: ${target} is not a presentation`)
  }
  if (!xml.has(target)) throw new Error(`deck ${label} is not a PowerPoint file: no ${target}`)
  if (xml.get(target)!.documentElement.localName !== 'presentation') {
    throw new Error(`deck ${label}: ${target} is not a presentation part`)
  }
  return target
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
  const recorded = recordedEntryCount(pptx)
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
  const xml = new Map<string, Document>()
  for (const file of files) {
    if (file.dir) continue
    const bytes = Buffer.from(await file.async('uint8array'))
    // A part that cannot be read as XML (empty, cut short, garbled) makes the file bad, not "same".
    if (XML_PART.test(file.name)) xml.set(file.name, parseXml(bytes, file.name, label))
    parts.set(file.name, file.name === CORE ? withoutBuildStamp(bytes, label) : bytes)
  }
  presentationPart(xml, label)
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
