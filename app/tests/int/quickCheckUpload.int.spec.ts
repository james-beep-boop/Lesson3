import { readFile } from 'node:fs/promises'
import { Document, Packer, Paragraph } from 'docx'
import { createLocalReq } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import fixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { ingestItems } from '../../src/ingest'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { quizFilePrefix } from '../../src/ingest/aresUpload/quizLists'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'

const unitId = 'ARES-U-B1010684'
const retiredId = 'ARES-L-RP25AY1C'
const legacyPrefix = `${MARK}legacy`
const lessonId = (number: number) => `ARES-L-B101068${number}`
const choices = { destinations: {}, replace: [], replaceAll: false }
let fx: RoleFixture
let planId: number
let legacyPlanId: number
let pdf: Uint8Array<ArrayBuffer>

const quizMeta = () => ({
  unitId,
  subject: fx.subject.name,
  grade: fx.subjectGrade.grade,
  substrandId: '99.684',
  substrandName: 'Chemicals of Life',
  filePrefix: `${MARK}chemicals`,
})

function quizList({
  id = unitId,
  lesson = lessonId(3),
  name = `${quizMeta().filePrefix}_quiz.json`,
} = {}) {
  return new File(
    [
      JSON.stringify({
        quizSchemaVersion: '1.0.0',
        meta: { ...quizMeta(), unitId: id },
        lessons: [{ number: 3, lessonId: lesson, title: 'Title from the ARES build', quiz: [] }],
      }),
    ],
    name,
  )
}

async function upload(files: File[]) {
  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  const { inputs, digest } = await readAresUpload(files)
  const check = () => checkAresUpload(req, inputs, digest, choices)
  const checked = await check()
  const selected = selectedRows(checked.report.rows, choices)
  return {
    rows: checked.report.rows,
    selected,
    commit: () => commitAresUpload(checked, selected, check),
  }
}

const attachments = (id = planId) =>
  fx.payload.find({
    collection: 'supporting-files',
    where: { lessonPlan: { equals: id } },
    depth: 0,
  })

beforeAll(async () => {
  fx = await setupRoleFixture()
  pdf = Uint8Array.from(
    await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url)),
  )
  const meta = quizMeta()
  const legacy = {
    ...fixture,
    META: {
      ...fixture.META,
      subject: meta.subject,
      grade: meta.grade,
      filePrefix: legacyPrefix,
      titleDoc: `${MARK}Legacy quiz plan`,
      substrand_id: '99.685',
      substrand_name: 'Legacy quiz plan',
    },
    UNIT: null,
    FINAL_EXPLANATION: null,
    SUMMARY_TABLE: null,
    LESSONS: fixture.LESSONS.slice(0, 4),
  }
  const [legacyPlan] = await ingestItems(fx.payload, [
    { name: 'legacy.json', extract: () => legacy },
  ])
  legacyPlanId = legacyPlan.id
  const identified = {
    ...legacy,
    schemaVersion: '1.2.0',
    META: {
      ...legacy.META,
      unitId,
      filePrefix: meta.filePrefix,
      substrand_id: meta.substrandId,
      substrand_name: meta.substrandName,
      titleDoc: `${MARK}${meta.substrandName}`,
    },
    LESSONS: legacy.LESSONS.map((row, index) => ({ ...row, lessonId: lessonId(index + 1) })),
  }
  const [initial] = await ingestItems(fx.payload, [
    { name: 'initial.json', extract: () => identified },
  ])
  planId = initial.id
  const reordered = {
    ...identified,
    LESSONS: [0, 1, 3, 2].map((index, position) => ({
      ...identified.LESSONS[index],
      number: position + 1,
    })),
  }
  await ingestItems(fx.payload, [{ name: 'reordered.json', extract: () => reordered }])
  const {
    docs: [latest],
  } = await fx.payload.find({
    collection: 'lesson-bundle-versions',
    where: { lessonPlan: { equals: planId } },
    sort: '-id',
    limit: 1,
  })
  await fx.payload.update({
    collection: 'lesson-plans',
    id: planId,
    data: { officialVersion: latest.id },
  })
  expect(latest.lessons?.[3]).toMatchObject({ lessonId: lessonId(3), number: 4 })
}, 60_000)

