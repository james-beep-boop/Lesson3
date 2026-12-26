/**
 * Most edited (issue 1295) on the real database: what a save records, the backfill of the versions
 * saved before that, and the counts. Lesson plans: `mostEditedPlans.int.spec.ts`. Endpoint refusals: `tests/http/mostEdited.http.spec.ts`.
 *
 * The counted versions of one presentation, all based on the import 1.0.0 unless it says otherwise:
 *   editor        1.1.1  slide 2           Mistake
 *   editor        1.1.2  slides 2 and 3    Mistake, Unclear
 *   editor        1.1.3  slide 2           no reason
 *   subjectAdmin  1.1.4  slide 3           Idea
 *   (deleted)     1.1.5  slide 3           no reason
 *   editor        2.0.1  slide 2           Too long, based on the import 2.0.0
 *   editor        1.1.6  slide 4           no reason, two years ago
 *   editor        1.1.7  slide 2           no reason
 */
import { vi } from 'vitest'

vi.hoisted(() => {
  process.env.QUERY_COUNT = '1'
})

import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DeckVersions } from '../../src/collections/DeckVersions'
import { storeDeckSpec } from '../../src/decks/storage'
import type { SearchParams } from '../../src/lib/countedLists'
import type { PostTag } from '../../src/lib/discussionText'
import { EDITED_SLIDES, editedView, readMostEdited } from '../../src/lib/mostEdited'
import { mostEditedCsv } from '../../src/lib/mostEditedCsv'
import { countQueries } from '../../src/lib/queryCount'
import { relId } from '../../src/lib/relId'
import { rowsOf } from '../../src/lib/txDb'
import { backfillSavedChanges } from '../../src/migrations/20261226_163702_saved_version_changes'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
let payload: Payload
const spec = pilotDeckSpec()

const newDeck = async (lessonNumber: number) =>
  (
    await payload.create({
      collection: 'decks',
      data: {
        title: `${MARK}Lesson ${lessonNumber} deck`,
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: fx.version.meta!.substrand_id!,
        lessonNumber,
        importFingerprint: `${MARK}most-edited-${lessonNumber}`,
      },
    })
  ).id

/** A stored version, as the system writes one. Without an author and a source it is an import. */
const newVersion = async (deck: number, semver: string, data: Partial<DeckVersion> = {}) =>
  (
    await payload.create({
      collection: 'deck-versions',
      data: {
        deck,
        subjectGrade: fx.subjectGrade.id,
        semver,
        spec: storeDeckSpec(spec) as DeckVersion['spec'],
        ...data,
      },
    })
  ).id

const stored = (id: number) =>
  payload.findByID({
    collection: 'deck-versions',
    id,
    depth: 0,
    showHiddenFields: true,
  }) as Promise<DeckVersion>

/** Save as new version through the real endpoint, with `titles` by slide number and `more` form parts. */
async function save(
  role: RoleKey,
  sourceId: number,
  titles: Record<number, string>,
  { document = {}, form = [] }: { document?: object; form?: [string, string][] } = {},
) {
  const source = (await payload.findByID({
    collection: 'deck-versions',
    id: sourceId,
    depth: 0,
  })) as DeckVersion
  const slides = source.spec!.slides!.map((slide, index) => ({
    ...slide,
    title: titles[index + 1] ?? slide.title,
  }))
  const body = new FormData()
  body.set('data', JSON.stringify({ ...source, spec: { ...source.spec, slides }, ...document }))
  for (const [name, value] of form) body.append(name, value)
  const endpoint = (DeckVersions.endpoints || []).find(({ path }) => path === '/:id/save-as-new')!
  const req = await createLocalReq({ user: { ...fx.users[role], collection: 'users' } }, payload)
  Object.assign(req, {
    headers: new Headers(),
    routeParams: { id: String(sourceId) },
    query: {},
    formData: async () => body,
  })
  const response = await endpoint.handler(req)
  const result = await response.json()
  expect(response.status, JSON.stringify(result)).toBe(200)
  return stored(result.id)
}

/** The change fields of a version, as this suite compares them. */
const change = (version: DeckVersion) => ({
  slides: version.changedSlides ?? [],
  unknown: Boolean(version.changeCountUnknown),
  release: version.releaseBase ?? null,
  tags: version.changeTags ?? [],
  note: version.changeNote ?? null,
})
const fingerprint = (name: string) => `ares-deck-v1:sha256:${MARK}${name}`
const NO_CHANGE = { slides: [], unknown: false, release: null, tags: [], note: null }

/** Most edited for the fixture's subject, all time unless `params` says otherwise. */
const read = async (params: SearchParams = {}, role: RoleKey = 'teacher') =>
  (await readMostEdited(
    payload,
    fx.users[role],
    EDITED_SLIDES,
    editedView({ period: 'all', subject: String(fx.subject.id), ...params }),
  ))!
