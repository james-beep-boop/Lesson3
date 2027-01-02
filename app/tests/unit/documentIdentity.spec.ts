/** Issue 1215: reading the permanent ARES identity inside untrusted Word, PowerPoint and PDF files. */
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'

import JSZip from 'jszip'
import { PDFDocument, PDFName, PDFRef } from 'pdf-lib'
import { describe, expect, it, vi } from 'vitest'

import { documentIdErrors } from '../../src/decks/versionIdentity'
import { addPdfIdentity } from '../../src/generator/pdfIdentity'
import {
  claimedDocumentIds,
  documentConflicts,
  MAX_CUSTOM_XML_BYTES,
  readDocumentIdentity,
  type AresDocument,
} from '../../src/ingest/documentIdentity'
import { MAX_PDF_VALUES } from '../../src/ingest/pdfDetails'
import {
  aresProperties,
  customXml,
  officeDocument,
  pdfDocument,
  PROPERTIES_NS,
  rawPdf,
} from '../helpers/aresDocument'

const DOCX = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
const ID = 'ARES-D-TEST0001'
const quick = aresProperties({ documentId: ID })
const expected = {
  documentId: ID,
  kind: 'QuickCheck',
  unitId: 'ARES-U-TEST0001',
  lessonId: 'ARES-L-TEST0001',
  quizId: 'ARES-Q-TEST0001',
}

const formats = {
  Word: (properties: Record<string, string>) => officeDocument(properties),
  PDF: (properties: Record<string, string>) => pdfDocument(properties),
  'packed PDF': (properties: Record<string, string>) => pdfDocument(properties, 'x', true),
}

describe.each(Object.entries(formats))('%s', (format, make) => {
  it('reads the identity', async () => {
    expect(await readDocumentIdentity(await make(quick))).toEqual({
      ...expected,
      replacesDocumentId: undefined,
      mimeType: format === 'Word' ? DOCX : 'application/pdf',
    })
  })

  it('leaves a file with no ARES property to its name', async () => {
    expect(await readDocumentIdentity(await make({}))).toBeNull()
    expect(await readDocumentIdentity(await make({ Company: 'School' }))).toBeNull()
  })

  it.each(Object.keys(quick))('refuses a file without %s', async (name) => {
    const { [name]: _removed, ...rest } = quick
    expect(await readDocumentIdentity(await make(rest))).toEqual({
      problem: expect.stringContaining(name),
    })
  })

  it.each([
    ['documentId', 'ARES-D-TEST000I'],
    ['documentId', `${ID} `],
    ['documentId', ''],
    ['kind', 'Quiz'],
    ['kind', 'constructor'],
    ['unitId', 'ARES-L-TEST0001'],
    ['lessonId', 'L1'],
    ['docPropsVersion', '2'],
    ['replacesDocumentId', 'ARES-D-1'],
    ['replacesDocumentId', ID],
    ['quizId', ''],
    ['quizId', ' \t '],
    ['lessonId', ' '],
    ['variant', ' '],
    ['variant', 'A'],
    ['stage', 'pre'],
  ])('refuses %s %j', async (name, value) => {
    expect(await readDocumentIdentity(await make({ ...quick, [name]: value }))).toHaveProperty(
      'problem',
    )
  })

  it.each(['QuickCheck', 'QuickCheckAnswerKey'])('refuses %s without a quiz', async (kind) => {
    const { quizId, ...rest } = aresProperties({ documentId: ID, kind })
    expect(await readDocumentIdentity(await make({ ...rest, quizId }))).toMatchObject({ quizId })
    for (const properties of [rest, { ...rest, quizId: ' ' }])
      expect(await readDocumentIdentity(await make(properties))).toEqual({
        problem: expect.stringContaining('quizId'),
      })
  })

  it('refuses a unit document with a lesson or a quiz', async () => {
    const unit = aresProperties({ documentId: ID, kind: 'StudentMaterials' })
    expect(await readDocumentIdentity(await make(unit))).toMatchObject({ documentId: ID })
    for (const [name, value] of [
      ['lessonId', 'ARES-L-TEST0001'],
      ['quizId', 'Q1'],
    ])
      expect(await readDocumentIdentity(await make({ ...unit, [name]: value }))).toHaveProperty(
        'problem',
      )
  })

  it.each(['kind', 'variant', 'lessonId', 'docPropsVersion'])(
    'refuses a file with only %s',
    async (name) => {
      expect(await readDocumentIdentity(await make({ [name]: '1' }))).toHaveProperty('problem')
    },
  )
})

it('reads the identity from a PDF stamped as ARES does, over an older one', async () => {
  const old = await pdfDocument({ ...quick, documentId: 'ARES-D-TEST0002' })
  const stamped = await addPdfIdentity(old, quick)
  expect(await readDocumentIdentity(stamped)).toMatchObject(expected)
})

it('reads a prefixed custom.xml, and a PowerPoint file as neither Word nor PDF', async () => {
  const prefixed = customXml(Object.entries(quick))
    .replaceAll('<property ', '<op:property ')
    .replaceAll('</property>', '</op:property>')
    .replace('<Properties ', `<Properties xmlns:op="${PROPERTIES_NS}" `)
  expect(await readDocumentIdentity(await officeDocument(prefixed))).toMatchObject(expected)
  const slides = await officeDocument(quick, 'Slides', 'ppt/presentation.xml')
  expect(await readDocumentIdentity(slides)).toMatchObject({ ...expected, mimeType: undefined })
})

