import JSZip from 'jszip'
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib'

const PROPERTIES = 'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties'
const TYPES = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes'

type Properties = Record<string, string>

export const customXml = (entries: [name: string, value: string][]) =>
  `<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="${PROPERTIES}" xmlns:vt="${TYPES}">${entries
    .map(
      ([name, value], i) =>
        `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${name}"><vt:lpwstr>${value}</vt:lpwstr></property>`,
    )
    .join('')}</Properties>`

/** A small Word (or PowerPoint) file with these custom properties, or with this exact custom.xml. */
export async function officeDocument(
  properties?: Properties | string,
  text = 'A Quick Check.',
  main = 'word/document.xml',
) {
  const zip = new JSZip()
  zip.file('[Content_Types].xml', '<Types/>')
  zip.file(main, `<document>${text}</document>`)
  if (properties !== undefined)
    zip.file(
      'docProps/custom.xml',
      typeof properties === 'string' ? properties : customXml(Object.entries(properties)),
    )
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
}

/** A small PDF with these entries in its document information dictionary. */
export async function pdfDocument(
  properties: Properties = {},
  text = 'A Quick Check.',
  useObjectStreams = false,
) {
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.addPage([200, 100])
  pdf.setTitle(text)
  const info = pdf.context.lookup(pdf.context.trailerInfo.Info)
  for (const [name, value] of Object.entries(properties))
    (info as unknown as Map<unknown, unknown>).set(PDFName.of(name), PDFHexString.fromText(value))
  return Buffer.from(await pdf.save({ useObjectStreams }))
}

/** The properties ARES writes. The IDs are made up for tests: ARES has none for Quick Checks yet. */
export const aresProperties = (properties: Partial<Properties> & { documentId: string }) =>
  ({
    kind: 'QuickCheck',
    unitId: 'ARES-U-TEST0001',
    ...(['QuickCheck', 'QuickCheckAnswerKey'].includes(properties.kind ?? 'QuickCheck')
      ? { lessonId: 'ARES-L-TEST0001' }
      : {}),
    docPropsVersion: '1',
    ...properties,
  }) as Properties