/** The counted presentation's rows, each as "release version slide": different teachers, edits. */
const counts = async (params: SearchParams = {}) =>
  (await read(params)).rows
    .filter(({ item }) => item.parent === counted)
    .map(({ item, teachers, edits, label }) => [
      `${label.split(' · ').at(-1)} slide ${item.part}`,
      teachers,
      edits,
    ])

let counted: number
let firstImport: number
let secondImport: number

beforeAll(async () => {
  fx = await setupRoleFixture()
  payload = fx.payload
  counted = await newDeck(1)
  firstImport = await newVersion(counted, '1.0.0')
  secondImport = await newVersion(counted, '2.0.0', { sourceVersion: firstImport })
  await drizzleOf(payload).execute(
    sql`UPDATE deck_versions SET release_fingerprint = ${fingerprint('second')} WHERE id = ${secondImport}`,
  )
  const edit = (
    semver: string,
    role: RoleKey | null,
    changedSlides: number[],
    changeTags: PostTag[] = [],
    releaseBase = firstImport,
  ) =>
    newVersion(counted, semver, {
      author: role && fx.users[role].id,
      sourceVersion: releaseBase,
      changedSlides,
      changeTags,
      changeNote: 'Only for readers of this version.',
      releaseBase,
    })
  await edit('1.1.1', 'editor', [2], ['mistake'])
  await edit('1.1.2', 'editor', [2, 3], ['mistake', 'unclear'])
  await edit('1.1.3', 'editor', [2])
  await edit('1.1.4', 'subjectAdmin', [3], ['idea'])
  await edit('1.1.5', null, [3])
  await edit('2.0.1', 'editor', [2], ['too-long'], secondImport)
  await edit('1.1.7', 'editor', [2])
  const old = await edit('1.1.6', 'editor', [4])
  await drizzleOf(payload).execute(
    sql`UPDATE deck_versions SET created_at = now() - interval '2 years' WHERE id = ${old}`,
  )
}, 120_000)

// Teardown deletes every presentation version this suite made (about 2 s alone). Under the whole
// int suite on a busy machine it passed Vitest's 10 s hook default, failing a green run (agentd, e212fff).
afterAll(async () => {
  await fx?.teardown()
}, 60_000)

describe('what a save records', () => {
  it('the changed slides, the release and the reason, never what the request says they are', async () => {
    const deck = await newDeck(2)
    const imported = await newVersion(deck, '1.0.0')
    const first = await save(
      'editor',
      imported,
      { 2: 'Cells up close' },
      {
        // Forged in the document and as form fields: none of it is taken.
        document: {
          changedSlides: [9],
          releaseBase: 999,
          changeCountUnknown: true,
          changeTags: ['idea'],
          changeNote: 'Forged',
        },
        form: [
          ['changedSlides', '9'],
          ['releaseBase', '999'],
          ['changeTags', 'mistake'],
          ['changeTags', 'unclear'],
          ['changeNote', ' The unit was wrong. '],
        ],
      },
    )
    expect(change(first)).toEqual({
      slides: [2],
      unknown: false,
      release: imported,
      tags: ['mistake', 'unclear'],
      note: 'The unit was wrong.',
    })

    // Saved from that one, without a reason. Its reason is not copied, and the release is the same.
    const second = await save('subjectAdmin', first.id, { 1: 'Start here', 3: 'Look again' })
    expect(change(second)).toEqual({
      slides: [1, 3],
      unknown: false,
      release: imported,
      tags: [],
      note: null,
    })
    expect(relId(second.sourceVersion)).toBe(first.id)
    // The import itself is not an edit.
    expect(change(await stored(imported))).toEqual(NO_CHANGE)
  }, 180_000)

  it('the release, also when the version between was deleted and nothing was recorded on its child', async () => {
    const deck = await newDeck(5)
    const imported = await newVersion(deck, '1.0.0')
    const author = fx.users.editor.id
    const deleted = await newVersion(deck, '1.0.1', { author, sourceVersion: imported })
    const left = await newVersion(deck, '1.0.2', { author, sourceVersion: deleted })
    await drizzleOf(payload).execute(sql`DELETE FROM deck_versions WHERE id = ${deleted}`)
    expect((await stored(left)).sourceVersion).toBeNull()
    expect(change(await save('editor', left, { 4: 'Clearer' }))).toMatchObject({
      slides: [4],
      release: imported,
    })
  }, 180_000)
})