const entity = customXml([['documentId', '&id;']]).replace(
  '<Properties',
  `<!DOCTYPE p [<!ENTITY id "${ID}">]><Properties`,
)
it.each([
  ['malformed', '<Properties><property name="documentId">'],
  ['not UTF-8', '\u0000\uFFFE'],
  ['empty', ''],
  ['an entity', entity],
  ['an undeclared entity', customXml([['documentId', '&id;']])],
  ['oversized', customXml([['notes', 'x'.repeat(MAX_CUSTOM_XML_BYTES)]])],
  ['a repeated name', customXml([...Object.entries(quick), ['documentId', 'ARES-D-TEST0002']])],
])('refuses a custom.xml that is %s', async (_name, xml) => {
  expect(await readDocumentIdentity(await officeDocument(xml))).toHaveProperty('problem')
})

it('leaves files it cannot open to their names', async () => {
  const word = await officeDocument(quick)
  for (const bytes of [
    Buffer.alloc(0),
    Buffer.from('%PDF-1.4 quick check'),
    Buffer.from('PK\u0003\u0004 not a ZIP'),
    word.subarray(0, word.length - 30),
    Buffer.from('{"documentId":"ARES-D-TEST0001"}'),
  ])
    expect(await readDocumentIdentity(bytes)).toBeNull()
})

it('does not ignore ARES details in a damaged PDF', async () => {
  const pdf = await pdfDocument(quick)
  const cut = pdf.subarray(0, pdf.indexOf('trailer'))
  expect(cut.includes('/documentId')).toBe(true)
  expect(await readDocumentIdentity(cut)).toHaveProperty('problem')
})

it('stops at packed PDF objects that expand too far', async () => {
  const packed = deflateSync(Buffer.alloc(64 * 1024 * 1024, 0x20))
  const pdf = await PDFDocument.create({ updateMetadata: false })
  pdf.addPage()
  const source = Buffer.from(await pdf.save({ useObjectStreams: false })).toString('latin1')
  const object = `99 0 obj\n<< /Type /ObjStm /N 1 /First 5 /Filter /FlateDecode /Length ${packed.length} >>\nstream\n${packed.toString('latin1')}\nendstream\nendobj\n`
  const at = source.indexOf('\n1 0 obj') + 1
  // Without readable details the file cannot be told apart from one with them.
  const bomb = Buffer.from(
    (source.slice(0, at) + object + source.slice(at)).replace(/\/Info \d+ 0 R/, ''),
    'latin1',
  )
  expect(await readDocumentIdentity(bomb)).toHaveProperty('problem')
})

/** What Payload checks an upload with. The library is Payload's own, so it is loaded from there. */
async function payloadFileType(bytes: Buffer): Promise<{ ext: string; mime: string } | undefined> {
  const fromPayload = createRequire(createRequire(import.meta.url).resolve('payload'))
  const { fileTypeFromBuffer } = await import(fromPayload.resolve('file-type'))
  return fileTypeFromBuffer(bytes)
}

it('makes test files whose type Payload recognises, as real ones are', async () => {
  const word = await officeDocument(quick)
  const slides = await officeDocument(quick, 'Slides', 'ppt/presentation.xml')
  expect(await payloadFileType(word)).toMatchObject({ mime: DOCX })
  expect(await payloadFileType(slides)).toMatchObject({ ext: 'pptx' })
})

describe('a custom.xml in another form', () => {
  const xml = customXml(Object.entries(quick)).replace('encoding="UTF-8"', 'encoding="UTF-16"')
  const legacy = customXml([['Company', 'Shule ya Msingi']]).replace('"UTF-8"', '"UTF-16"')
  const utf16 = (text: string) => Buffer.from(text, 'utf16le')
  it.each([
    ['UTF-16 with a mark', (text: string) => utf16(`\uFEFF${text}`)],
    ['big-endian UTF-16 with a mark', (text: string) => utf16(`\uFEFF${text}`).swap16()],
    ['UTF-16 without a mark', utf16],
    ['big-endian UTF-16 without a mark', (text: string) => utf16(text).swap16()],
  ])('reads %s', async (_name, encode) => {
    expect(await readDocumentIdentity(await officeDocument(encode(xml)))).toMatchObject(expected)
    expect(await readDocumentIdentity(await officeDocument(encode(legacy)))).toBeNull()
  })

  it('reads the encoding the file names, and holds bytes that do not fit it', async () => {
    const accented = customXml([['Company', 'École']])
    const latin = Buffer.from(accented.replace('UTF-8', 'windows-1252'), 'latin1')
    expect(await readDocumentIdentity(await officeDocument(latin))).toBeNull()
    expect(
      await readDocumentIdentity(await officeDocument(Buffer.from(accented, 'latin1'))),
    ).toHaveProperty('problem')
  })

  const version = '<vt:lpwstr>1</vt:lpwstr>'
  it.each([
    ['a number', '<vt:i4>1</vt:i4>'],
    ['a decimal number', '<vt:r8>1</vt:r8>'],
    ['a yes or no', '<vt:bool>1</vt:bool>'],
    ['a list', '<vt:vector size="1" baseType="lpwstr"><vt:lpwstr>1</vt:lpwstr></vt:vector>'],
    ['a value inside a value', '<vt:lpwstr><vt:lpwstr>1</vt:lpwstr></vt:lpwstr>'],
    ['two values', '<vt:lpwstr>1</vt:lpwstr><vt:lpwstr></vt:lpwstr>'],
    ['bare text', '1'],
    ['text beside the value', '<vt:lpwstr></vt:lpwstr>1'],
    ['a value of another vocabulary', '<lpwstr>1</lpwstr>'],
    ['an empty property', ''],
  ])('refuses a property that is %s', async (_name, value) => {
    const source = customXml(Object.entries(quick))
    expect(source.split(version)).toHaveLength(2)
    const typed = source.replace(version, value)
    expect(await readDocumentIdentity(await officeDocument(typed))).toEqual({
      problem: expect.stringContaining('docPropsVersion has no text'),
    })
  })

  it('refuses ARES properties outside their own part of the file', async () => {
    const source = customXml(Object.entries(quick))
    const nested = source.replace(/(<property .*)<\/Properties>/, '<x>$1</x></Properties>')
    for (const xml of [nested, source.replace(PROPERTIES_NS, 'urn:other')]) {
      expect(xml).not.toBe(source)
      expect(await readDocumentIdentity(await officeDocument(xml))).toHaveProperty('problem')
    }
  })

  it('refuses a file with two custom.xml parts of one name', async () => {
    const zip = await JSZip.loadAsync(await officeDocument(quick))
    zip.file('docProps/custon.xml', customXml([['Company', 'School']]))
    const bytes = await zip.generateAsync({ type: 'nodebuffer' })
    expect(await readDocumentIdentity(bytes)).toMatchObject(expected)
    const twice = Buffer.from(bytes.toString('latin1').replaceAll('custon', 'custom'), 'latin1')
    expect(await readDocumentIdentity(twice)).toHaveProperty('problem')
  })
})

