/**
 * Issue 1326: what the Classroom Navigator list costs with a full grade (771 presentations) in a real
 * database, for one caller and for five at once. It prints the figures and fails if the list again
 * holds the grade's presentations in memory. "Before" is the one read the list used to make.
 *
 * The presentations are SQL copies of the pilot lessons 1 and 9, all on one lesson plan. An import of
 * that many takes many minutes; the copies take seconds.
 */
import { setFlagsFromString } from 'node:v8'
import { runInNewContext } from 'node:vm'
import { sql } from '@payloadcms/db-postgres'
import { handleEndpoints } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { deckInputFields } from '../../src/decks/renderVersion'
import { storeDeckAids, storeDeckSpec } from '../../src/decks/storage'
import lessonNineSpec from '../../src/decks/vendor/fixtures/L9.spec.json'
import { checkPreparedItems } from '../../src/ingest/schoolSetup/preparedItems'
import config from '../../src/payload.config'
import { drizzleOf, rowsOf } from '../helpers/db'
import { MARK, minimalBundleContent, setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { randomIdSeed } from '../helpers/pilotV2Fixture'

const PRESENTATIONS = 771
const COPY = `${MARK}memory-copy`

let fx: RoleFixture
let token: string
let planVersionId: number
const query = async <T>(statement: unknown) =>
  rowsOf<T>(await drizzleOf(fx.payload).execute(statement))

/** Copy the nested rows of `template` for each of its copies, a table at a time, parents first. */
async function copyNested(template: number, parent: string, parentIds: string) {
  const children = await query<{ name: string }>(sql`
    SELECT c.conrelid::regclass::text AS name
    FROM pg_constraint c
    JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
    WHERE c.contype = 'f' AND c.confrelid = ${parent}::text::regclass AND a.attname = '_parent_id'
  `)
  const newParent = parent === 'deck_versions' ? 'v.id' : `r._parent_id || '-' || v.id`
  for (const { name } of children) {
    await query(sql`
      INSERT INTO ${sql.raw(name)}
      SELECT c.* FROM ${sql.raw(name)} r
      CROSS JOIN deck_versions v
      CROSS JOIN LATERAL jsonb_populate_record(
        r, jsonb_build_object('id', r.id || '-' || v.id, '_parent_id', ${sql.raw(newParent)})
      ) c
      WHERE r._parent_id IN (${sql.raw(parentIds)}) AND v.change_note = ${`${COPY} ${template}`}
    `)
    await copyNested(template, name, `SELECT id FROM ${name} WHERE _parent_id IN (${parentIds})`)
  }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
  const { payload } = fx
  const login = await payload.login({
    collection: 'users',
    data: { email: fx.users.teacher.email, password: fx.password },
  })
  token = login.token!

  const content = minimalBundleContent()
  const seed = randomIdSeed()
  const unitId = `ARES-U-${seed}00`
  const lessonId = `ARES-L-${seed}01`
  const planVersion = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      title: fx.plan.title,
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      semver: '2.0.0',
      meta: { ...content.meta, unitId },
      lessons: [{ ...content.lessons[0]!, lessonId, number: 1 }],
    } as never,
  })
  planVersionId = planVersion.id
  await payload.update({
    collection: 'lesson-plans',
    id: fx.plan.id,
    data: { aresUnitId: unitId, aresLessons: [{ lessonId }], officialVersion: planVersionId },
  })
  await query(sql`
    INSERT INTO lesson_bundle_versions_lessons
    SELECT c.* FROM lesson_bundle_versions_lessons r
    CROSS JOIN generate_series(2, ${PRESENTATIONS}::int) n
    CROSS JOIN LATERAL jsonb_populate_record(r, jsonb_build_object(
      'id', r.id || '-' || n, '_order', n, 'number', n,
      'title', r.title || n, 'lesson_id', r.lesson_id || '-' || n
    )) c
    WHERE r._parent_id = ${planVersionId}
  `)

  const deck = await payload.create({
    collection: 'decks',
    data: {
      title: 'Lesson 1',
      lessonPlan: fx.plan.id,
      subjectGrade: fx.subjectGrade.id,
      substrandId: content.meta.substrand_id,
      lessonNumber: 1,
      importFingerprint: 'fixture',
    },
  })
  const templates: number[] = []
  for (const [index, spec] of [pilotDeckSpec(), lessonNineSpec].entries()) {
    const aids = {
      aids: [
        {
          kind: 'reference_sheet',
          title: 'Reference sheet',
          slide: spec.slides[0]!.title,
          intro: spec.lesson_oneliner,
          sections: [{ heading: 'Materials', text: spec.glance.materials.join('\n') }],
        },
      ],
    }
    const version = await payload.create({
      collection: 'deck-versions',
      data: {
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: `1.0.${index}`,
        spec: storeDeckSpec(spec),
        ...storeDeckAids(aids),
      } as never,
    })
    templates.push(version.id)
  }
  await payload.update({
    collection: 'decks',
    id: deck.id,
    data: { officialVersion: templates[0] },
  })

  await query(sql`
    INSERT INTO decks
      (title, lesson_plan_id, subject_grade_id, substrand_id, lesson_number, import_fingerprint)
    SELECT ${COPY}, lesson_plan_id, subject_grade_id, substrand_id, n, 'fixture'
    FROM decks CROSS JOIN generate_series(2, ${PRESENTATIONS}::int) n WHERE id = ${deck.id}
  `)
  for (const [index, template] of templates.entries()) {
    await query(sql`
      INSERT INTO deck_versions
      SELECT c.* FROM deck_versions r
      JOIN decks d ON d.title = ${COPY} AND d.lesson_number::int % 2 = ${index}::int
      CROSS JOIN LATERAL jsonb_populate_record(r, jsonb_build_object(
        'id', nextval(pg_get_serial_sequence('deck_versions', 'id')),
        'uid', NULL, 'deck_id', d.id, 'change_note', ${`${COPY} ${template}`}::text
      )) c
      WHERE r.id = ${template}
    `)
    await copyNested(template, 'deck_versions', String(template))
  }
  await query(sql`
    UPDATE decks SET official_version_id = v.id
    FROM deck_versions v WHERE v.deck_id = decks.id AND decks.title = ${COPY}
  `)
  await query(sql`ANALYZE`)
}, 300_000)