describe('the backfill', () => {
  it('fills the versions people saved before, and no import', async () => {
    const deck = await newDeck(3)
    const retitled = (titles: Record<number, string>) =>
      storeDeckSpec({
        ...spec,
        slides: spec.slides.map((slide, index) => ({
          ...slide,
          title: titles[index + 1] ?? slide.title,
        })),
      }) as DeckVersion['spec']
    const author = fx.users.editor.id
    const imported = await newVersion(deck, '1.0.0')
    const first = await newVersion(deck, '1.0.1', {
      author,
      sourceVersion: imported,
      spec: retitled({ 2: 'Two!' }),
    })
    const second = await newVersion(deck, '1.0.2', {
      author,
      sourceVersion: first,
      spec: retitled({ 1: 'One!', 2: 'Two!', 3: 'Three!' }),
    })
    const shorter = await newVersion(deck, '1.0.3', {
      author,
      sourceVersion: second,
      spec: storeDeckSpec({ ...spec, slides: spec.slides.slice(1) }) as DeckVersion['spec'],
    })
    const release = await newVersion(deck, '2.0.0', { sourceVersion: first })
    await drizzleOf(payload).execute(
      sql`UPDATE deck_versions SET release_fingerprint = ${fingerprint('third')} WHERE id = ${release}`,
    )
    // A second deck, where a version between was deleted, and a third, where the import was.
    const chain = async (number: number) => {
      const of = await newDeck(number)
      const start = await newVersion(of, '1.0.0')
      const versions = [start]
      for (const semver of ['1.0.1', '1.0.2', '1.0.3'])
        versions.push(
          await newVersion(of, semver, {
            author,
            sourceVersion: versions.at(-1),
            spec: retitled({}),
          }),
        )
      return versions
    }
    const between = await chain(6)
    const noImport = await chain(7)
    await drizzleOf(payload).execute(
      sql`DELETE FROM deck_versions WHERE id IN (${between[1]}, ${noImport[0]}, ${noImport[2]})`,
    )
    // Saved from what was left of the third deck, so there are two chains of the one release.
    const later = await newVersion(relId((await stored(noImport[1]!)).deck)!, '1.0.4', {
      author,
      sourceVersion: noImport[1],
    })
    const last = await newVersion(relId((await stored(noImport[3]!)).deck)!, '1.0.5', {
      author,
      sourceVersion: noImport[3],
    })
    const ids = [imported, first, second, shorter, release]
    const before = await Promise.all(ids.map(async (id) => (await stored(id)).updatedAt))

    // The backfill fills every version there is, so it runs in a transaction that is rolled back, on a
    // table emptied as the migration finds it.
    type Db = ReturnType<typeof drizzleOf>
    const rolledBack = new Error('rolled back')
    const db = drizzleOf(payload) as Db & {
      transaction: (run: (tx: Db) => Promise<void>) => Promise<void>
    }
    await expect(
      db.transaction(async (tx) => {
        await tx.execute(sql`DELETE FROM deck_versions_numbers`)
        await tx.execute(
          sql`UPDATE deck_versions SET release_base = NULL, change_count_unknown = NULL`,
        )
        await backfillSavedChanges({ db: tx, payload, req: {} } as never)
        const rows = rowsOf(
          await tx.execute(sql`
            SELECT v.id, v.release_base, v.change_count_unknown, v.change_note,
                   ARRAY(SELECT n.number::integer FROM deck_versions_numbers n
                          WHERE n.parent_id = v.id AND n.path = 'changedSlides'
                          ORDER BY n."order") AS slides
              FROM deck_versions v WHERE v.deck_id = ${deck} ORDER BY v.id`),
        )
        expect(
          rows.map((row) => [
            Number(row.id),
            row.release_base == null ? null : Number(row.release_base),
            row.change_count_unknown,
            row.slides,
            row.change_note,
          ]),
        ).toEqual([
          [imported, null, null, [], null],
          [first, imported, false, [2], null],
          [second, imported, false, [1, 3], null],
          [shorter, imported, true, [], null],
          [release, null, null, [], null],
        ])
        const releases = rowsOf(
          await tx.execute(sql`
            SELECT id, release_base FROM deck_versions
             WHERE id IN (${between[3]}, ${later}, ${last}) ORDER BY id`),
        )
        expect(releases.map((row) => [Number(row.id), Number(row.release_base)])).toEqual([
          [between[3], between[0]],
          [later, noImport[1]],
          [last, noImport[1]],
        ])
        throw rolledBack
      }),
    ).rejects.toBe(rolledBack)
    expect(await Promise.all(ids.map(async (id) => (await stored(id)).updatedAt))).toEqual(before)
  }, 60_000)

  it('writes what Payload reads back', async () => {
    const deck = await newDeck(4)
    const imported = await newVersion(deck, '1.0.0')
    const edited = await newVersion(deck, '1.0.1', { sourceVersion: imported })
    await drizzleOf(payload).execute(sql`
      INSERT INTO deck_versions_numbers (parent_id, path, number, "order")
      VALUES (${edited}, 'changedSlides', 4, 1), (${edited}, 'changedSlides', 6, 2)`)
    expect((await stored(edited)).changedSlides).toEqual([4, 6])
  })
})

