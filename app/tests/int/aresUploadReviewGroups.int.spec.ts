/**
 * Issue 908: the review's groups for one whole-grade package, as the real checker reports it over
 * presentations already on the site. Changed presentations with their pictures and handouts form one
 * question; presentations whose lesson plans aren't here are one group by sub-strand; a presentation
 * that couldn't be read is named with the files that would have gone with it; build logs and Mac
 * system files are skipped. Requires a DB.
 */
import JSZip from 'jszip'
import { createLocalReq } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, expect, it } from 'vitest'

import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import lessonNineSpec from '../../src/decks/vendor/fixtures/L9.spec.json'
import { deckArtIds } from '../../src/decks/spec'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { filesPhrase, reviewGroups, skippedPhrase } from '../../src/ingest/aresUpload/reviewGroups'
import {
  changedUnanswered,
  selectedRows,
  versionUnanswered,
} from '../../src/ingest/aresUpload/selection'
import type { UploadChoices, UploadRow } from '../../src/ingest/aresUpload/types'
import { relId } from '../../src/lib/relId'
import { MARK, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { pilotV2Release, withAresIds } from '../helpers/pilotV2Fixture'

let fx: RoleFixture

const folder = 'pkg/Biology/SS98.908_Cell_Structure'
const physics = 'pkg/Physics/SS1.1_Measurement'
const chemistry = 'pkg/Chemistry/SS2.3_Acids_and_Bases'
const lessonPlan = withAresIds({
  ...planFixture,
  META: {
    ...planFixture.META,
    substrand_id: '98.908',
    substrand_name: `${MARK}Review groups`,
    filePrefix: `${MARK}Review_groups_98_908`,
    titleDoc: `${MARK}Review groups`,
  },
  FINAL_EXPLANATION: null,
})
const presentation = (spec: Record<string, unknown>, lesson: number, note?: string) => ({
  ...spec,
  unitId: lessonPlan.META.unitId,
  lessonId: lessonPlan.LESSONS[lesson - 1]!.lessonId,
  ...(note ? { lesson_oneliner: note } : {}),
})
const handouts = (spec: { slides: { title?: unknown }[] }, intro: string) => ({
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Cells',
      slide: spec.slides[0]!.title,
      intro,
      sections: [],
    },
  ],
})
const specs = { 1: pilotDeckSpec(), 9: lessonNineSpec } as const
const artIds = [...new Set([...deckArtIds(specs[1]), ...deckArtIds(specs[9])])].filter(Boolean)
const png = (background: string) =>
  sharp({ create: { width: 8, height: 8, channels: 3, background } })
    .png()
    .toBuffer()

/** The Biology sub-strand's plan, two presentations, their handouts and pictures. */
async function biology(zip: JSZip, revised?: string) {
  zip.file(
    `${folder}/plan.json`,
    JSON.stringify({
      ...lessonPlan,
      META: { ...lessonPlan.META, subject: fx.subject.name, grade: fx.subjectGrade.grade },
    }),
  )
  for (const lesson of [1, 9] as const) {
    const name = `L${String(lesson).padStart(2, '0')}`
    zip.file(
      `${folder}/${name}.spec.json`,
      JSON.stringify(presentation(specs[lesson], lesson, revised)),
    )
    zip.file(
      `${folder}/${name}.aids.json`,
      JSON.stringify(handouts(specs[lesson], revised ?? 'Compare the cells.')),
    )
  }
  const picture = await png(revised ? '#c62828' : '#2e7d32')
  for (const id of artIds) zip.file(`${folder}/art/${id}.png`, picture)
  return zip
}

