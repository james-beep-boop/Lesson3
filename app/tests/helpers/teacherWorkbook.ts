import JSZip from 'jszip'

const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main'
const officeRels = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships'
const packageRels = 'http://schemas.openxmlformats.org/package/2006/relationships'
const mime = 'application/vnd.openxmlformats-officedocument.spreadsheetml'

export const inlineCell = (ref: string, text: string) =>
  `<c r="${ref}" t="inlineStr"><is><t>${text}</t></is></c>`

export function teacherWorkbook(
  rows: string,
  { secondSheet, shared }: { secondSheet?: string; shared?: string } = {},
) {
  const zip = new JSZip()
  zip.file(
    '[Content_Types].xml',
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
      <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
      <Override PartName="/xl/workbook.xml" ContentType="${mime}.sheet.main+xml"/>
      <Override PartName="/xl/worksheets/sheet2.xml" ContentType="${mime}.worksheet+xml"/>
      ${secondSheet ? `<Override PartName="/xl/worksheets/sheet1.xml" ContentType="${mime}.worksheet+xml"/>` : ''}
      ${shared ? `<Override PartName="/xl/sharedStrings.xml" ContentType="${mime}.sharedStrings+xml"/>` : ''}
    </Types>`,
  )
  zip.file(
    'xl/workbook.xml',
    `<workbook xmlns="${spreadsheet}" xmlns:r="${officeRels}"><sheets>
      <sheet name="First" sheetId="2" r:id="rId2"/>
      ${secondSheet ? '<sheet name="Second" sheetId="1" r:id="rId1"/>' : ''}
    </sheets></workbook>`,
  )
  zip.file(
    'xl/_rels/workbook.xml.rels',
    `<Relationships xmlns="${packageRels}">
      ${secondSheet ? `<Relationship Id="rId1" Type="${officeRels}/worksheet" Target="worksheets/sheet1.xml"/>` : ''}
      <Relationship Id="rId2" Type="${officeRels}/worksheet" Target="/xl/worksheets/sheet2.xml"/>
      ${shared ? `<Relationship Id="rId3" Type="${officeRels}/sharedStrings" Target="sharedStrings.xml"/>` : ''}
    </Relationships>`,
  )
  const worksheet = (data: string) =>
    `<worksheet xmlns="${spreadsheet}"><sheetData>${data}</sheetData></worksheet>`
  zip.file('xl/worksheets/sheet2.xml', worksheet(rows))
  if (secondSheet) zip.file('xl/worksheets/sheet1.xml', worksheet(secondSheet))
  if (shared) zip.file('xl/sharedStrings.xml', `<sst xmlns="${spreadsheet}">${shared}</sst>`)
  return zip
}