describe('the counts', () => {
  it('by different teachers, or by total edits, and never adds two releases together', async () => {
    // A deleted account's edit of slide 3 counts, but adds no teacher.
    expect(await counts()).toEqual([
      ['v1.0.0 slide 3', 2, 3],
      ['v1.0.0 slide 2', 1, 4],
      ['v2.0.0 slide 2', 1, 1],
      ['v1.0.0 slide 4', 1, 1],
    ])
    expect(await counts({ by: 'edits' })).toEqual([
      ['v1.0.0 slide 2', 1, 4],
      ['v1.0.0 slide 3', 2, 3],
      ['v2.0.0 slide 2', 1, 1],
      ['v1.0.0 slide 4', 1, 1],
    ])
  })

  it('counts only the edits with the chosen reason', async () => {
    expect(await counts({ tag: 'mistake' })).toEqual([
      ['v1.0.0 slide 2', 1, 2],
      ['v1.0.0 slide 3', 1, 1],
    ])
    expect(await counts({ tag: 'too-long' })).toEqual([['v2.0.0 slide 2', 1, 1]])
  })

  it('counts each reason in its own column', async () => {
    const { rows } = await read()
    const at = (release: number, part: number) =>
      rows.find(({ item }) => item.release === release && item.part === part)!.tags
    expect(at(firstImport, 2)).toEqual({ mistake: 2, unclear: 1, 'too-long': 0, idea: 0 })
    expect(at(firstImport, 3)).toEqual({ mistake: 1, unclear: 1, 'too-long': 0, idea: 1 })
    expect(at(secondImport, 2)).toEqual({ mistake: 0, unclear: 0, 'too-long': 1, idea: 0 })
  })

  it('goes by when the version was saved, and by grade', async () => {
    const thisYear = (await counts({ period: 'year' })).map(([name]) => name)
    expect(thisYear).not.toContain('v1.0.0 slide 4')
    expect(await counts({ grade: '9' })).toEqual([])
  })

  it('names a row as Most discussed does', async () => {
    const { rows } = await read()
    const row = rows.find(({ item }) => item.release === secondImport)!
    expect(row.label).toMatch(/^.+ · Grade 12 · .+ · Lesson 1 · Slide 2 · v2\.0\.0$/)
  })
})

describe('who can open the versions behind a row', () => {
  const versionsAs = async (role: RoleKey) => {
    const { rows } = await read({}, role)
    const row = rows.find(({ item }) => item.release === firstImport && item.part === 3)!
    return (
      await payload.find({
        collection: 'deck-versions',
        // The query of `discuss/most-edited/versions/page.tsx`.
        where: { id: { in: row.versions } },
        sort: ['-createdAt', '-id'],
        select: { semver: true },
        depth: 0,
        pagination: false,
        overrideAccess: false,
        user: fx.users[role],
      })
    ).docs.map(({ semver }) => semver)
  }

  it('only a reader of them gets a link, and finds exactly the versions that changed the slide', async () => {
    for (const role of ['siteAdmin', 'subjectAdmin', 'editor'] as const) {
      const { rows } = await read({}, role)
      expect(rows.every(({ href }) => href?.startsWith('/discuss/most-edited/versions?'))).toBe(
        true,
      )
      expect((await versionsAs(role)).sort(), role).toEqual(['1.1.2', '1.1.4', '1.1.5'])
    }
    const { rows } = await read({}, 'teacher')
    expect(rows.length).toBeGreaterThan(0)
    expect(rows.map(({ href }) => href).filter(Boolean)).toEqual([])
    expect(await versionsAs('teacher')).toEqual([])
  })
})

describe('the query', () => {
  it('is one statement for the slides of the page, and four for the CSV file', async () => {
    const view = editedView({ period: 'all', subject: String(fx.subject.id) })
    const { queries: page } = await countQueries(() => read())
    expect(page).toBe(1)
    const { queries: csv, result } = await countQueries(() =>
      mostEditedCsv(payload, fx.users.siteAdmin, view, { name: null, code: null }),
    )
    // The slides, the lesson plans with their lessons' older keys, and the lessons' names.
    expect(csv).toBe(4)
    expect(result.split('\r\n').length).toBeGreaterThan(5)
    // Each release by its worldwide key: its fingerprint, or the import's own id from before those.
    expect(result).toContain(`,${fingerprint('second')},2,,1,1,`)
    expect(result).toContain(`,${(await stored(firstImport)).uid},2,,1,4,`)
    // A note stays with its version.
    expect(result).not.toContain('Only for readers of this version.')
  })
})
