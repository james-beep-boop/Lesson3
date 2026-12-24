/** Issue 1215: reading the permanent ARES identity inside untrusted Word, PowerPoint and PDF files. */
import { createRequire } from 'node:module'
import { deflateSync } from 'node:zlib'

import JSZip from 'jszip'
import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { documentIdErrors } from '../../src/decks/versionIdentity'
import { addPdfIdentity } from '../../src/generator/pdfIdentity'
import {
  claimedDocumentIds,
  documentConflicts,
  MAX_CUSTOM_XML_BYTES,
  readDocumentIdentity,
  type AresDocument,
} from '../../src/ingest/documentIdentity'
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
    ['variant', 'A'],
    ['stage', 'pre'],
  ])('refuses %s %j', async (name, value) => {
    expect(await readDocumentIdentity(await make({ ...quick, [name]: value }))).toHaveProperty(
      'problem',
    )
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

it('makes test files whose type Payload recognises, as real ones are', async () => {
  // The library Payload checks an upload with. It is Payload's own, so it is loaded from there.
  const fromPayload = createRequire(createRequire(import.meta.url).resolve('payload'))
  const { fileTypeFromBuffer } = await import(fromPayload.resolve('file-type'))
  const word = await officeDocument(quick)
  const slides = await officeDocument(quick, 'Slides', 'ppt/presentation.xml')
  expect(await fileTypeFromBuffer(word)).toMatchObject({ mime: DOCX })
  expect(await fileTypeFromBuffer(slides)).toMatchObject({ ext: 'pptx' })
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
  ])(
    'stops reading %s',
    async (_name, body) => {
      expect(await readDocumentIdentity(rawPdf({ body }))).toHaveProperty('problem')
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
    const body = '3 0 obj\n<< >>\nstream\n'
    expect(await readDocumentIdentity(rawPdf({ info, body }))).toHaveProperty('problem')
    expect(await readDocumentIdentity(rawPdf({ body }))).toHaveProperty('problem')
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
  const held = { id: ID, kind: 'quick-check', deck: null, file: 7, name: null }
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