/** Reads and checks a ZIP as a Site administrator, the way the endpoint does. */
async function check(zip: JSZip, choices: UploadChoices) {
  const req = await createLocalReq(
    { user: { ...fx.users.siteAdmin, collection: 'users' } },
    fx.payload,
  )
  const upload = await readAresUpload([
    new File([await zip.generateAsync({ type: 'arraybuffer' })], 'grade.zip'),
  ])
  const recheck = () => checkAresUpload(req, upload.inputs, upload.digest, choices)
  const checked = await recheck()
  return { upload, checked, recheck }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const choices = { destinations: {}, replace: [], replaceAll: false }
  const { checked, recheck } = await check(await biology(new JSZip()), choices)
  const { rows } = checked.report
  expect(
    rows.map(({ status }) => status),
    JSON.stringify(rows, null, 2),
  ).toEqual(rows.map(() => 'new'))
  await commitAresUpload(checked, selectedRows(rows, choices), recheck)
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

it('groups a whole-grade package by problem, as the review shows it', async () => {
  const zip = await biology(new JSZip(), 'A revised lesson.')
  // Presentations whose lesson plans are not on the site, in two sub-strands.
  // Titles of their own, so no plan from another test matches them by title either.
  const ownTitles = <T extends { unit_map_titles: string[]; lesson_title_short: string }>(
    spec: T,
    tag: string,
  ) => ({
    ...spec,
    unit_map_titles: spec.unit_map_titles.map((title) => `${MARK}${tag} ${title}`),
    lesson_title_short: `${MARK}${tag} ${spec.lesson_title_short}`,
  })
  const [measurement, acids] = [pilotV2Release(), pilotV2Release()]
  zip.file(
    `${physics}/L01.spec.json`,
    JSON.stringify(ownTitles(measurement[1].spec, 'Measurement')),
  )
  zip.file(`${chemistry}/L01.spec.json`, JSON.stringify(ownTitles(acids[1].spec, 'Acids')))
  zip.file(`${chemistry}/L01.aids.json`, JSON.stringify(acids[1].aids))
  // A presentation that can't be read, its handout and a picture nothing uses.
  zip.file(`${folder}/L05.spec.json`, '{ "slides": [')
  // Its handout names a slide of its own, so it matches no other presentation.
  zip.file(
    `${folder}/L05.aids.json`,
    JSON.stringify(handouts({ slides: [{ title: 'Lesson five opens' }] }, 'Lesson five.')),
  )
  zip.file(`${folder}/art/unused_pic.png`, await png('#000000'))
  // Build logs and Mac system files.
  zip.file(`${folder}/L01.buildlog.json`, JSON.stringify({ steps: [] }))
  zip.file(`${folder}/L09.buildlog.json`, 'not JSON at all')
  zip.file(`__MACOSX/${folder}/._L01.spec.json`, 'junk')
  zip.file(`${folder}/.DS_Store`, 'junk')

  const unanswered: UploadChoices = { destinations: {}, replace: [] }
  const { upload, checked } = await check(zip, unanswered)
  const { rows } = checked.report
  const files = (list: UploadRow[]) => list.map(({ file }) => file.replace('grade.zip/', '')).sort()
  const groups = reviewGroups(rows)
  const debug = JSON.stringify(rows, null, 2)

  // One question for the two changed presentations; their handouts and pictures follow them.
  expect(files(groups.changed?.rows ?? []), debug).toEqual([
    `${folder}/L01.spec.json`,
    `${folder}/L09.spec.json`,
  ])
  expect(groups.changed!.noun).toBe('presentations')
  for (const row of groups.changed!.rows)
    expect(row).toMatchObject({ status: 'replace', planUpdate: expect.any(Object) })
  expect(files(groups.changed!.followers)).toEqual(
    [
      `${folder}/L01.aids.json`,
      `${folder}/L09.aids.json`,
      ...artIds.map((id) => `${folder}/art/${id}.png`),
    ].sort(),
  )
  expect(filesPhrase(groups.changed!.followers)).toBe(`${artIds.length} pictures and 2 handouts`)
  // No answer yet: Import is refused until one is picked, and Update still needs Replace or Add.
  expect(changedUnanswered(rows, unanswered)).toBe(true)
  expect(versionUnanswered(rows, { ...unanswered, replaceAll: true })).toBe(true)
  // Don't update these leaves out the presentations and every file that goes with them.
  const kept = selectedRows(rows, { ...unanswered, replaceAll: false })
  for (const row of [...groups.changed!.rows, ...groups.changed!.followers])
    expect(kept.has(row.id)).toBe(false)

  // Presentations waiting for their lesson plans, by sub-strand.
  expect(files(groups.waiting?.rows ?? []), debug).toEqual([
    `${chemistry}/L01.spec.json`,
    `${physics}/L01.spec.json`,
  ])
  expect(groups.waiting!.substrands).toEqual([
    { name: 'Chemistry 2.3 Acids and Bases', count: 1 },
    { name: 'Physics 1.1 Measurement', count: 1 },
  ])
  expect(files(groups.waiting!.followers)).toEqual([`${chemistry}/L01.aids.json`])

  // The presentation that couldn't be read is named, with its handout and the unused picture.
  expect(files(groups.unreadable?.rows ?? []), debug).toEqual([`${folder}/L05.spec.json`])
  expect(groups.unreadable!.rows[0]!.unreadable).toMatch(/Cell Structure, Lesson 5$/)
  expect(files(groups.unreadable!.followers)).toEqual([
    `${folder}/L05.aids.json`,
    `${folder}/art/unused_pic.png`,
  ])

  // Build logs and Mac files are skipped quietly.
  expect(files(groups.skipped)).toEqual([
    `${folder}/L01.buildlog.json`,
    `${folder}/L09.buildlog.json`,
  ])
  expect(upload.systemJunkSkipped).toBe(2)
  expect(skippedPhrase(groups.skipped, upload.systemJunkSkipped)).toBe(
    'Skipped 2 build logs and 2 hidden Mac system files.',
  )

  // Only the lesson plan, already here, is left; nothing is listed on its own.
  expect(groups.others.map(({ file, status }) => [file, status])).toEqual([
    [`grade.zip/${folder}/plan.json`, 'unchanged'],
  ])
  expect(groups.following.size).toBe(0)
  // Every file is in exactly one place.
  expect(
    [
      ...groups.changed!.rows,
      ...groups.changed!.followers,
      ...groups.waiting!.rows,
      ...groups.waiting!.followers,
      ...groups.unreadable!.rows,
      ...groups.unreadable!.followers,
      ...groups.skipped,
      ...groups.others,
    ].length,
  ).toBe(rows.length)

  // The presentations on the site are the ones imported first.
  const { docs: decks } = await fx.payload.find({
    collection: 'decks',
    where: { substrandId: { equals: '98.908' } },
    depth: 0,
  })
  expect(decks.map(({ lessonNumber }) => lessonNumber).sort()).toEqual([1, 9])
  for (const deck of decks) expect(relId(deck.officialVersion)).toBeDefined()
}, 120_000)
