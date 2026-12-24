import JSZip from 'jszip'
import { PDFDocument, PDFHexString, PDFName } from 'pdf-lib'

export const PROPERTIES_NS =
  'http://schemas.openxmlformats.org/officeDocument/2006/custom-properties'
const TYPES = 'http://schemas.openxmlformats.org/officeDocument/2006/docPropsVTypes'

type Properties = Record<string, string>

export const customXml = (entries: [name: string, value: string][]) =>
  `<?xml version="1.0" encoding="UTF-8"?><Properties xmlns="${PROPERTIES_NS}" xmlns:vt="${TYPES}">${entries
    .map(
      ([name, value], i) =>
        `<property fmtid="{D5CDD505-2E9C-101B-9397-08002B2CF9AE}" pid="${i + 2}" name="${name}"><vt:lpwstr>${value}</vt:lpwstr></property>`,
    )
    .join('')}</Properties>`

/** What a real file says its main part is. Payload refuses a ZIP without it as `application/zip`. */
const mainTypes = {
  'word/document.xml':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml',
  'ppt/presentation.xml':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml',
}

/** A small Word (or PowerPoint) file with these custom properties, or with this exact custom.xml. */
export async function officeDocument(
  properties?: Properties | string | Buffer,
  text = 'A Quick Check.',
  main: keyof typeof mainTypes = 'word/document.xml',
) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/${main}" ContentType="${mainTypes[main]}"/></Types>`,
  )
  zip.file(main, `<document>${text}</document>`)
  if (properties !== undefined)
    zip.file(
      'docProps/custom.xml',
      typeof properties === 'string' || Buffer.isBuffer(properties)
        ? properties
        : customXml(Object.entries(properties)),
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

const AT_9 = '\u0001\u0000\u0009\u0000'

/** A PDF whose cross-reference table is a stream, written by hand so that each part can be wrong. */
export function rawPdf({
  info,
  packed,
  table = '/Size 9 /Index [1 2] /W [1 2 1]',
  body = '',
  end = '',
}: {
  /** The document information dictionary as PDF source. */
  info?: string
  /** An object stream to keep it in: its declared counts and its contents. */
  packed?: { counts: string; contents: string }
  table?: string
  body?: string
  /** What follows the first complete file, such as a later change to it. */
  end?: string
}) {
  const stream = (number: number, dictionary: string, contents: string) =>
    `${number} 0 obj\n<< ${dictionary} /Length ${contents.length} >>\nstream\n${contents}\nendstream\nendobj\n`
  const objects =
    (packed
      ? stream(2, `/Type /ObjStm ${packed.counts}`, packed.contents)
      : info === undefined
        ? ''
        : `1 0 obj\n${info}\nendobj\n`) + body
  const head = `%PDF-1.7\n${objects}`
  const infoEntry = info === undefined && !packed ? '' : '/Info 1 0 R '
  // Objects 1 and 2: at offset 9, straight after the first line, or the first one packed in object 2.
  const [first, second] = [packed ? '\u0002\u0000\u0002\u0000' : AT_9, AT_9]
  return Buffer.from(
    `${head}${stream(8, `/Type /XRef ${infoEntry}${table}`, first + second)}startxref\n${head.length}\n%%EOF\n${end}`,
    'latin1',
  )
}

/** The properties ARES writes. The IDs are made up for tests: ARES has none for Quick Checks yet. */
export const aresProperties = (properties: Partial<Properties> & { documentId: string }) =>
  ({
    kind: 'QuickCheck',
    unitId: 'ARES-U-TEST0001',
    ...(['QuickCheck', 'QuickCheckAnswerKey'].includes(properties.kind ?? 'QuickCheck')
      ? { lessonId: 'ARES-L-TEST0001', quizId: 'ARES-Q-TEST0001' }
      : {}),
    docPropsVersion: '1',
    ...properties,
  }) as Properties
