import { DOMParser } from '@xmldom/xmldom'
import { posix } from 'node:path'

import { openUploadZip, readBoundedZipEntry } from '../ingest/memoryZip'
import { parseTeacherCsv, parseTeacherRecords, TeacherCsvError } from './teacherCsv'
import { MAX_TEACHER_CSV_BYTES } from './teacherSignInContract'

const UNREADABLE_EXCEL =
  'Could not read this Excel file. Save it as an Excel Workbook (.xlsx) or CSV and try again.'
const OLD_EXCEL =
  'This is an old Excel file (.xls). Open it in Excel and choose Save As → Excel Workbook (.xlsx), then choose that file.'
const MAX_EXCEL_EXPANDED_BYTES = 16 * 1024 * 1024
const SPREADSHEET_NAMESPACES = [
  'http://schemas.openxmlformats.org/spreadsheetml/2006/main',
  'http://purl.oclc.org/ooxml/spreadsheetml/main',
]
const OFFICE_RELATIONSHIPS = [
  'http://schemas.openxmlformats.org/officeDocument/2006/relationships',
  'http://purl.oclc.org/ooxml/officeDocument/relationships',
]
const PACKAGE_RELATIONSHIPS = 'http://schemas.openxmlformats.org/package/2006/relationships'
const CONTENT_TYPES = 'http://schemas.openxmlformats.org/package/2006/content-types'
const SPREADSHEET_CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml'

function* children(parent: Element | undefined, name?: string): Generator<Element, void> {
  for (let child = parent?.firstChild; child; child = child.nextSibling) {
    if (child.nodeType !== 1) continue
    const element = child as Element
    if (element.namespaceURI === parent?.namespaceURI && (!name || element.localName === name)) {
      yield element
    }
  }
}

function first(
  parent: Element | undefined,
  name: string,
  matches?: (element: Element) => boolean,
): Element | undefined {
  for (const element of children(parent, name)) {
    if (!matches || matches(element)) return element
  }
}

function xmlRoot(source: string, name: string, namespaces: string[]): Element {
  const unreadable = () => new TeacherCsvError(UNREADABLE_EXCEL)
  if (/<!DOCTYPE/i.test(source)) throw unreadable()
  let malformed = false
  const parser = new DOMParser({
    errorHandler: () => {
      malformed = true
    },
  })
  const root = parser.parseFromString(source, 'application/xml').documentElement
  if (malformed || root?.localName !== name || !namespaces.includes(root.namespaceURI ?? '')) {
    throw unreadable()
  }
  return root
}

function stringText(item: Element | undefined): string {
  let text = ''
  for (const child of children(item)) {
    if (child.localName === 't') text += child.textContent ?? ''
    if (child.localName === 'r') text += first(child, 't')?.textContent ?? ''
  }
  return text
}

function cellText(cell: Element, shared: string[]): string {
  const type = cell.getAttribute('t')
  if (type === 'inlineStr') return stringText(first(cell, 'is'))
  // Formula cells are treated like other cells. Only their saved value is read.
  const value = first(cell, 'v')?.textContent ?? ''
  if (type === 's') {
    const text = /^\d+$/.test(value) ? shared[Number(value)] : undefined
    if (text === undefined) throw new TeacherCsvError(UNREADABLE_EXCEL)
    return text
  }
  if ((!type || type === 'n') && value) {
    const number = Number(value)
    if (Number.isInteger(number)) return number.toLocaleString('en-US', { useGrouping: false })
  }
  return value
}

function* worksheetRows(sheet: Element, shared: string[]) {
  let line = 0
  for (const row of children(first(sheet, 'sheetData'), 'row')) {
    const rowNumber = Number(row.getAttribute('r') || line + 1)
    if (!Number.isSafeInteger(rowNumber) || rowNumber <= line) {
      throw new TeacherCsvError(UNREADABLE_EXCEL)
    }
    line = rowNumber
    const cells: string[] = []
    let column = 0
    for (const cell of children(row, 'c')) {
      const reference = cell.getAttribute('r')
      if (reference) {
        const match = /^([A-Z]+)[1-9]\d*$/.exec(reference)
        if (!match) throw new TeacherCsvError(UNREADABLE_EXCEL)
        const letters = match[1]
        if (letters.length > 1) break // Only A–Z are read.
        column = letters.charCodeAt(0) - 65
      }
      if (column >= 26) break
      const text = cellText(cell, shared)
      if (text) {
        while (cells.length < column) cells.push('')
        cells[column] = text
      }
      column++
    }
    yield { cells, line }
  }
}

