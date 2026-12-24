/** Issue 1215: reading the permanent ARES identity inside untrusted Word, PowerPoint and PDF files. */
import { deflateSync } from 'node:zlib'

import { PDFDocument } from 'pdf-lib'
import { describe, expect, it } from 'vitest'

import { documentIdErrors } from '../../src/decks/versionIdentity'
import { addPdfIdentity } from '../../src/generator/pdfIdentity'
import {
  documentConflicts,
  MAX_CUSTOM_XML_BYTES,
  readDocumentIdentity,
  type AresDocument,
} from '../../src/ingest/documentIdentity'
import { aresProperties, customXml, officeDocument, pdfDocument } from '../helpers/aresDocument'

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
    .replace('<Properties ', '<Properties xmlns:op="urn:other" ')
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
  const held = (files: ReturnType<typeof file>[], sources = false) =>
    [...documentConflicts(files, sources).keys()].sort()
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
