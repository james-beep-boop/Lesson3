import { INITIAL_PASSWORD_ERROR, isValidInitialPassword } from './initialPassword'
import { MAX_TEACHER_ROWS } from './teacherSignInContract'

const HEADINGS = [
  ['firstname', 'givenname', 'first'],
  ['lastname', 'surname', 'familyname', 'last'],
  ['email', 'emailaddress', 'mail'],
  ['password'],
]
const COLUMN_ORDER =
  'Put the columns in this order: First name, Last name, Email and, if you like, Password. A heading row is optional.'

export class TeacherCsvError extends Error {}

interface FileRow {
  line: number
  cells: string[]
}

// Excel CSV supports quoted separators, escaped quotes and line breaks inside a quoted cell.
function* records(source: string, separator: string): Generator<FileRow, void> {
  let line = 1
  let rowLine = line
  let cells: string[] = []
  let cell = ''
  let state: 'plain' | 'quoted' | 'closed' = 'plain'

  for (let offset = 0; offset <= source.length; offset++) {
    let char = source[offset]
    if (char === '\r') {
      if (source[offset + 1] === '\n') offset++
      char = '\n'
    }
    if (state === 'quoted') {
      if (char === undefined) throw new TeacherCsvError(`Line ${rowLine} has an unclosed quote.`)
      if (char === '"') {
        if (source[offset + 1] === '"') {
          cell += '"'
          offset++
        } else {
          state = 'closed'
        }
      } else {
        if (char === '\n') line++
        cell += char
      }
    } else if (char === separator || char === '\n' || char === undefined) {
      if (char === separator || cell.trim() || cells.length || state === 'closed') {
        cells.push(cell)
        if (char !== separator && cells.some((cell) => cell.trim())) yield { line: rowLine, cells }
      }
      cell = ''
      state = 'plain'
      if (char !== separator) {
        cells = []
        rowLine = ++line
      }
    } else if (char === '"' && state === 'plain' && !cell.trim()) {
      cell = ''
      state = 'quoted'
    } else if (char === '"' || (state === 'closed' && char.trim())) {
      throw new TeacherCsvError(`Line ${rowLine} has a quote in the wrong place.`)
    } else if (state === 'plain') {
      cell += char
    }
  }
}

interface TeacherCsvRow {
  line: number
  firstName: string
  lastName: string
  email: string
  password: string
  columnError: string
}

function headingColumns(cells: string[]): number[][] | undefined {
  const normalized = cells.map((cell) => cell.toLowerCase().replace(/[\s_.-]+/g, ''))
  const columns = HEADINGS.map((aliases) =>
    normalized.flatMap((cell, index) => (aliases.includes(cell) ? [index] : [])),
  )
  if (columns.slice(0, 3).every((indices) => indices.length)) return columns
}

function looksLikePerson(cells: string[]): boolean {
  // Only used to recognize the layout. The endpoint applies Payload's email validation.
  return /^[^\s@,;]+@[^.\s@,;]+(?:\.[^.\s@,;]+)+$/.test(cells[2]?.trim() ?? '')
}

function teacherLayout(cells: string[]) {
  const headings = headingColumns(cells)
  if (headings?.some((indices) => indices.length > 1)) {
    throw new TeacherCsvError(
      'Use each heading once: First name, Last name, Email and optional Password.',
    )
  }
  if (!headings && !looksLikePerson(cells)) throw new TeacherCsvError(COLUMN_ORDER)
  return {
    headingWidth: headings ? cells.length : 0,
    columns: headings?.map(([index]) => index) ?? [0, 1, 2, 3],
  }
}

function parseTeacherRows(
  rows: string[][],
  lines: number[],
  layout: ReturnType<typeof teacherLayout>,
): TeacherCsvRow[] {
  const {
    headingWidth,
    columns: [first, last, email, password],
  } = layout
  const start = headingWidth ? 1 : 0
  if (rows.length === start) throw new TeacherCsvError('The file has no teacher rows.')
  if (rows.length - start > MAX_TEACHER_ROWS) {
    throw new TeacherCsvError(`Use a file with up to ${MAX_TEACHER_ROWS} teacher rows.`)
  }
  return rows.slice(start).map((cells, index) => {
    let columnError = ''
    if (headingWidth && cells.length > headingWidth) {
      columnError = 'This row has more columns than the headings.'
    } else if (!headingWidth && cells.slice(4).some((cell) => cell.trim())) {
      columnError = 'This row has more columns than First name, Last name, Email and Password.'
    }
    return {
      line: lines[start + index],
      firstName: cells[first]?.trim() ?? '',
      lastName: cells[last]?.trim() ?? '',
      email: cells[email]?.trim().toLowerCase() ?? '',
      password: cells[password] ?? '',
      columnError,
    }
  })
}

/** Keep physical line numbers alongside the same cells for text files and worksheets. */
export function parseTeacherRecords(records: Iterable<FileRow>): TeacherCsvRow[] {
  const rows: string[][] = []
  const lines: number[] = []
  let layout: ReturnType<typeof teacherLayout> | undefined
  for (const { cells, line } of records) {
    if (cells.every((cell) => !cell.trim())) continue
    layout ??= teacherLayout(cells)
    rows.push(cells)
    lines.push(line)
    if (rows.length > MAX_TEACHER_ROWS + (layout.headingWidth ? 1 : 0)) break
  }
  if (!layout) throw new TeacherCsvError(COLUMN_ORDER)
  return parseTeacherRows(rows, lines, layout)
}

export function parseTeacherCsv(source: string): TeacherCsvRow[] {
  const csv = source.replace(/^\uFEFF/, '')
  let withoutHeadings: Iterable<FileRow> | undefined
  for (const separator of [',', ';', '\t']) {
    const rows = records(csv, separator)
    let firstRow: IteratorResult<FileRow, void>
    try {
      firstRow = rows.next()
    } catch (error) {
      // Quoting valid for one separator can look malformed when read with a different separator.
      if (!(error instanceof TeacherCsvError)) throw error
      continue
    }
    if (firstRow.done) continue
    const { value } = firstRow
    const fromFirst = (function* () {
      yield value
      yield* rows
    })()
    if (headingColumns(value.cells)) return parseTeacherRecords(fromFirst)
    if (looksLikePerson(value.cells)) withoutHeadings ??= fromFirst
  }
  if (withoutHeadings) return parseTeacherRecords(withoutHeadings)
  throw new TeacherCsvError(COLUMN_ORDER)
}

/** A blank cell requests a code. Any supplied password must be usable as entered. */
export function teacherPasswordRejection(password: string): string {
  return password && !isValidInitialPassword(password) ? INITIAL_PASSWORD_ERROR : ''
}