afterAll(async () => {
  await fx?.teardown()
})

it('uses the quiz list to place Word and PDF files after the Official lessons move', async () => {
  const stem = `${quizFilePrefix(quizMeta())}_L3`
  const docx = await Packer.toArrayBuffer(
    new Document({ sections: [{ children: [new Paragraph('Answer Key')] }] }),
  )
  const files = [
    new File([pdf], `${stem}_QuickCheck.pdf`),
    new File([docx], `${stem}_AnswerKey.docx`),
    new File(['presentation'], `${stem}_QuickCheck.pptx`),
    new File(['<html></html>'], `${stem}_AnswerKey.html`),
    quizList(),
  ]
  const checked = await upload(files)
  expect(checked.rows.map(({ status }) => status)).toEqual(['new', 'new', 'info', 'info', 'info'])
  expect(checked.rows[0].sentence).toContain('Lesson 4')
  expect(checked.rows[0].warnings).toContain(
    'The titles differ. The plan may be newer or older than this Quick Check.',
  )
  for (const row of checked.rows.slice(2, 4))
    expect(row.sentence).toBe(
      'Quick Check / Answer Key source file. Upload the Word or PDF copy instead.',
    )
  expect(checked.rows[4].sentence).toBe(
    'Quick Check list for Chemicals of Life. It finds the lesson for 2 files in this upload. It is not kept.',
  )
  expect((await attachments()).totalDocs).toBe(0)
  await checked.commit()
  expect(
    (await attachments()).docs
      .map(({ kind, lessonNumber, lessonKey }) => [kind, lessonNumber, lessonKey])
      .sort(),
  ).toEqual([
    ['answer-key', 4, `ares:${lessonId(3)}`],
    ['quick-check', 4, `ares:${lessonId(3)}`],
  ])
  expect((await upload(files)).rows.slice(0, 2).map(({ status }) => status)).toEqual([
    'unchanged',
    'unchanged',
  ])
})

it.each([
  ['a retired ID', () => [quizList({ lesson: retiredId })], retiredId],
  ['a missing list', () => [], 'so this can be placed by lesson ID'],
  [
    'the wrong unit ID',
    () => [quizList({ id: 'ARES-U-B1010685' })],
    'quiz list unit ID ARES-U-B1010685',
  ],
  [
    'two lists for the same stem',
    () => [quizList(), quizList({ name: 'second_quiz.json' })],
    'More than one quiz-list entry',
  ],
] as const)('checks and skips a Quick Check with %s', async (_case, lists, reason) => {
  const file = new File([pdf], `${quizFilePrefix(quizMeta())}_L3_QuickCheck.pdf`)
  const before = (await attachments()).totalDocs
  const checked = await upload([file, ...lists()])
  expect(checked.rows[0]).toMatchObject({
    status: 'check',
    detail: expect.stringContaining(reason),
  })
  if (_case === 'the wrong unit ID') expect(checked.rows[1].status).toBe('check')
  expect(checked.selected.size).toBe(0)
  await checked.commit()
  expect((await attachments()).totalDocs).toBe(before)
})

it('still places a legacy Quick Check by number', async () => {
  const checked = await upload([new File([pdf], `${legacyPrefix}_L3_QuickCheck.pdf`)])
  expect(checked.rows[0]).toMatchObject({
    status: 'new',
    sentence: expect.stringContaining('Lesson 3'),
  })
  await checked.commit()
  expect((await attachments(legacyPlanId)).docs).toEqual([
    expect.objectContaining({ kind: 'quick-check', lessonNumber: 3 }),
  ])
})