afterAll(async () => {
  if (!fx) return
  // By SQL first: the ordinary delete keeps a copy of every presentation in Recently deleted.
  await query(sql`DELETE FROM deck_versions WHERE change_note LIKE ${`${COPY}%`}`)
  await query(sql`DELETE FROM decks WHERE title = ${COPY}`)
  await query(sql`
    DELETE FROM lesson_bundle_versions_lessons WHERE _parent_id = ${planVersionId ?? 0} AND _order > 1
  `)
  await fx.teardown()
}, 300_000)

async function list() {
  const response = await handleEndpoints({
    config,
    request: new Request('http://localhost:3001/api/v1/classroom/current', {
      headers: { Cookie: `payload-token=${token}`, 'Sec-Fetch-Site': 'same-origin' },
    }),
  })
  const text = await response.text()
  expect(response.status, text.slice(0, 500)).toBe(200)
  const { units } = JSON.parse(text) as { units: { lessons: { presentation: object | null }[] }[] }
  return units
}

it('measures the setup completion check for a full grade of presentations', async () => {
  const versions = await query<{ id: number }>(sql`
    SELECT official_version_id AS id FROM decks WHERE lesson_plan_id = ${fx.plan.id}
  `)
  expect(versions).toHaveLength(PRESENTATIONS)
  const began = performance.now()
  const result = await checkPreparedItems(
    fx.payload,
    [],
    versions.map(({ id }) => id),
  )
  console.log(
    `Setup completion check, ${PRESENTATIONS} presentations: ${(performance.now() - began).toFixed(1)} ms`,
  )
  // The benchmark fixture creates database rows without prewarming their exports.
  expect(result).toEqual({ total: PRESENTATIONS, notPreparedCount: PRESENTATIONS })
}, 60_000)

it('holds a few presentations in memory for a full grade, for one caller or five', async () => {
  setFlagsFromString('--expose-gc')
  const gc = runInNewContext('gc') as () => void
  const MB = 1_000_000
  const { find } = fx.payload
  let inUse = 0
  let processPeak = 0
  let reads = 0
  let versionsRead = 0
  /** What is really held now: the garbage goes first. */
  const sample = () => {
    processPeak = Math.max(processPeak, process.memoryUsage().rss)
    gc()
    inUse = Math.max(inUse, process.memoryUsage().heapUsed)
  }
  // ⚑ Not `vi.spyOn`: a spy keeps every result it returned, here the whole grade's presentations.
  fx.payload.find = (async (args: Parameters<typeof find>[0]) => {
    const result = await find(args)
    if (args.collection === 'deck-versions') {
      versionsRead += result.docs.length
      // `result` is still held here, as the list holds it.
      if (reads++ % 10 === 0) sample()
    }
    return result
  }) as typeof find
  const measure = async (name: string, work: () => Promise<unknown>) => {
    gc()
    const start = process.memoryUsage()
    inUse = processPeak = reads = versionsRead = 0
    const began = performance.now()
    await work()
    const seconds = (performance.now() - began) / 1000
    sample()
    const held = (inUse - start.heapUsed) / MB
    console.log(
      `${name}: ${seconds.toFixed(1)} s, ${held.toFixed(0)} MB more in use at the peak, ` +
        `process ${(start.rss / MB).toFixed(0)} -> ${(processPeak / MB).toFixed(0)} MB, ` +
        `${versionsRead} presentations read`,
    )
    return { held, versionsRead }
  }
  // Rewrites each row as it is, so every kept tag is out of date.
  const forget = () => query(sql`UPDATE deck_versions SET semver = semver`)
  try {
    let first: unknown
    const one = await measure('After, 1 call', async () => (first = await list()))
    const listed = (first as Awaited<ReturnType<typeof list>>)
      .flatMap(({ lessons }) => lessons)
      .filter(({ presentation }) => presentation)
    expect(listed.length).toBeGreaterThanOrEqual(PRESENTATIONS)
    expect(one.versionsRead).toBe(listed.length)

    await forget()
    const five = await measure('After, 5 calls at once', async () => {
      for (const answer of await Promise.all(Array.from({ length: 5 }, list)))
        expect(answer).toEqual(first)
    })
    expect(five.versionsRead).toBe(one.versionsRead)
    const kept = await measure('After, next call', async () => expect(await list()).toEqual(first))
    expect(kept.versionsRead).toBe(0)

    const before = await measure('Before, 1 call (its one read)', () =>
      fx.payload.find({
        collection: 'deck-versions',
        where: { subjectGrade: { equals: fx.subjectGrade.id } },
        select: { deck: true, createdAt: true, ...deckInputFields },
        depth: 0,
        pagination: false,
        overrideAccess: true,
        showHiddenFields: true,
      }),
    )
    expect(before.versionsRead).toBeGreaterThanOrEqual(PRESENTATIONS)
    expect(one.held).toBeLessThan(before.held / 4)
    expect(five.held).toBeLessThan(before.held / 4)
  } finally {
    fx.payload.find = find
  }
}, 600_000)
