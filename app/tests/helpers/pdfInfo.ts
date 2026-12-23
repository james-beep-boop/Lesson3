import { PDFDict, PDFDocument, PDFHexString, PDFString } from 'pdf-lib'

/** Every text entry of a PDF's document information dictionary, decoded: name → value. */
export async function pdfInfo(pdf: Uint8Array): Promise<Record<string, string>> {
  const { context } = await PDFDocument.load(pdf, { updateMetadata: false })
  const info = context.lookup(context.trailerInfo.Info, PDFDict)
  return Object.fromEntries(
    info.entries().flatMap(([name, value]) => {
      const text = context.lookup(value)
      return text instanceof PDFString || text instanceof PDFHexString
        ? [[name.decodeText(), text.decodeText()]]
        : []
    }),
  )
}