describe('a PDF that is damaged or contradicts itself', () => {
  const entries = (properties: Record<string, string>) =>
    Object.entries(properties)
      .map(([name, value]) => `/${name} (${value})`)
      .join(' ')
  const info = `<< ${entries(quick)} >>`
  const packed = (contents: string, counts = '/N 1 /First 4') => ({ counts, contents })

  it('reads one that is sound', async () => {
    const plain = { Title: 'Quick check' }
    expect(await readDocumentIdentity(rawPdf({ info }))).toMatchObject(expected)
    expect(await readDocumentIdentity(rawPdf({ packed: packed(`1 0 ${info}`) }))).toMatchObject(
      expected,
    )
    expect(await readDocumentIdentity(rawPdf({ info: `<< ${entries(plain)} >>` }))).toBeNull()
    expect(await readDocumentIdentity(rawPdf({}))).toBeNull()
  })

  const huge = Number.MAX_SAFE_INTEGER
  it.each([
    ['more rows than it has', '/Size 9 /Index [1 900000000] /W [1 2 1]'],
    ['more rows, without a list', '/Size 900000000 /W [1 2 1]'],
    ['wider rows than it has', `/Size 9 /Index [1 2] /W [1 ${huge} 1]`],
    ['rows of no width', `/Size 9 /Index [1 ${huge}] /W [0 0 0]`],
    ['a negative width', '/Size 9 /Index [1 900000000] /W [1 -2 1]'],
    ['a half list', '/Size 9 /Index [1] /W [1 2 1]'],
    ['no widths', '/Size 9 /Index [1 2]'],
    ['no size', '/W [1 2 1]'],
  ])('checks a cross-reference table with %s', async (_name, table) => {
    expect(await readDocumentIdentity(rawPdf({ info, table }))).toHaveProperty('problem')
    expect(await readDocumentIdentity(rawPdf({ table }))).toHaveProperty('problem')
    // Its details can still be read, and none is from ARES, so its name is used as before.
    expect(await readDocumentIdentity(rawPdf({ info: '<< /Title (Old) >>', table }))).toBeNull()
  })

  it.each([
    ['more objects than it has', packed(`1 0 ${info}`, `/N ${huge} /First 4`)],
    ['a few too many objects', packed(`1 0 ${info}`, '/N 3 /First 4')],
    ['a start after its end', packed(`1 0 ${info}`, `/N 1 /First ${huge}`)],
    ['no count', packed(`1 0 ${info}`, '/First 4')],
    ['objects inside each other', packed(`3 0 1 3 << ${info} >>`, '/N 2 /First 8')],
  ])('checks packed objects with %s', async (_name, contents) => {
    expect(await readDocumentIdentity(rawPdf({ packed: contents }))).toHaveProperty('problem')
  })

  it.each([
    ['streams that never end', '3 0 obj\n<< >>\nstream\n\nendobj\n'.repeat(20_000)],
    ['one long number', `3 0 obj\nnull\nendobj\nx${'1'.repeat(400_000)}\n`],
    ['one long line of spaces', `3 0 obj\nnull\nendobj\nx${' '.repeat(400_000)}x\n`],
    ['texts that never end', '3 0 obj\n(\n'.repeat(40_000)],
    ['lists that never end', '3 0 obj\n[\n'.repeat(40_000)],
    ['spaces after each object', `3 0 obj\n${' '.repeat(2000)}`.repeat(500)],
  ])(
    'is not held up by %s',
    async (_name, body) => {
      const started = performance.now()
      // The cross-reference table still leads to the details, or shows that there are none.
      expect(await readDocumentIdentity(rawPdf({ info, body }))).toMatchObject(expected)
      expect(await readDocumentIdentity(rawPdf({ body }))).toBeNull()
      // Without a sound table the whole file has to be searched.
      const table = '/Size 9'
      expect(await readDocumentIdentity(rawPdf({ info, body, table }))).toHaveProperty('problem')
      expect(performance.now() - started).toBeLessThan(10_000)
    },
    20_000,
  )

  const others = entries({ ...quick, documentId: '' }).replace('/documentId ()', '')
  it.each([
    ['a null ID alone', '<< /documentId null >>'],
    ['a missing ID alone', '<< /documentId 7 0 R >>'],
    ['a null value', `<< /documentId null ${others} >>`],
    ['a missing value', `<< /documentId 7 0 R ${others} >>`],
    ['a name as its value', `<< /documentId /${ID} ${others} >>`],
    ['two IDs', `<< /documentId (ARES-D-TEST0002) ${entries(quick)} >>`],
    ['the same ID twice', `<< /documentId (${ID}) ${entries(quick)} >>`],
    ['a null and an ID', `<< /documentId null ${entries(quick)} >>`],
    ['two IDs, one name written another way', `<< /document#49d (x) ${entries(quick)} >>`],
    ['two units', `<< ${entries(quick)} /unitId (ARES-U-TEST0002) >>`],
  ])('checks details with %s, packed or not', async (_name, info) => {
    expect(await readDocumentIdentity(rawPdf({ info }))).toHaveProperty('problem')
    expect(await readDocumentIdentity(rawPdf({ packed: packed(`1 0 ${info}`) }))).toHaveProperty(
      'problem',
    )
  })

  describe('with more than one document information dictionary', () => {
    const plain = '<< /Title (Old) >>'
    const object = (number: number, contents: string) => `${number} 0 obj\n${contents}\nendobj\n`
    const xref = 'xref\n0 1\n0000000000 65535 f \n'
    /** `first` is given before the dictionary that readers use, which is object 6. */
    const layouts: [name: string, make: (first: string, body: string) => Buffer][] = [
      [
        'twice in a cross-reference stream',
        (first, body) =>
          rawPdf({
            table: `/Info ${first} /Info 6 0 R /Size 9 /Index [1 2] /W [1 2 1]`,
            body: object(6, plain) + body,
          }),
      ],
      [
        'twice in a trailer',
        (first, body) =>
          Buffer.from(
            `%PDF-1.4\n${object(6, plain)}${body}${xref}trailer\n<< /Size 9 /Info ${first} /Info 6 0 R >>\nstartxref\n0\n%%EOF\n`,
            'latin1',
          ),
      ],
      [
        'in two trailers',
        (first, body) =>
          Buffer.from(
            `%PDF-1.4\n${body}${xref}trailer\n<< /Size 9 /Info ${first} >>\nstartxref\n0\n%%EOF\n${object(6, plain)}${xref}trailer\n<< /Size 9 /Info 6 0 R >>\nstartxref\n0\n%%EOF\n`,
            'latin1',
          ),
      ],
    ]

    describe.each(layouts)('%s', (_name, make) => {
      it.each([
        ['a null ID', '<< /documentId null >>'],
        ['a missing ID', '<< /documentId 7 0 R >>'],
        ['only a null kind', '<< /kind null >>'],
        ['only a unit', '<< /unitId (ARES-U-TEST0001) >>'],
        ['every detail', info],
      ])('checks one that hides %s', async (_detail, hidden) => {
        const direct = make(hidden, '')
        const referenced = make('5 0 R', object(5, hidden))
        const inPacked = make(
          '5 0 R',
          `4 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Length ${hidden.length + 4} >>\nstream\n5 0 ${hidden}\nendstream\nendobj\n`,
        )
        for (const bytes of [direct, referenced, inPacked])
          expect(await readDocumentIdentity(bytes)).toHaveProperty('problem')
      })

      it('leaves one with no ARES detail in any of them to its name', async () => {
        expect(await readDocumentIdentity(make('<< /Author (School) >>', ''))).toBeNull()
        expect(await readDocumentIdentity(make('5 0 R', object(5, plain)))).toBeNull()
        // Another part of a PDF can have a text named Info.
        expect(await readDocumentIdentity(make('5 0 R', object(5, '(sRGB)')))).toBeNull()
      })
    })

    it('checks one whose other dictionary is lost', async () => {
      for (const [, make] of layouts.slice(0, 2))
        expect(await readDocumentIdentity(make('5 0 R', ''))).toHaveProperty('problem')
    })

    it('checks one that lost its ID when the dictionary was written again', async () => {
      const body = object(1, '<< /documentId null >>') + object(1, plain)
      expect(
        await readDocumentIdentity(rawPdf({ body, table: '/Info 1 0 R /Size 9 /W [0 1 0]' })),
      ).toHaveProperty('problem')
    })
  })

  it('checks one whose details may be in a part that cannot be read', async () => {
    const table = '/Size 9'
    const plain = '<< /Title (Old) >>'
    const lost = `3 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /LZWDecode /Length 2 >>\nstream\nxx\nendstream\nendobj\n`
    expect(await readDocumentIdentity(rawPdf({ info: plain, body: lost, table }))).toHaveProperty(
      'problem',
    )
    // With a sound table the dictionary in use is known, whatever else is damaged.
    expect(await readDocumentIdentity(rawPdf({ info: plain, body: lost }))).toBeNull()
    expect(await readDocumentIdentity(rawPdf({ info, body: lost }))).toMatchObject(expected)
  })

  it('leaves one with a wrong table to its name only when it has no details at all', async () => {
    const plain = readFileSync(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
    // A long comment after the first line moves every object away from where the table says.
    const shift = (pdf: Buffer) => {
      const start = pdf.indexOf('\n') + 1
      const comment = Buffer.from(`%${' '.repeat(5000)}\n`)
      return Buffer.concat([pdf.subarray(0, start), comment, pdf.subarray(start)])
    }
    expect(plain.includes('/Info')).toBe(false)
    expect(await readDocumentIdentity(shift(plain))).toBeNull()
    expect(await readDocumentIdentity(shift(await pdfDocument(quick)))).toHaveProperty('problem')
    // The details are there, but the trailer does not name them.
    const unnamed = Buffer.concat([
      plain.subarray(0, plain.indexOf('xref')),
      Buffer.from(`9 0 obj\n${info}\nendobj\n`),
      plain.subarray(plain.indexOf('xref')),
    ])
    expect(await readDocumentIdentity(shift(unnamed))).toHaveProperty('problem')
  })

  it('checks one whose details are named but missing, or cut off after them', async () => {
    const whole = rawPdf({ info })
    const missing = Buffer.from(
      whole.toString('latin1').replace('\n1 0 obj', '\n6 0 obj'),
      'latin1',
    )
    expect(await readDocumentIdentity(missing)).toHaveProperty('problem')
    const zipped = deflateSync(`1 0 ${info}`).toString('latin1')
    const cut = rawPdf({ packed: packed(zipped, '/N 1 /First 4 /Filter /FlateDecode') })
    expect(await readDocumentIdentity(cut)).toMatchObject(expected)
    const end = cut.indexOf('8 0 obj')
    expect(cut.includes('/documentId')).toBe(false)
    expect(await readDocumentIdentity(cut.subarray(0, end))).toHaveProperty('problem')
  })
})

describe('the information dictionary that a PDF reader uses', () => {
  const dictionary = (documentId: string) =>
    `<< ${Object.entries({ ...quick, documentId })
      .map(([name, value]) => `/${name} (${value})`)
      .join(' ')} >>`
  const OTHER = 'ARES-D-TEST0002'
  const info = dictionary(ID)
  const object = (number: number, contents: string) => `${number} 0 obj\n${contents}\nendobj\n`
  const stream = (number: number, entries: string, contents: Buffer | string) => {
    const text = contents.toString('latin1' as never)
    return object(number, `<< ${entries} /Length ${text.length} >>\nstream\n${text}\nendstream`)
  }
  const row = (offset: number, generation = 0) =>
    `${String(offset).padStart(10, '0')} ${String(generation).padStart(5, '0')} n \n`
  /** A PDF with a table that gives object 1 this offset, whatever else the file holds. */
  const withTable = (body: string, offset: number, more = '', first = 1) => {
    const head = `%PDF-1.4\n${body}`
    return Buffer.from(
      `${head}xref\n0 1\n0000000000 65535 f \n${first} 1\n${row(offset)}trailer\n<< /Size 9 /Info 1 0 R ${more}>>\nstartxref\n${head.length}\n%%EOF\n`,
      'latin1',
    )
  }

  it('is the one the cross-reference table gives, not the last in the file', async () => {
    const [first, second] = [object(1, info), object(1, dictionary(OTHER))]
    const at = [9, 9 + first.length]
    for (const [offset, documentId] of [
      [at[0], ID],
      [at[1], OTHER],
    ] as const)
      expect(await readDocumentIdentity(withTable(first + second, offset))).toMatchObject({
        documentId,
      })
    // A stream table gives object 1 at offset 9. Another copy follows, plain and then packed.
    const packed = stream(3, '/Type /ObjStm /N 1 /First 4', `1 0 ${dictionary(OTHER)}`)
    for (const body of [second, packed]) {
      expect(await readDocumentIdentity(rawPdf({ info, body }))).toMatchObject(expected)
      expect(await readDocumentIdentity(rawPdf({ info, end: body }))).toMatchObject(expected)
    }
  })

  it('is held when the table does not lead exactly to it', async () => {
    const both = object(1, info) + object(1, dictionary(OTHER))
    const elsewhere = object(2, info) + object(1, dictionary(OTHER))
    for (const bytes of [
      withTable(both, 10),
      withTable(both, 0),
      withTable(both, 9_999_999),
      withTable(elsewhere, 9),
      // The table has another object only, or gives the object another generation.
      withTable(both, 9, '', 2),
      Buffer.from(withTable(both, 9).toString('latin1').replace(row(9), row(9, 1)), 'latin1'),
      // The sections go round, or lead nowhere.
      withTable(both, 9, `/Prev ${9 + both.length} `),
      withTable(both, 9, '/Prev 12 '),
      withTable(both, 9, '/Prev (x) '),
      withTable(both, 9, '/XRefStm 12 '),
    ])
      expect(await readDocumentIdentity(bytes)).toHaveProperty('problem')
  })

  it('is the newest of a file that was changed and saved again', async () => {
    const old = rawPdf({ info })
    const previous = /startxref\n(\d+)/.exec(old.toString('latin1'))![1]
    const change = (contents: string) => {
      const changed = object(1, contents)
      return Buffer.from(
        `${old.toString('latin1')}${changed}xref\n1 1\n${row(old.length)}trailer\n<< /Size 9 /Info 1 0 R /Prev ${previous} >>\nstartxref\n${old.length + changed.length}\n%%EOF\n`,
        'latin1',
      )
    }
    expect(await readDocumentIdentity(change(dictionary(OTHER)))).toMatchObject({
      documentId: OTHER,
    })
    // Another program can drop the details. The older ones no longer count, and neither does the name.
    expect(await readDocumentIdentity(change('<< /Title (Old) >>'))).toHaveProperty('problem')
  })

  it('is found through a predicted table, and through the stream beside an older table', async () => {
    // Rows of 1, 2 and 1 bytes: object 1 is the first in stream 2, which is at offset 9.
    const rows = [
      [2, 0, 2, 0],
      [1, 0, 9, 0],
    ]
    const packed = stream(2, '/Type /ObjStm /N 1 /First 4', `1 0 ${info}`)
    const head = `%PDF-1.5\n${packed}`
    const start = (entries: string, data: Buffer) =>
      stream(
        8,
        `/Type /XRef /Size 9 /Index [1 2] /W [1 2 1] /Filter /FlateDecode ${entries}`,
        deflateSync(data),
      )
    for (const kind of [0, 1, 2, 3, 4]) {
      const data = Buffer.concat(
        rows.map((values, r) => {
          const guess = (i: number) => {
            const [left, up] = [i ? values[i - 1] : 0, r ? rows[r - 1][i] : 0]
            const corner = i && r ? rows[r - 1][i - 1] : 0
            const nearest = [left, up, corner].sort(
              (a, b) => Math.abs(left + up - corner - a) - Math.abs(left + up - corner - b),
            )[0]
            return [0, left, up, (left + up) >> 1, nearest][kind]
          }
          return Buffer.from([kind, ...values.map((value, i) => (value - guess(i)) & 255)])
        }),
      )
      const table = start('/Info 1 0 R /DecodeParms << /Predictor 15 /Columns 4 >>', data)
      const pdf = `${head}${table}startxref\n${head.length}\n%%EOF\n`
      expect(await readDocumentIdentity(Buffer.from(pdf, 'latin1')), `row ${kind}`).toMatchObject(
        expected,
      )
    }
    const hidden = start('', Buffer.from(rows.flat()))
    const at = head.length + hidden.length
    const hybrid = `${head}${hidden}xref\n0 2\n0000000000 65535 f \n0000000000 00000 f \ntrailer\n<< /Size 9 /Info 1 0 R /XRefStm ${head.length} >>\nstartxref\n${at}\n%%EOF\n`
    expect(await readDocumentIdentity(Buffer.from(hybrid, 'latin1'))).toMatchObject(expected)
  })

  it('is held when an older table and the stream beside it lead to different objects', async () => {
    const head = `%PDF-1.5\n${object(1, info)}`
    const otherAt = head.length
    const other = object(1, dictionary(OTHER))
    const streamAt = otherAt + other.length
    const hybrid = (offset: number) => {
      const beside = stream(
        8,
        '/Type /XRef /Size 9 /Index [1 1] /W [1 2 1]',
        Buffer.from([1, offset >> 8, offset & 255, 0]),
      )
      const body = head + other + beside
      return Buffer.from(
        `${body}xref\n1 1\n${row(9)}trailer\n<< /Size 9 /Info 1 0 R /XRefStm ${streamAt} >>\nstartxref\n${body.length}\n%%EOF\n`,
        'latin1',
      )
    }
    expect(await readDocumentIdentity(hybrid(9))).toMatchObject(expected)
    expect(await readDocumentIdentity(hybrid(otherAt))).toHaveProperty('problem')
  })

  it('is read from what LibreOffice writes', async () => {
    const pdf = readFileSync(
      new URL('../fixtures/companion-documents/studentSummaryTable.pdf', import.meta.url),
    )
    expect(await readDocumentIdentity(await addPdfIdentity(pdf, quick))).toMatchObject(expected)
  })
})

describe('the work one PDF can cause', () => {
  it('leaves nothing behind in pdf-lib, which keeps every name and reference it reads', async () => {
    const [names, references] = [vi.spyOn(PDFName, 'of'), vi.spyOn(PDFRef, 'of')]
    const body = Array.from(
      { length: 2000 },
      (_, i) => `${i + 10} 0 obj\n<< /Name${i} ${i + 11} 0 R >>\nendobj\n`,
    ).join('')
    expect(await readDocumentIdentity(rawPdf({ body }))).toBeNull()
    expect(await readDocumentIdentity(rawPdf({ body, info: '<< /documentId (x) >>' }))).toEqual({
      problem: expect.any(String),
    })
    expect(names).not.toHaveBeenCalled()
    expect(references).not.toHaveBeenCalled()
    vi.restoreAllMocks()
  })

  it('stops at too many values, in one object or in many, and counts packed ones too', async () => {
    const many = MAX_PDF_VALUES / 2
    const title = '<< /Title (Old) >>'
    const listed = `3 0 obj\n[${'1 '.repeat(MAX_PDF_VALUES)}]\nendobj\n`
    const small = '3 0 obj\n[1 1 1 1 1 1 1 1 1 1]\nendobj\n'.repeat(many / 5)
    const zipped = deflateSync(`3 0 [${'1 '.repeat(many)}]`).toString('latin1')
    const packed = `4 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${zipped.length} >>\nstream\n${zipped}\nendstream\nendobj\n`
    for (const body of [listed, small, packed.repeat(3)]) {
      // Its table shows that it has no ARES details, so it goes by its name as before.
      expect(await readDocumentIdentity(rawPdf({ info: title, body }))).toBeNull()
      // Here only a search of the whole file could show it, and that stops.
      expect(
        await readDocumentIdentity(rawPdf({ info: title, body, table: '/Size 9' })),
      ).toHaveProperty('problem')
    }
    expect(
      await readDocumentIdentity(rawPdf({ info: title, body: packed, table: '/Size 9' })),
    ).toBeNull()
  }, 30_000)

  it('unpacks only so much, however many parts would each expand too far', async () => {
    const zipped = deflateSync(Buffer.alloc(64 * 1024 * 1024, 0x20)).toString('latin1')
    const bomb = `4 0 obj\n<< /Type /ObjStm /N 1 /First 4 /Filter /FlateDecode /Length ${zipped.length} >>\nstream\n${zipped}\nendstream\nendobj\n`
    const started = performance.now()
    const pdf = rawPdf({ info: '<< /Title (Old) >>', body: bomb.repeat(200), table: '/Size 9' })
    expect(await readDocumentIdentity(pdf)).toHaveProperty('problem')
    expect(performance.now() - started).toBeLessThan(5_000)
  }, 20_000)
})

describe('a file that Payload would refuse when it is saved', () => {
  const main = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml'
  const override = (type: string, part = 'word/document.xml') =>
    `<Override PartName="/${part}" ContentType="${type}"/>`
  const types = (contents: string) =>
    `<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">${contents}</Types>`
  const packageWith = async (contentTypes: string | Buffer, properties: object = quick) => {
    const zip = await JSZip.loadAsync(await officeDocument(properties as Record<string, string>))
    zip.file('[Content_Types].xml', contentTypes)
    return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
  }
  const macro = 'application/vnd.ms-word.document.macroEnabled.main+xml'
  const template = main.replace('document.main', 'template.main')
  const sheet = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml'

  it.each<[name: string, contentTypes: string | Buffer, accepted?: true]>([
    ['the usual list', types(override(main)), true],
    ['another type first', types(override('text/xml', 'a.xml') + override(main)), true],
    ['no main part', types('')],
    ['an empty list', ''],
    ['a file with macros', types(override(macro))],
    ['a template', types(override(template))],
    ['a spreadsheet', types(override(sheet))],
    ['a spreadsheet before the document', types(override(sheet, 'x.xml') + override(main))],
    ['single quotes', types(override(main)).replaceAll('"', "'")],
    ['UTF-16', Buffer.from(types(override(main)), 'utf16le')],
    ['a list that is too long', types(' '.repeat(1024 * 1024) + override(main))],
  ])('checks a Word file with %s, as Payload does', async (_name, contentTypes, accepted) => {
    const bytes = await packageWith(contentTypes)
    expect(await readDocumentIdentity(bytes)).toMatchObject(
      accepted ? { mimeType: DOCX } : { problem: expect.stringContaining('damaged') },
    )
    const payloadType = (await payloadFileType(bytes))?.mime
    if (accepted) expect(payloadType).toBe(DOCX)
    else expect(payloadType).not.toBe(DOCX)
  })

  it('checks a file whose other parts make Payload take it for a program', async () => {
    const word = await JSZip.loadAsync(await officeDocument(quick))
    const zip = new JSZip()
    zip.file('META-INF/MANIFEST.MF', 'Manifest-Version: 1.0')
    for (const [name, part] of Object.entries(word.files))
      if (!part.dir) zip.file(name, await part.async('nodebuffer'), { createFolders: false })
    const bytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
    expect(await payloadFileType(bytes)).not.toMatchObject({ mime: DOCX })
    expect(await readDocumentIdentity(bytes)).toEqual({
      problem: expect.stringContaining('damaged'),
    })
  })

  it('takes little time over a long list of parts that names none', async () => {
    const bytes = await packageWith('a'.repeat(1024 * 1024))
    const started = performance.now()
    expect(await readDocumentIdentity(bytes)).toHaveProperty('problem')
    expect(performance.now() - started).toBeLessThan(2_000)
  }, 20_000)

  it('uses the same version of the file type library as Payload', () => {
    const here = createRequire(import.meta.url)
    const fromPayload = createRequire(here.resolve('payload'))
    expect(here.resolve('file-type')).toBe(fromPayload.resolve('file-type'))
  })

  it('still names a kind that is not kept, and accepts a numbered main part', async () => {
    const sequence = aresProperties({ documentId: ID, kind: 'LessonSequence' })
    expect(await readDocumentIdentity(await packageWith(types(''), sequence))).toMatchObject({
      kind: 'LessonSequence',
    })
    const zip = await JSZip.loadAsync(
      await packageWith(types(override(main, 'word/document2.xml'))),
    )
    zip.remove('word/document.xml')
    expect(
      await readDocumentIdentity(await zip.generateAsync({ type: 'nodebuffer' })),
    ).toHaveProperty('problem')
    zip.file('word/document2.xml', '<document/>')
    expect(
      await readDocumentIdentity(await zip.generateAsync({ type: 'nodebuffer' })),
    ).toMatchObject({ mimeType: DOCX })
  })

  it('checks a PDF without its end', async () => {
    const pdf = await pdfDocument(quick)
    expect(await readDocumentIdentity(pdf)).toMatchObject(expected)
    const padded = Buffer.concat([pdf, Buffer.alloc(2000, 0x20)])
    expect(await readDocumentIdentity(padded)).toEqual({
      problem: expect.stringContaining('damaged'),
    })
  })
})

describe('conflicts between files', () => {
  const file = (
    id: string,
    documentId: string,
    options: Partial<AresDocument> & { hash?: string } = {},
  ) => {
    const { hash = id, ...identity } = options
    return {
      id,
      hash,
      identity: { ...expected, mimeType: DOCX, documentId, ...identity } as AresDocument,
    }
  }
  const held = (files: ReturnType<typeof file>[], sources = false, claimed: string[] = []) =>
    [...documentConflicts(files, new Set(claimed), sources).keys()].sort()
  const pdf = { mimeType: 'application/pdf' } as const
  const other = 'ARES-D-TEST0002'

  it('accepts a Word file with its PDF, and the same file twice', () => {
    expect(held([file('a', ID), file('b', ID, pdf), file('c', ID, { hash: 'a' })])).toEqual([])
  })

  it.each([
    ['two different files of one type', [file('a', ID), file('b', ID)]],
    ['another lesson', [file('a', ID), file('b', ID, { ...pdf, lessonId: 'ARES-L-TEST0002' })]],
    ['another unit', [file('a', ID), file('b', ID, { ...pdf, unitId: 'ARES-U-TEST0002' })]],
    ['another kind', [file('a', ID), file('b', ID, { ...pdf, kind: 'QuickCheckAnswerKey' })]],
    ['another quiz', [file('a', ID), file('b', ID, { ...pdf, quizId: 'ARES-Q-TEST0002' })]],
    ['two IDs for one place', [file('a', ID), file('b', other, pdf)]],
    [
      'a retired ID with its successor',
      [file('a', ID), file('b', other, { replacesDocumentId: ID })],
    ],
    [
      'two successors',
      [
        file('a', ID, { replacesDocumentId: 'ARES-D-TEST0003' }),
        file('b', other, { replacesDocumentId: 'ARES-D-TEST0003', lessonId: 'ARES-L-TEST0002' }),
      ],
    ],
  ])('holds %s', (_name, files) => {
    expect(held(files)).toEqual(['a', 'b'])
  })

  it.each([false, true])(
    'holds a document that replaces one of another kind or unit, not that one (ZIPs: %s)',
    (sources) => {
      for (const difference of [
        { kind: 'StudentMaterials', lessonId: undefined },
        { unitId: 'ARES-U-TEST0002', lessonId: 'ARES-L-TEST0002' },
      ]) {
        const files = [file('a', ID), file('b', other, { replacesDocumentId: ID, ...difference })]
        expect(held(files, sources)).toEqual(['b'])
      }
    },
  )

  it.each([false, true])('holds formats that replace different documents (ZIPs: %s)', (sources) => {
    const replaces = (id: string) => ({ replacesDocumentId: id })
    const word = file('a', ID, replaces('ARES-D-TEST0003'))
    expect(held([word, file('b', ID, { ...pdf, ...replaces(other) })], sources)).toEqual(['a', 'b'])
    expect(
      held([word, file('b', ID, { ...pdf, ...replaces('ARES-D-TEST0003') })], sources),
    ).toEqual([])
  })

  it.each([false, true])(
    'holds an ID that a lesson plan or presentation has (ZIPs: %s)',
    (zips) => {
      const files = [
        file('a', ID),
        file('b', other, { replacesDocumentId: ID, lessonId: 'ARES-L-TEST0002' }),
        // The Word copy of that lesson plan document has its ID by right.
        file('c', 'ARES-D-TEST0003', { kind: 'LessonSequence', lessonId: undefined }),
      ]
      expect(held(files, zips, [ID, 'ARES-D-TEST0003'])).toEqual(['a', 'b'])
      expect(
        claimedDocumentIds({
          META: { documents: { LessonSequence: 'A' } },
          documents: { Presentation: 'B', TeacherNotes: 7 },
        }),
      ).toEqual(['A', 'B'])
      expect(claimedDocumentIds({ aids: [{ documentId: 'C' }, {}] })).toEqual(['C'])
      expect(claimedDocumentIds(undefined)).toEqual([])
    },
  )

  it('lets the newest copy win between ZIPs, but not between documents', () => {
    expect(held([file('a', ID), file('b', ID)], true)).toEqual([])
    expect(held([file('a', ID), file('b', other, { replacesDocumentId: ID })], true)).toEqual([])
    expect(held([file('a', ID), file('b', other)], true)).toEqual(['a', 'b'])
    expect(held([file('a', ID), file('b', ID, { lessonId: 'ARES-L-TEST0002' })], true)).toEqual([
      'a',
      'b',
    ])
  })

  it('allows many handouts for one lesson', () => {
    const handout = { kind: 'Handout' }
    expect(held([file('a', ID, handout), file('b', other, handout)])).toEqual([])
  })
})

it('refuses a presentation or handout ID that a stored supporting document has', () => {
  const held = { id: ID, kind: 'quick-check', plan: null, deck: null, file: 7, name: null }
  const presentation = { raw: { documents: { Presentation: ID } } }
  const handout = { raw: {}, aids: { aids: [{ title: 'Plants', documentId: ID }] } }
  for (const file of [presentation, handout])
    // The presentation's own number can equal the file's: they are still different documents.
    for (const deck of [undefined, 7])
      expect(documentIdErrors(file as never, [held], deck)).toEqual([
        expect.stringContaining(`${ID} already belongs to quick-check of a supporting document`),
      ])
  expect(documentIdErrors(presentation as never, [], 7)).toEqual([])
})
