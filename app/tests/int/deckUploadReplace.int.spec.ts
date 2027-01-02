/**
 * Issue 772: a changed presentation in an ARES upload is no longer deleted and created again. The
 * review's one choice covers it: Replace starts again at 1.0.0 through the shared `replaceSeries`,
 * Add as a new version makes it the next whole version. Either way the presentation keeps its id,
 * uid and lesson, and every version and draft a person made stays exactly as it was. Over a
 * person's Official the new presentation waits, as a lesson plan does (#771).
 */
import { sql } from '@payloadcms/db-postgres'
import { commitTransaction, createLocalReq, initTransaction, killTransaction } from 'payload'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { DeckVersions } from '../../src/collections/DeckVersions'
import { writeImportDeck } from '../../src/decks/importDeck'
import { readDeckSpec } from '../../src/decks/storage'
import planFixture from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import specFixture from '../../src/decks/vendor/fixtures/L9.spec.json'
import { ingestItems } from '../../src/ingest'
import { checkAresUpload } from '../../src/ingest/aresUpload/check'
import { commitAresUpload } from '../../src/ingest/aresUpload/commit'
import { readAresUpload } from '../../src/ingest/aresUpload/inputs'
import { selectedRows } from '../../src/ingest/aresUpload/selection'
import type { UploadChoices } from '../../src/ingest/aresUpload/types'
import type { PlanUpdate } from '../../src/ingest/releaseDecision'
import { listDeletedItems } from '../../src/lib/deletedItems'
import { start } from '../../src/lib/editRecovery/kernel'
import { relId } from '../../src/lib/relId'
import { deckSeries, versionRoundNote } from '../../src/lib/versionSeries'
import type { Deck, DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { setRecoveryContent } from '../helpers/editRecovery'
import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'

const OLDER = 'Based on an older presentation'
const DRAFT = { spec: { lesson_oneliner: 'A note the teacher has not saved yet.' } }
const jsonFile = (name: string, data: unknown) => new File([JSON.stringify(data)], name)
const revised = (note: string) => ({ ...specFixture, lesson_oneliner: note })
const lessonNineAids = {
  aids: [
    {
      kind: 'reference_sheet',
      title: 'Plants',
      slide: specFixture.slides[0].title,
      intro: 'Compare the plant cells.',
      sections: [],
    },
  ],
}
const REPLACED = /^This is the presentation that was replaced on .+\. Nothing was imported\.$/
let fx: RoleFixture

const caller = (role: RoleKey = 'siteAdmin') =>
  createLocalReq({ user: { ...fx.users[role], collection: 'users' } }, fx.payload)

const storedDeck = (id: number) =>
  fx.payload.findByID({
    collection: 'decks',
    id,
    depth: 0,
    showHiddenFields: true,
  }) as Promise<Deck>
const storedVersion = (id: number) =>
  fx.payload.findByID({
    collection: 'deck-versions',
    id,
    depth: 0,
    showHiddenFields: true,
  }) as Promise<DeckVersion>

/** Whether `role` reads this presentation version by id with their own access. */
async function reads(role: RoleKey, id: number) {
  try {
    await fx.payload.findByID({
      collection: 'deck-versions',
      id,
      depth: 0,
      overrideAccess: false,
      user: fx.users[role],
    })
    return true
  } catch (error) {
    expect((error as { status?: number }).status).toBe(404)
    return false
  }
}

async function draftRows(versionId: number) {
  const result = (await drizzleOf(fx.payload).execute(sql`
    SELECT id, user_id, revision, retired_at, content FROM edit_recovery
    WHERE deck_version_id = ${versionId} ORDER BY id
  `)) as { rows?: unknown[] } | unknown[]
  return Array.isArray(result) ? result : (result.rows ?? [])
}

/** Check and commit an upload as a Site administrator, the way the endpoint does. */
async function upload(files: File[], choices: UploadChoices) {
  const req = await caller()
  const { inputs, digest } = await readAresUpload(files)
  const check = () => checkAresUpload(req, inputs, digest, choices)
  const checked = await check()
  const { rows } = checked.report
  return {
    report: checked.report,
    rows,
    commit: () => commitAresUpload(checked, selectedRows(rows, choices), check),
  }
}

/** Save as new version through the real endpoint, as a Teacher with editing access. */
async function saveFrom(sourceId: number, oneliner: string) {
  const source = (await fx.payload.findByID({
    collection: 'deck-versions',
    id: sourceId,
    depth: 0,
    overrideAccess: true,
  })) as DeckVersion
  const save = (DeckVersions.endpoints || []).find(({ path }) => path === '/:id/save-as-new')!
  const req = await caller('editor')
  const form = new FormData()
  form.set(
    'data',
    JSON.stringify({ ...source, spec: { ...source.spec, lesson_oneliner: oneliner } }),
  )
  Object.assign(req, {
    headers: new Headers(),
    routeParams: { id: String(source.id) },
    query: {},
    formData: async () => form,
  })
  const response = await save.handler(req)
  const body = await response.json()
  expect(response.status, JSON.stringify(body)).toBe(200)
  return storedVersion(body.id)
}

/**
 * A lesson plan with an imported presentation for Lesson 9 (Official 1.0.0), a teacher's saved
 * 1.0.1 and the teacher's draft on the Official holding unsaved work.
 */
async function seed(substrand: string, files = [jsonFile('L9.spec.json', specFixture)]) {
  const [plan] = await ingestItems(fx.payload, [
    {
      name: `${substrand}.json`,
      extract: () => ({
        ...planFixture,
        META: {
          ...planFixture.META,
          subject: fx.subject.name,
          grade: fx.subjectGrade.grade,
          substrand_id: substrand,
          filePrefix: `${MARK}G${fx.subjectGrade.grade}_${substrand}`,
          titleDoc: `${MARK}Cell Structure ${substrand}`,
        },
      }),
    },
  ])
  const destinations = { '1': { plan: plan.id, lesson: 9 } }
  const first = await upload(files, {
    destinations,
    replace: [],
    replaceAll: false,
  })
  expect(first.rows[0]?.status, JSON.stringify(first.rows)).toBe('new')
  await first.commit()
  const {
    docs: [deck],
  } = await fx.payload.find({
    collection: 'decks',
    where: { lessonPlan: { equals: plan.id }, lessonNumber: { equals: 9 } },
    depth: 0,
  })
  const imported = await storedVersion(relId(deck.officialVersion)!)
  const saved = await saveFrom(imported.id, 'The teacher’s own note.')
  const started = await start({ payload: fx.payload, transactionID: undefined } as never, {
    userId: fx.users.editor.id,
    sourceVersionId: imported.id,
    collection: 'deck-versions',
    sourceUpdatedAt: imported.updatedAt,
    schemaVersion: 'sv-1',
  })
  expect(started.ok).toBe(true)
  await setRecoveryContent(fx.payload, imported.id, fx.users.editor.id, DRAFT, 'deck-versions')
  return {
    planId: plan.id,
    destinations,
    deck: await storedDeck(deck.id),
    imported: await storedVersion(imported.id),
    saved,
    draft: await draftRows(imported.id),
  }
}

/** The shared writer over an existing presentation, as the per-plan upload form calls it. */
async function writeOver(
  deck: Deck,
  raw: Record<string, unknown>,
  aids: Record<string, unknown> | undefined,
  update: PlanUpdate,
) {
  const req = await caller()
  expect(await initTransaction(req)).toBe(true)
  try {
    const written = await writeImportDeck(
      req,
      {
        lessonPlan: relId(deck.lessonPlan)!,
        subjectGrade: relId(deck.subjectGrade)!,
        substrandId: deck.substrandId,
        lessonNumber: deck.lessonNumber!,
      },
      { title: 'Written again', raw, aids, lessonNumber: deck.lessonNumber!, artIds: new Set() },
      { deck, update },
    )
    await commitTransaction(req)
    return written
  } catch (error) {
    await killTransaction(req)
    throw error
  }
}

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)
afterAll(async () => {
  await fx?.teardown()
})

