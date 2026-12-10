import { MAX_TEACHER_ROWS } from './teacherSignInContract'

const REQUIRED_HEADERS = ['first name', 'last name', 'email']

export class TeacherCsvError extends Error {}

interface CsvRow {
  line: number
  cells: string[]
}

// Excel CSV supports quoted separators, escaped quotes and line breaks inside a quoted cell.
function* records(source: string, separator: string): Generator<CsvRow, void> {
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
        cells.push(cell.trim())
        if (char !== separator) yield { line: rowLine, cells }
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

export interface TeacherCsvRow {
  line: number
  firstName: string
  lastName: string
  email: string
  extraCells: boolean
}

export function parseTeacherCsv(source: string): TeacherCsvRow[] {
  const csv = source.replace(/^\uFEFF/, '')
  for (const separator of [',', ';']) {
    const rows = records(csv, separator)
    let header: string[]
    try {
      const firstRow = rows.next()
      if (firstRow.done) continue
      header = firstRow.value.cells.map((cell) => cell.toLowerCase().replace(/\s+/g, ' '))
    } catch (error) {
      // A quoted semicolon header can be malformed when read as comma-separated, and vice versa.
      if (!(error instanceof TeacherCsvError)) throw error
      continue
    }
    if (!REQUIRED_HEADERS.every((label) => header.includes(label))) continue
    if (REQUIRED_HEADERS.some((label) => header.indexOf(label) !== header.lastIndexOf(label))) {
      throw new TeacherCsvError('Use each heading once: First name, Last name, Email.')
    }
    const [first, last, email] = REQUIRED_HEADERS.map((label) => header.indexOf(label))
    const teachers: TeacherCsvRow[] = []
    for (const { line, cells } of rows) {
      if (cells.every((cell) => cell === '')) continue
      if (teachers.length === MAX_TEACHER_ROWS) {
        throw new TeacherCsvError(`Use a file with up to ${MAX_TEACHER_ROWS} teacher rows.`)
      }
      teachers.push({
        line,
        firstName: cells[first] ?? '',
        lastName: cells[last] ?? '',
        email: (cells[email] ?? '').toLowerCase(),
        extraCells: cells.length > header.length,
      })
    }
    if (!teachers.length) throw new TeacherCsvError('The file has no teacher rows.')
    return teachers
  }
  throw new TeacherCsvError('Start the file with these headings: First name, Last name, Email.')
}
