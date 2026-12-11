import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFRawStream, type PDFPage } from 'pdf-lib'

const decode = (stream: PDFRawStream) =>
  Buffer.from(decodePDFRawStream(stream).decode()).toString('ascii')

/** Read the fixture slides' LibreOffice text runs using their embedded glyph-to-Unicode maps. */
export function libreOfficePdfText(page: PDFPage): string {
  const fonts = new Map<string, Map<string, string>>()
  const fontResources = page.node.Resources()?.lookupMaybe(PDFName.of('Font'), PDFDict)
  for (const [name, ref] of fontResources?.entries() ?? []) {
    const font = page.doc.context.lookup(ref, PDFDict)
    const unicode = font.lookup(PDFName.of('ToUnicode'))
    if (!(unicode instanceof PDFRawStream)) continue

    const glyphs = new Map<string, string>()
    for (const [, mappings] of decode(unicode).matchAll(/beginbfchar([\s\S]*?)endbfchar/g)) {
      for (const [, code, value] of mappings!.matchAll(/<([\dA-F]+)>\s*<([\dA-F]+)>/gi)) {
        glyphs.set(code!.toUpperCase(), Buffer.from(value!, 'hex').swap16().toString('utf16le'))
      }
    }
    fonts.set(name.toString(), glyphs)
  }

  const contents = page.node.Contents()
  const streams = (
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => page.doc.context.lookup(ref))
      : [contents]
  ).filter((stream) => stream instanceof PDFRawStream)

  const lines: string[] = []
  let font = ''
  for (const [, block] of streams
    .map(decode)
    .join('\n')
    .matchAll(/\bBT\b([\s\S]*?)\bET\b/g)) {
    let line = ''
    for (const [, name, text] of block!.matchAll(
      /(\/\w+)\s+[\d.]+\s+Tf|(<[\dA-F]+>|\[[^\]]*\])\s*T[Jj]/gi,
    )) {
      if (name) font = name
      if (!text) continue
      const glyphs = fonts.get(font)
      if (!glyphs?.size) continue
      const width = glyphs.keys().next().value!.length
      for (const [, hex] of text.matchAll(/<([\dA-F]+)>/gi)) {
        for (let i = 0; i < hex!.length; i += width) {
          line += glyphs.get(hex!.slice(i, i + width).toUpperCase()) ?? '\uFFFD'
        }
      }
    }
    lines.push(line)
  }
  return lines.join('\n')
}