describe.each([
  {
    update: 'replace' as PlanUpdate,
    detail:
      "Replaces the Official (version 1.0.0) with a new version 1.0.0. 1 saved version stays, marked 'Based on an older presentation'.",
    semver: '1.0.0',
    round: 2,
    nextSave: '1.0.1',
  },
  {
    update: 'add-version' as PlanUpdate,
    detail: 'This becomes the new Official version (2.0.0). Earlier versions are kept.',
    semver: '2.0.0',
    round: 1,
    nextSave: '2.0.1',
  },
])('a changed presentation, $update', ({ update, detail, semver, round, nextSave }) => {
  let seeded: Awaited<ReturnType<typeof seed>>
  let incoming: DeckVersion
  let held: Set<string>

  beforeAll(async () => {
    seeded = await seed(`99.772.${update}`)
    held = new Set((await listDeletedItems(await caller())).map(({ id }) => id))
    const choices = {
      destinations: seeded.destinations,
      replace: [],
      replaceAll: true,
      planUpdate: update,
    }
    const changed = await upload([jsonFile('L9.spec.json', revised('A revised deck.'))], choices)
    expect(changed.rows[0]).toMatchObject({
      status: 'replace',
      detail,
      planUpdate: {
        nextVersion: '2.0.0',
        details: {
          replace: expect.stringContaining('with a new version 1.0.0'),
          'add-version': expect.stringContaining('(2.0.0)'),
        },
      },
    })
    // Nothing a person made is at stake, so the bulk approval is enough.
    expect(changed.rows[0].individual).toBeFalsy()
    expect(changed.rows[0].detail).not.toMatch(/delete/i)
    expect(changed.report.planUpdateCheckTokens).toBeDefined()
    const tx = await changed.commit()
    const deck = await storedDeck(seeded.deck.id)
    incoming = await storedVersion(relId(deck.officialVersion)!)
    // Only the new Official is prewarmed after the commit.
    expect(tx.deckVersions).toEqual([incoming.id])
  }, 120_000)

  it('keeps the presentation, its id, uid and lesson, and makes the new one Official', async () => {
    const deck = await storedDeck(seeded.deck.id)
    expect(deck).toMatchObject({
      uid: seeded.deck.uid,
      lessonPlan: seeded.planId,
      lessonNumber: seeded.deck.lessonNumber,
      lessonKey: seeded.deck.lessonKey ?? null,
      substrandId: seeded.deck.substrandId,
      round,
    })
    expect(deck.importFingerprint).not.toBe(seeded.deck.importFingerprint)
    expect(incoming).toMatchObject({
      semver,
      round,
      replacedAt: null,
      author: null,
      spec: expect.objectContaining({ lesson_oneliner: 'A revised deck.' }),
    })
    expect(relId(incoming.sourceVersion)).toBe(seeded.imported.id)
    const { totalDocs } = await fx.payload.count({
      collection: 'decks',
      where: { lessonPlan: { equals: seeded.planId } },
    })
    expect(totalDocs).toBe(1)
  })

  it('deletes nothing a person made: the saved version and the draft stay as they were', async () => {
    expect(await storedVersion(seeded.saved.id)).toEqual(seeded.saved)
    expect(await draftRows(seeded.imported.id)).toEqual(seeded.draft)
    const fresh = (await listDeletedItems(await caller())).filter(({ id }) => !held.has(id))
    expect(fresh).toEqual([])
  })

  it('numbers the next save from the new Official within its round', async () => {
    expect(await saveFrom(incoming.id, `Edited after ${update}.`)).toMatchObject({
      semver: nextSave,
      round,
    })
  }, 60_000)

  it('treats the same file again as already here', async () => {
    const again = await upload([jsonFile('L9.spec.json', revised('A revised deck.'))], {
      destinations: seeded.destinations,
      replace: [],
      replaceAll: true,
      planUpdate: update,
    })
    expect(again.rows[0]).toMatchObject({ status: 'unchanged' })
  })

  if (update === 'replace') {
    it('hides the replaced import from everyone but Site administrators and marks the saved version', async () => {
      expect(await storedVersion(seeded.imported.id)).toMatchObject({
        replacedAt: expect.any(String),
        round: 1,
      })
      for (const role of ['teacher', 'editor', 'subjectAdmin'] as const)
        expect(await reads(role, seeded.imported.id)).toBe(false)
      expect(await reads('siteAdmin', seeded.imported.id)).toBe(true)
      expect(await reads('editor', seeded.saved.id)).toBe(true)
      const deck = await storedDeck(seeded.deck.id)
      expect(versionRoundNote(deckSeries, seeded.saved, deck.round)).toBe(OLDER)
    })

    it('refuses the replaced presentation if it is uploaded again', async () => {
      const files = [jsonFile('L9.spec.json', specFixture)]
      const old = await upload(files, {
        destinations: seeded.destinations,
        replace: [],
        replaceAll: true,
        planUpdate: 'replace',
      })
      expect(old.rows[0]).toMatchObject({
        status: 'refused',
        detail: expect.stringMatching(
          /^This is the presentation that was replaced on .+\. Nothing was imported\.$/,
        ),
      })
      expect(old.report.planUpdateCheckTokens).toBeUndefined()
      expect((await old.commit()).deckVersions).toEqual([])
      const deck = await storedDeck(seeded.deck.id)
      expect(relId(deck.officialVersion)).toBe(incoming.id)
    })

    it('refuses the replaced presentation in the shared writer too, under its lock', async () => {
      const deck = await storedDeck(seeded.deck.id)
      for (const update of ['replace', 'add-version'] as PlanUpdate[])
        await expect(writeOver(deck, specFixture, undefined, update)).rejects.toMatchObject({
          status: 409,
          message: expect.stringMatching(REPLACED),
        })
      expect(await storedDeck(seeded.deck.id)).toEqual(deck)
    })
  } else {
    it('keeps earlier versions readable within editing scope and serves the Official to a Teacher', async () => {
      expect(await storedVersion(seeded.imported.id)).toMatchObject({ replacedAt: null })
      for (const earlier of [seeded.imported, seeded.saved]) {
        expect(await reads('editor', earlier.id)).toBe(true)
        expect(await reads('teacher', earlier.id)).toBe(false)
      }
      expect(await reads('teacher', incoming.id)).toBe(true)
      const deck = await storedDeck(seeded.deck.id)
      expect(versionRoundNote(deckSeries, seeded.saved, deck.round)).toBeNull()
    })
  }
})