// Payload accepts file uploads but has no spreadsheet reader.
async function readWorkbook(file: File, bytes: Uint8Array) {
  try {
    const zip = await openUploadZip(file, {
      bytes,
      maxBytes: MAX_TEACHER_CSV_BYTES,
      maxEntries: 100,
      uniquePaths: true,
    })
    const budget = { limit: MAX_EXCEL_EXPANDED_BYTES, remaining: MAX_EXCEL_EXPANDED_BYTES }
    const read = async (path: string) => {
      const entry = zip.file(path)
      if (!entry) throw new TeacherCsvError(UNREADABLE_EXCEL)
      const xml = await readBoundedZipEntry(entry, budget, budget.limit, 'Excel part')
      return new TextDecoder('utf-8', { fatal: true }).decode(xml)
    }

    const types = xmlRoot(await read('[Content_Types].xml'), 'Types', [CONTENT_TYPES])
    const contentType = (part: string) =>
      first(
        types,
        'Override',
        (entry) => entry.getAttribute('PartName') === `/${part}`,
      )?.getAttribute('ContentType')
    if (contentType('xl/workbook.xml') !== `${SPREADSHEET_CONTENT_TYPE}.sheet.main+xml`) {
      throw new TeacherCsvError(UNREADABLE_EXCEL)
    }

    const workbook = xmlRoot(await read('xl/workbook.xml'), 'workbook', SPREADSHEET_NAMESPACES)
    const sheet = first(first(workbook, 'sheets'), 'sheet')
    const id = OFFICE_RELATIONSHIPS.map((ns) => sheet?.getAttributeNS(ns, 'id')).find(Boolean)
    if (!id) throw new TeacherCsvError(UNREADABLE_EXCEL)
    const relationships = xmlRoot(await read('xl/_rels/workbook.xml.rels'), 'Relationships', [
      PACKAGE_RELATIONSHIPS,
    ])
    const relation = first(
      relationships,
      'Relationship',
      (entry) => entry.getAttribute('Id') === id,
    )
    const mode = relation?.getAttribute('TargetMode')
    const type = relation?.getAttribute('Type')
    const target = relation?.getAttribute('Target')
    if (
      !OFFICE_RELATIONSHIPS.some((ns) => type === `${ns}/worksheet`) ||
      (mode && mode !== 'Internal') ||
      !target ||
      /[:\\?#]/.test(target) ||
      target.startsWith('//')
    ) {
      throw new TeacherCsvError(UNREADABLE_EXCEL)
    }
    const part = posix.resolve('/xl', target).slice(1)
    if (contentType(part) !== `${SPREADSHEET_CONTENT_TYPE}.worksheet+xml`) {
      throw new TeacherCsvError(UNREADABLE_EXCEL)
    }

    const sharedPart = 'xl/sharedStrings.xml'
    const shared = zip.file(sharedPart)
      ? Array.from(
          children(xmlRoot(await read(sharedPart), 'sst', SPREADSHEET_NAMESPACES), 'si'),
          stringText,
        )
      : []
    const worksheet = xmlRoot(await read(part), 'worksheet', SPREADSHEET_NAMESPACES)
    return parseTeacherRecords(worksheetRows(worksheet, shared))
  } catch (error) {
    if (error instanceof TeacherCsvError) throw error
    throw new TeacherCsvError(UNREADABLE_EXCEL)
  }
}

export async function parseTeacherFile(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer())
  const magic = bytes.length >= 4 ? new DataView(bytes.buffer).getUint32(0) : 0
  const name = file.name.toLowerCase()
  if (name.endsWith('.xlsm')) throw new TeacherCsvError(UNREADABLE_EXCEL)
  if ([0x504b0304, 0x504b0506, 0x504b0708].includes(magic)) return readWorkbook(file, bytes)
  if (name.endsWith('.xlsx')) throw new TeacherCsvError(UNREADABLE_EXCEL)
  if (magic === 0xd0cf11e0 || name.endsWith('.xls')) throw new TeacherCsvError(OLD_EXCEL)
  if (!/\.(csv|txt|tsv)$/.test(name)) throw new TeacherCsvError('Choose a CSV or Excel file.')

  let source: string
  try {
    source = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    source = new TextDecoder('windows-1252').decode(bytes)
  }
  return parseTeacherCsv(source)
}
