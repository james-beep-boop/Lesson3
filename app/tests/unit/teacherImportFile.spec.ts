import type JSZip from 'jszip'
import { describe, expect, it } from 'vitest'

import { parseTeacherFile } from '@/lib/teacherImportFile'
import { MAX_TEACHER_CSV_BYTES, MAX_TEACHER_ROWS } from '@/lib/teacherSignInContract'
import { inlineCell, teacherWorkbook } from '../helpers/teacherWorkbook'

const unreadable =
  'Could not read this Excel file. Save it as an Excel Workbook (.xlsx) or CSV and try again.'
const oldExcel =
  'This is an old Excel file (.xls). Open it in Excel and choose Save As → Excel Workbook (.xlsx), then choose that file.'
const ole = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1])

function person(line: number, first = 'Pat', email = 'p@school.org') {
  return `<row r="${line}">${inlineCell(`A${line}`, first)}${inlineCell(`B${line}`, 'Name')}${inlineCell(`C${line}`, email)}</row>`
}

async function toFile(zip: JSZip, name = 'teachers.xlsx') {
  const bytes = await zip.generateAsync({ type: 'arraybuffer', compression: 'DEFLATE' })
  expect(bytes.byteLength).toBeLessThan(MAX_TEACHER_CSV_BYTES)
  return new File([bytes], name)
}

it.each(['teachers.csv', 'teachers.txt', 'teachers.tsv'])(
  'decodes Windows-1252 text from %s',
  async (name) => {
    const separator = name.endsWith('.csv') ? ',' : '\t'
    const source = `Jos\xe9${separator}O\x92Neil${separator}j@school.org`
    const bytes = Uint8Array.from(source, (char) => char.charCodeAt(0))
    await expect(parseTeacherFile(new File([bytes], name))).resolves.toMatchObject([
      { line: 1, firstName: 'José', lastName: 'O’Neil', email: 'j@school.org' },
    ])
  },
)

describe('Excel teacher uploads', () => {
  it('reads only the first sheet in workbook order and preserves cell text and column positions', async () => {
    const header = `<row r="1">${inlineCell('A1', 'Given name')}${inlineCell('B1', 'Surname')}${inlineCell('C1', 'E-mail')}${inlineCell('D1', 'Password')}</row>`
    const zip = teacherWorkbook(
      `${header}
      <row r="2"><c r="A2" t="s"><v>0</v></c>${inlineCell('B2', 'Ouma')}
        <c r="C2" t="str"><f>UNUSED()</f><v>P@School.org</v></c><c r="D2"><v>1.2345678E+7</v></c>
      </row>
      <row r="5">${inlineCell('A5', 'Sam')}${inlineCell('C5', 's@school.org')}<c r="D5" t="n"><v>12345678.0</v></c></row>`,
      {
        shared: '<si><r><t>Pa</t></r><r><t>t</t></r><rPh sb="0" eb="1"><t>ignored</t></rPh></si>',
        secondSheet: person(1, 'Other', 'other@school.org'),
      },
    )
    await expect(parseTeacherFile(await toFile(zip))).resolves.toEqual([
      {
        line: 2,
        firstName: 'Pat',
        lastName: 'Ouma',
        email: 'p@school.org',
        password: '12345678',
        columnError: '',
      },
      {
        line: 5,
        firstName: 'Sam',
        lastName: '',
        email: 's@school.org',
        password: '12345678',
        columnError: '',
      },
    ])
  })

  it('detects a heading-free workbook named .csv and keeps the gap in A1, C1', async () => {
    const zip = teacherWorkbook(
      `<row r="1">${inlineCell('A1', 'Sam')}${inlineCell('C1', 's@school.org')}</row>`,
    )
    await expect(parseTeacherFile(await toFile(zip, 'teachers.csv'))).resolves.toMatchObject([
      { line: 1, firstName: 'Sam', lastName: '', email: 's@school.org' },
    ])
  })

  it('ignores columns beyond Z and stops reading after the extra data row', async () => {
    const rowWithExtraColumn = person(1).replace('</row>', `${inlineCell('AA1', 'ignored')}</row>`)
    const zip = teacherWorkbook(rowWithExtraColumn)
    await expect(parseTeacherFile(await toFile(zip))).resolves.toMatchObject([{ columnError: '' }])

    const rows = Array.from({ length: MAX_TEACHER_ROWS + 1 }, (_, index) => person(index + 1))
    const overflow = teacherWorkbook(rows.join('') + '<row r="502"><c r="bad" t="s"/></row>')
    await expect(parseTeacherFile(await toFile(overflow))).rejects.toThrow('500 teacher rows')
  })

  it('refuses ZIPs with too many entries, including unused parts', async () => {
    const zip = teacherWorkbook(person(1))
    for (let index = 0; index < 100; index++) zip.file(`unused-${index}`, '')
    await expect(parseTeacherFile(await toFile(zip))).rejects.toThrow(unreadable)
  })

  it('refuses a workbook when the combined parts expand past 16 MB', async () => {
    const padding = `<!--${'x'.repeat(8 * 1024 * 1024)}-->`
    const zip = teacherWorkbook(person(1) + padding, { shared: padding })
    await expect(parseTeacherFile(await toFile(zip))).rejects.toThrow(unreadable)
  })

  it('refuses an external worksheet relationship', async () => {
    const zip = teacherWorkbook(person(1))
    const path = 'xl/_rels/workbook.xml.rels'
    const relationships = await zip.file(path)!.async('string')
    zip.file(path, relationships.replace('Target=', 'TargetMode="External" Target='))
    await expect(parseTeacherFile(await toFile(zip))).rejects.toThrow(unreadable)
  })

  it('refuses macro-enabled workbooks by name and by content type', async () => {
    const zip = teacherWorkbook(person(1))
    await expect(parseTeacherFile(await toFile(zip, 'teachers.xlsm'))).rejects.toThrow(unreadable)
    const path = '[Content_Types].xml'
    const types = await zip.file(path)!.async('string')
    zip.file(
      path,
      types.replace(
        /application\/vnd[^"\s]+\.sheet\.main\+xml/,
        'application/vnd.ms-excel.sheet.macroEnabled.main+xml',
      ),
    )
    await expect(parseTeacherFile(await toFile(zip))).rejects.toThrow(unreadable)
  })

  it.each(['teachers.xls', 'teachers.csv'])('identifies old Excel content in %s', async (name) => {
    await expect(parseTeacherFile(new File([ole], name))).rejects.toThrow(oldExcel)
  })

  it('gives the unreadable message for an encrypted Excel workbook', async () => {
    await expect(parseTeacherFile(new File([ole], 'teachers.xlsx'))).rejects.toThrow(unreadable)
  })
})