// Issue 1277: `hero.omit_art`, `materials_cue` and `vectors` come only from ARES.
describe('a presentation with no title picture, a materials line and column vectors', () => {
  it('stores, reads back, saves and compares all three', async () => {
    const withFields = (cue: string, first: string) => ({
      ...specFixture,
      hero: { omit_art: true },
      slides: specFixture.slides.map((slide, index) =>
        index
          ? slide
          : {
              ...slide,
              materials_cue: cue,
              blocks: slide.blocks.map((block, b) =>
                b > 1
                  ? block
                  : { ...block, vectors: b ? [] : [{ name: 'KW', rows: [first, '5'] }] },
              ),
            },
      ),
    })
    const CUE = 'Task GS12 is in the Student Materials document for this unit.'
    const file = withFields(CUE, '−6')
    const seeded = await seed('99.1277', [jsonFile('L9.spec.json', file)])
    type Read = Pick<typeof file, 'hero' | 'slides'>
    const read = ({ spec }: DeckVersion) => readDeckSpec(spec) as Read
    // The import, and the version a teacher saved from it after changing a word.
    for (const version of [seeded.imported, seeded.saved]) {
      expect(read(version).hero).toEqual(file.hero)
      expect(read(version).slides).toEqual(file.slides)
    }
    expect(seeded.saved.spec?.lesson_oneliner).toBe('The teacher’s own note.')

    const choices = { destinations: seeded.destinations, replace: [], replaceAll: true }
    const check = async (raw: unknown) =>
      (await upload([jsonFile('L9.spec.json', raw)], choices)).rows[0]
    expect(await check(file)).toMatchObject({ status: 'unchanged' })
    expect(await check(withFields('Task GS13', '−6'))).toMatchObject({ status: 'replace' })
    expect(await check(withFields(CUE, '6'))).toMatchObject({ status: 'replace' })
  }, 120_000)
})

