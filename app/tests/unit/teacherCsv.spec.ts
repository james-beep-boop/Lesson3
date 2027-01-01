import { describe, expect, it } from 'vitest'
import { MAX_PASSWORD_LENGTH } from '@/lib/initialPassword'
import { parseTeacherCsv, teacherPasswordRejection } from '@/lib/teacherCsv'
import { MAX_TEACHER_ROWS } from '@/lib/teacherSignInContract'

describe('teacher CSV', () => {
  it('starts at line 1 without headings and keeps line numbers across blank lines', () => {
    expect(
      parseTeacherCsv('Pat,Name,p@school.org,12345678\n\nSam,Name,s@school.org'),
    ).toMatchObject([
      { line: 1, firstName: 'Pat', lastName: 'Name', email: 'p@school.org', password: '12345678' },
      { line: 3, firstName: 'Sam', lastName: 'Name', email: 's@school.org', password: '' },
    ])
  })

  it.each([
    ['Given name', 'Surname', 'E-mail'],
    ['First_Name', 'Family.Name', 'Email address'],
    ['Firstname', 'Lastname', 'Mail'],
    ['First', 'Last', 'Email'],
  ])('reads the aliases %s, %s and %s in tab-separated text', (first, last, email) => {
    expect(parseTeacherCsv(` ${last} \t${email}\t${first}\nName\tp@school.org\tPat`)).toMatchObject(
      [{ line: 2, firstName: 'Pat', lastName: 'Name', email: 'p@school.org' }],
    )
  })

  it('reports a fifth non-blank cell without headings and accepts trailing blank cells', () => {
    expect(
      parseTeacherCsv('Pat,Name,p@school.org,,extra\nSam,Name,s@school.org,, ,'),
    ).toMatchObject([
      {
        line: 1,
        columnError: 'This row has more columns than First name, Last name, Email and Password.',
      },
      { line: 2, columnError: '' },
    ])
  })

  it('reads Excel quotes, a BOM, semicolons and reordered headings with extra spaces', () => {
    expect(
      parseTeacherCsv(
        '\uFEFF" EMAIL "; "  Last   Name "; "First Name";"Editing access"\r\n' +
          '"  Pat@School.org  ";"A;B";"Pat ""P""";"Science"\r\n',
      ),
    ).toEqual([
      {
        line: 2,
        firstName: 'Pat "P"',
        lastName: 'A;B',
        email: 'pat@school.org',
        password: '',
        columnError: '',
      },
    ])
  })

  it('reads an optional reordered password heading and preserves the exact password', () => {
    const rows = parseTeacherCsv(
      'EMAIL, PaSsWoRd ,Last name,First name\nPAT@SCHOOL.ORG,"  with,""quotes""  ",Name,Pat\ns@school.org,,Name,Sam',
    )
    expect(rows).toMatchObject([
      { email: 'pat@school.org', firstName: 'Pat', password: '  with,"quotes"  ' },
      { email: 's@school.org', firstName: 'Sam', password: '' },
    ])
  })

  it.each(['short', '        ', 'x'.repeat(MAX_PASSWORD_LENGTH + 1)])(
    'rejects an unusable password without echoing it',
    (password) => {
      const [row] = parseTeacherCsv(
        `First name,Last name,Email,Password\nPat,Name,p@school.org,"${password}"`,
      )
      expect(teacherPasswordRejection(row.password)).toBe('Password must be at least 8 characters.')
    },
  )

  it.each(['', '12345678', 'x'.repeat(MAX_PASSWORD_LENGTH)])(
    'accepts a blank cell or a usable password',
    (password) => {
      expect(teacherPasswordRejection(password)).toBe('')
    },
  )

  it('keeps physical line numbers across a quoted line break and blank lines', () => {
    const rows = parseTeacherCsv(
      'First name,Last name,Email\n"Pat\nSam",Test,p@school.org\n\nSam,,s@school.org\n',
    )
    expect(rows.map(({ line }) => line)).toEqual([2, 5])
    expect(rows[1].lastName).toBe('')
  })

  it.each([',', ';'])('ignores empty spreadsheet rows separated by %s', (separator) => {
    const header = ['First name', 'Last name', 'Email'].join(separator)
    const empty = [separator.repeat(2), ['""', '  ', '" "'].join(separator)]
    const incomplete = ['Pat', '', 'p@school.org'].join(separator)
    const row = ['Teacher', 'Name', 'teacher@school.org'].join(separator)
    const source = [
      header,
      ...empty,
      incomplete,
      ...Array<string>(MAX_TEACHER_ROWS - 1).fill(row),
      ...empty,
    ].join('\r\n')
    const teachers = parseTeacherCsv(source)
    expect(teachers).toHaveLength(MAX_TEACHER_ROWS)
    expect(teachers[0]).toMatchObject({ line: 4, firstName: 'Pat', lastName: '' })
    expect(() => parseTeacherCsv([header, ...empty].join('\r\n'))).toThrow('no teacher rows')
  })

  it('accepts 500 rows and rejects a larger file before import', () => {
    const header = 'First name,Last name,Email\n'
    const row = 'Teacher,Name,teacher@school.org\n'
    expect(parseTeacherCsv(header + row.repeat(MAX_TEACHER_ROWS))).toHaveLength(MAX_TEACHER_ROWS)
    expect(() => parseTeacherCsv(header + row.repeat(MAX_TEACHER_ROWS + 1))).toThrow(
      '500 teacher rows',
    )
  })

  it.each([
    [
      'Name,Email\nPat,p@school.org',
      'Put the columns in this order: First name, Last name, Email and, if you like, Password. A heading row is optional.',
    ],
    ['Password,First name,Last name,Email,pASSWORD\nPat,Test,p@school.org,,', 'each heading once'],
    ['First name,Last name,Email,Email\nPat,Test,p@school.org,q@school.org', 'each heading once'],
    ['First,Surname,E-mail,Mail\nPat,Test,p@school.org,q@school.org', 'each heading once'],
    ['First name,Last name,Email\n"Pat,Test,p@school.org', 'Line 2 has an unclosed quote'],
    ['First name,Last name,Email\n', 'no teacher rows'],
  ])('reports the problem in a structurally invalid file (%s)', (source, message) => {
    expect(() => parseTeacherCsv(source)).toThrow(message)
  })
})