describe('a changed presentation whose Official is a person’s version', () => {
  it.each(['replace', 'add-version'] as PlanUpdate[])(
    'adds the next whole version for the subject-grade administrator (%s)',
    async (update) => {
      const seeded = await seed(`99.772.teacher.${update}`)
      await fx.payload.update({
        collection: 'decks',
        id: seeded.deck.id,
        data: { officialVersion: seeded.saved.id },
        overrideAccess: true,
      })
      const choices = {
        destinations: seeded.destinations,
        replace: [],
        replaceAll: true,
        planUpdate: update,
      }
      const changed = await upload([jsonFile('L9.spec.json', revised('Teacher-led.'))], choices)
      expect(changed.rows[0]).toMatchObject({
        status: 'new',
        detail:
          "A teacher's version is Official, so this comes in as version 2.0.0 for the subject-grade administrator.",
      })
      expect(changed.rows[0].planUpdate).toBeUndefined()
      expect((await changed.commit()).deckVersions).toEqual([])

      const deck = await storedDeck(seeded.deck.id)
      expect(deck).toMatchObject({ uid: seeded.deck.uid, round: 1 })
      expect(relId(deck.officialVersion)).toBe(seeded.saved.id)
      const { docs } = await fx.payload.find({
        collection: 'deck-versions',
        where: { deck: { equals: deck.id }, semver: { equals: '2.0.0' } },
        depth: 0,
        showHiddenFields: true,
      })
      expect(docs).toHaveLength(1)
      expect(docs[0]).toMatchObject({ round: 1, replacedAt: null })
      expect(relId(docs[0]!.sourceVersion)).toBe(seeded.imported.id)
      expect(await storedVersion(seeded.imported.id)).toEqual(seeded.imported)
      expect(await storedVersion(seeded.saved.id)).toEqual(seeded.saved)
      expect(await draftRows(seeded.imported.id)).toEqual(seeded.draft)
      // The same file again changes nothing.
      expect(
        (await upload([jsonFile('L9.spec.json', revised('Teacher-led.'))], choices)).rows[0],
      ).toMatchObject({ status: 'unchanged' })
    },
    120_000,
  )
})

describe('the kept presentation’s lesson', () => {
  /** An imported presentation on the fixture plan, written the way an upload wrote one. */
  async function importedDeck(lessonNumber: number, lessonKey?: string) {
    const req = await caller()
    expect(await initTransaction(req)).toBe(true)
    try {
      const { deckId } = await writeImportDeck(
        req,
        {
          lessonPlan: fx.plan.id,
          subjectGrade: fx.subjectGrade.id,
          substrandId: fx.version.meta!.substrand_id!,
          lessonNumber,
        },
        { title: `${MARK}Kept ${lessonNumber}`, raw: specFixture, lessonNumber, artIds: new Set() },
      )
      await commitTransaction(req)
      // After the commit: this handle is outside the upload's transaction, so it can't see the row before.
      if (lessonKey)
        await drizzleOf(fx.payload).execute(sql`
          UPDATE decks SET lesson_key = ${lessonKey} WHERE id = ${deckId}
        `)
      const deck = await storedDeck(deckId)
      expect(deck.lessonKey ?? null).toBe(lessonKey ?? null)
      return deck
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  }

  async function replaceOn(deck: Deck, lessonNumber: number) {
    const req = await caller()
    expect(await initTransaction(req)).toBe(true)
    try {
      const written = await writeImportDeck(
        req,
        {
          lessonPlan: fx.plan.id,
          subjectGrade: fx.subjectGrade.id,
          substrandId: fx.version.meta!.substrand_id!,
          lessonNumber,
        },
        {
          title: `${MARK}Replaced ${lessonNumber}`,
          raw: revised(`Moved to ${lessonNumber}.`),
          lessonNumber,
          artIds: new Set(),
        },
        { deck, update: 'replace' },
      )
      await commitTransaction(req)
      return written
    } catch (error) {
      await killTransaction(req)
      throw error
    }
  }

  it('moves an untracked presentation to the lesson’s number in this upload, as a new one would', async () => {
    const deck = await importedDeck(5)
    expect(deck.lessonKey ?? null).toBeNull()
    const written = await replaceOn(deck, 1)
    expect(written).toMatchObject({ deckId: deck.id, semver: '1.0.0', official: true })
    expect(await storedDeck(deck.id)).toMatchObject({
      uid: deck.uid,
      lessonNumber: 1,
      round: 2,
      title: `${MARK}Replaced 1`,
    })
  }, 60_000)

  it('keeps a tracked presentation on its own lesson and key', async () => {
    const deck = await importedDeck(2, 'legacy-key-772')
    await replaceOn(deck, 1)
    expect(await storedDeck(deck.id)).toMatchObject({
      uid: deck.uid,
      lessonNumber: 2,
      lessonKey: 'legacy-key-772',
      round: 2,
    })
  }, 60_000)

  it('refuses a caller who is not a Site administrator and writes nothing', async () => {
    const deck = await importedDeck(3)
    const req = await caller('subjectAdmin')
    expect(await initTransaction(req)).toBe(true)
    try {
      await expect(
        writeImportDeck(
          req,
          {
            lessonPlan: fx.plan.id,
            subjectGrade: fx.subjectGrade.id,
            substrandId: fx.version.meta!.substrand_id!,
            lessonNumber: 3,
          },
          { title: 'Refused', raw: revised('Refused.'), lessonNumber: 3, artIds: new Set() },
          { deck, update: 'replace' },
        ),
      ).rejects.toMatchObject({ status: 403 })
    } finally {
      await killTransaction(req)
    }
    expect(await storedDeck(deck.id)).toEqual(deck)
  }, 60_000)
})

describe.each([
  { name: 'a spec alone', aids: undefined },
  { name: 'a spec with teacher aids', aids: lessonNineAids },
])('a presentation imported before release fingerprints ($name)', ({ aids }) => {
  it('refuses its original files after a replace, in the upload and in the shared writer', async () => {
    const files = () => [
      jsonFile('L9.spec.json', specFixture),
      ...(aids ? [jsonFile('L9.aids.json', aids)] : []),
    ]
    const seeded = await seed(`99.772.legacy.${aids ? 'aids' : 'spec'}`, files())
    // An import from before release fingerprints: only the presentation's import fingerprint said
    // which files it came from, and a replace overwrites that.
    await drizzleOf(fx.payload).execute(sql`
      UPDATE deck_versions SET release_fingerprint = NULL WHERE id = ${seeded.imported.id}
    `)
    const choices = {
      destinations: seeded.destinations,
      replace: [],
      replaceAll: true,
      planUpdate: 'replace' as PlanUpdate,
    }
    const changed = await upload([jsonFile('L9.spec.json', revised('Rewritten.'))], choices)
    expect(changed.rows[0]).toMatchObject({ status: 'replace' })
    await changed.commit()
    expect(await storedVersion(seeded.imported.id)).toMatchObject({
      replacedAt: expect.any(String),
      releaseFingerprint: null,
    })
    const deck = await storedDeck(seeded.deck.id)
    expect(deck.round).toBe(2)

    const old = await upload(files(), choices)
    expect(old.rows[0]).toMatchObject({
      status: 'refused',
      detail: expect.stringMatching(REPLACED),
    })
    if (aids) expect(old.rows[1]).toMatchObject({ status: 'refused' })
    expect((await old.commit()).deckVersions).toEqual([])
    await expect(writeOver(deck, specFixture, aids, 'replace')).rejects.toMatchObject({
      status: 409,
      message: expect.stringMatching(REPLACED),
    })
    expect(await storedDeck(seeded.deck.id)).toEqual(deck)

    // A different presentation is still welcome: only the replaced files are refused.
    const other = await upload([jsonFile('L9.spec.json', revised('Another rewrite.'))], choices)
    expect(other.rows[0]).toMatchObject({ status: 'replace' })
    // The original files with only a new no-aid note are different files too (review R4).
    if (aids) {
      const noted = await upload(
        [
          jsonFile('L9.spec.json', specFixture),
          jsonFile('L9.aids.json', { ...aids, no_aid_reason: 'A new note.' }),
        ],
        choices,
      )
      expect(noted.rows[0]).toMatchObject({ status: 'replace' })
    }
  }, 120_000)
})

describe('pictures of a presentation that waits behind a person’s Official', () => {
  const artId = specFixture.hero.art_id
  const picture = async (background: string) =>
    new File(
      [
        await sharp({ create: { width: 8, height: 8, channels: 3, background } })
          .png()
          .toBuffer(),
      ],
      `${artId}.png`,
    )
  const pictures = async (lessonPlan: number) =>
    (
      await fx.payload.find({
        collection: 'supporting-files',
        where: { lessonPlan: { equals: lessonPlan }, kind: { equals: 'deck-art' } },
        sort: 'id',
        depth: 0,
        pagination: false,
      })
    ).docs.map(({ id, filename }) => ({ id, filename }))

  it('holds new bytes under a picture already here until the new version is Official', async () => {
    const seeded = await seed('99.772.teacher.picture')
    try {
      const choices = {
        destinations: seeded.destinations,
        replace: [],
        replaceAll: true,
        planUpdate: 'replace' as PlanUpdate,
      }
      // The first picture comes with the same presentation, over its imported Official.
      const first = await upload(
        [jsonFile('L9.spec.json', specFixture), await picture('#777777')],
        choices,
      )
      expect(first.rows.map(({ status }) => status)).toEqual(['unchanged', 'new'])
      await first.commit()
      const before = await pictures(seeded.planId)
      expect(before).toHaveLength(1)

      await fx.payload.update({
        collection: 'decks',
        id: seeded.deck.id,
        data: { officialVersion: seeded.saved.id },
        overrideAccess: true,
      })
      const held = expect.stringContaining(`Picture ${artId} is not changed yet.`)
      const files = async () => [
        jsonFile('L9.spec.json', revised('With a new picture.')),
        await picture('#c62828'),
      ]
      const changed = await upload(await files(), choices)
      expect(changed.rows[0]).toMatchObject({ status: 'new' })
      expect(changed.rows[1]).toMatchObject({ status: 'unchanged', warnings: [held] })
      const tx = await changed.commit()
      expect(tx.deckPictureChanges).toEqual([])
      expect(await pictures(seeded.planId)).toEqual(before)

      // The same files again: the presentation is already here and still waits.
      const again = await upload(await files(), choices)
      expect(again.rows.map(({ status }) => status)).toEqual(['unchanged', 'unchanged'])
      expect(again.rows[1].warnings).toEqual([held])
      await again.commit()
      expect(await pictures(seeded.planId)).toEqual(before)

      // Once the subject-grade administrator makes the new version Official, the picture comes in.
      const {
        docs: [waiting],
      } = await fx.payload.find({
        collection: 'deck-versions',
        where: { deck: { equals: seeded.deck.id }, semver: { equals: '2.0.0' } },
        depth: 0,
      })
      await fx.payload.update({
        collection: 'decks',
        id: seeded.deck.id,
        data: { officialVersion: waiting!.id },
        overrideAccess: true,
      })
      const later = await upload(await files(), choices)
      expect(later.rows[1]).toMatchObject({ status: 'replace' })
      expect(later.rows[1].warnings).toEqual([])
      expect((await later.commit()).deckPictureChanges).toHaveLength(1)
      const after = await pictures(seeded.planId)
      expect(after).toHaveLength(1)
      expect(after[0]!.id).not.toBe(before[0]!.id)
    } finally {
      await fx.payload.delete({
        collection: 'supporting-files',
        where: { lessonPlan: { equals: seeded.planId }, kind: { equals: 'deck-art' } },
      })
    }
  }, 120_000)

  // Review R4: deleting the waiting version leaves its fingerprint on the presentation. A retry is
  // not "already here": it waits again and still holds the picture the teacher's Official shows.
  // Every part of the import fingerprint counts, including the aids file's no-aid note.
  it.each([
    {
      change: 'the presentation',
      key: 'spec',
      aids: undefined,
      spec: revised('Turned down by the subject-grade administrator.'),
      turnedDownAids: undefined,
    },
    {
      change: 'only the teacher aids’ no-aid note',
      key: 'note',
      aids: lessonNineAids,
      spec: specFixture,
      turnedDownAids: { ...lessonNineAids, no_aid_reason: 'Turned down: a note only.' },
    },
    {
      change: 'only the teacher aids',
      key: 'aids',
      aids: lessonNineAids,
      spec: specFixture,
      turnedDownAids: {
        aids: [{ ...lessonNineAids.aids[0]!, intro: 'Turned down: compare the animal cells.' }],
      },
    },
  ])(
    'holds the picture again when the waiting version was deleted, after another upload ($change)',
    async ({ key, aids, spec, turnedDownAids }) => {
      const deckFiles = (raw: unknown, aidsFile: unknown) => [
        jsonFile('L9.spec.json', raw),
        ...(aidsFile ? [jsonFile('L9.aids.json', aidsFile)] : []),
      ]
      const seeded = await seed(`99.772.teacher.deleted.${key}`, deckFiles(specFixture, aids))
      try {
        const choices = {
          destinations: seeded.destinations,
          replace: [],
          replaceAll: true,
          planUpdate: 'replace' as PlanUpdate,
        }
        const first = await upload(
          [...deckFiles(specFixture, aids), await picture('#777777')],
          choices,
        )
        await first.commit()
        const before = await pictures(seeded.planId)
        expect(before).toHaveLength(1)
        await fx.payload.update({
          collection: 'decks',
          id: seeded.deck.id,
          data: { officialVersion: seeded.saved.id },
          overrideAccess: true,
        })

        const held = expect.stringContaining(`Picture ${artId} is not changed yet.`)
        const files = async () => [...deckFiles(spec, turnedDownAids), await picture('#c62828')]
        const row = <R extends { file: string }>(rows: R[], name: string) =>
          rows.find(({ file }) => file === name)
        const waiting = async (semver: string) =>
          (
            await fx.payload.find({
              collection: 'deck-versions',
              where: { deck: { equals: seeded.deck.id }, semver: { equals: semver } },
              depth: 0,
            })
          ).docs
        // The subject-grade administrator deletes the waiting version without approving it.
        const turnDown = async () => {
          const [version] = await waiting('2.0.0')
          expect(version).toBeDefined()
          await fx.payload.delete({
            collection: 'deck-versions',
            id: version!.id,
            req: await caller('subjectAdmin'),
          })
          expect(await waiting('2.0.0')).toEqual([])
        }
        const unchangedOfficial = async () => {
          expect(relId((await storedDeck(seeded.deck.id)).officialVersion)).toBe(seeded.saved.id)
          expect(await pictures(seeded.planId)).toEqual(before)
        }

        await (await upload(await files(), choices)).commit()
        await turnDown()

        // Recently deleted holds 2.0.0. The retry waits as 3.0.0 and the picture stays held.
        const retry = await upload(await files(), choices)
        expect(row(retry.rows, 'L9.spec.json')).toMatchObject({
          status: 'new',
          detail:
            "A teacher's version is Official, so this comes in as version 3.0.0 for the subject-grade administrator.",
        })
        expect(row(retry.rows, `${artId}.png`)).toMatchObject({
          status: 'unchanged',
          warnings: [held],
        })
        expect((await retry.commit()).deckPictureChanges).toEqual([])
        expect(await waiting('3.0.0')).toHaveLength(1)
        await unchangedOfficial()

        // With the waiting version still here, another check reports the same files as unchanged.
        const again = await upload(await files(), choices)
        expect(again.rows.map(({ status }) => status)).toEqual(again.rows.map(() => 'unchanged'))
        expect(row(again.rows, `${artId}.png`)?.warnings).toEqual([held])
        await unchangedOfficial()
      } finally {
        await fx.payload.delete({
          collection: 'supporting-files',
          where: { lessonPlan: { equals: seeded.planId }, kind: { equals: 'deck-art' } },
        })
      }
    },
    120_000,
  )
})
