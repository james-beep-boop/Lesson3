import { readFile } from 'node:fs/promises'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, initTransaction, killTransaction } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { writeImportDeck } from '../../src/decks/importDeck'
import { deckArtIds } from '../../src/decks/spec'
import { storeDeckSpec } from '../../src/decks/storage'
import { readInstallationId } from '../../src/lib/identity/installationId'
import { resetInstallationIdentity } from '../../src/lib/identity/resetIdentity'
import { relId } from '../../src/lib/relId'
import { txDb } from '../../src/lib/txDb'
import { down, up } from '../../src/migrations/20261203_211001_deck_worldwide_identity'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf, rowsOf } from '../helpers/db'
import { setupRoleFixture, type RoleFixture } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

let fx: RoleFixture
const spec = pilotDeckSpec()
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
const readDeck = (id: number) => fx.payload.findByID({ collection: 'decks', id, depth: 0 })
const readVersion = (id: number) =>
  fx.payload.findByID({ collection: 'deck-versions', id, depth: 0 })
const readFileRecord = (id: number) =>
  fx.payload.findByID({ collection: 'supporting-files', id, depth: 0 })

beforeAll(async () => {
  fx = await setupRoleFixture()
}, 60_000)
afterAll(async () => {
  await fx?.teardown()
})

async function fork(
  parent: DeckVersion,
  semver: string,
  req?: Awaited<ReturnType<typeof createLocalReq>>,
) {
  return fx.payload.create({
    collection: 'deck-versions',
    data: {
      deck: relId(parent.deck)!,
      subjectGrade: fx.subjectGrade.id,
      semver,
      sourceVersion: parent.id,
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
    req,
    depth: 0,
  })
}

async function imported(lessonNumber: number, aids?: Record<string, unknown>) {
  const req = await createLocalReq({}, fx.payload)
  const deck = await readDeck(
    await writeImportDeck(
      req,
      {
        lessonPlan: fx.plan.id,
        subjectGrade: fx.subjectGrade.id,
        substrandId: fx.version.meta!.substrand_id!,
        lessonNumber,
      },
      { title: spec.lesson_title_short, raw: spec, artIds: deckArtIds(spec), lessonNumber, aids },
    ).then(({ deckId }) => deckId),
  )
  const root = await readVersion(relId(deck.officialVersion)!)
  // Use the same request to ensure import context does not leak into a later create.
  const child = await fork(root, '1.0.1', req)
  expect(child.releaseFingerprint ?? null).toBeNull()
  return { deck, root, child }
}

async function supportingFile() {
  const data = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  return fx.payload.create({
    collection: 'supporting-files',
    data: { lessonPlan: fx.plan.id, kind: 'quick-check', title: 'Quick check' },
    file: { name: 'quick-check.pdf', mimetype: 'application/pdf', data, size: data.length },
    // Payload validates the sub-strand's filterOptions even with overrideAccess.
    user: fx.users.siteAdmin,
  })
}

it('names the same upload in two series by one key and gives an upload with aids a different key', async () => {
  const first = await imported(1)
  const second = await imported(2)
  const withAids = await imported(3, {
    aids: [
      {
        kind: 'handout',
        title: 'Cell structures',
        slide: spec.slides[0].title,
        intro: 'Compare the cells.',
        sections: [],
      },
    ],
  })
  expect(first.root.uid).not.toBe(second.root.uid)
  const key = first.root.releaseFingerprint
  expect(key).toMatch(/^ares-deck-v1:sha256:[0-9a-f]{64}$/)
  expect(second.root.releaseFingerprint).toBe(key)
  for (const { child } of [first, second]) {
    expect(child.sourceVersionKey).toBe(key)
    expect(child.lineageKeys).toEqual([key])
  }
  expect(withAids.root.releaseFingerprint).toMatch(/^ares-deck-v1:sha256:[0-9a-f]{64}$/)
  expect(withAids.child.sourceVersionKey).toBe(withAids.root.releaseFingerprint)
  expect(withAids.child.sourceVersionKey).not.toBe(key)
})

it('resets deck and file identity, including deleted ancestors, and rolls back on failure', async () => {
  const { deck, root, child } = await imported(4)
  const grandchild = await fork(child, '1.0.2')
  const greatGrandchild = await fork(grandchild, '1.0.3')
  const file = await supportingFile()
  const originalOrigin = await readInstallationId(fx.payload)
  const fingerprint = root.releaseFingerprint
  expect(fingerprint).toMatch(/^ares-deck-v1:sha256:/)
  expect(file.contentHash).toMatch(/^sha256:[0-9a-f]{64}$/)
  expect(grandchild.sourceVersionKey).toBe(child.uid)
  expect(grandchild.lineageKeys).toEqual([fingerprint, child.uid])
  await fx.payload.delete({ collection: 'deck-versions', id: child.id })

  const snapshot = () =>
    Promise.all([
      readDeck(deck.id),
      readVersion(root.id),
      readVersion(grandchild.id),
      readVersion(greatGrandchild.id),
      readFileRecord(file.id),
      readInstallationId(fx.payload),
    ] as const)
  const before = await snapshot()
  const dry = await resetInstallationIdentity(fx.payload, { apply: false })
  expect(dry.previous).toBe(originalOrigin)
  expect(dry.counts.decks).toBeGreaterThanOrEqual(1)
  expect(dry.counts.deck_versions).toBeGreaterThanOrEqual(3)
  expect(dry.counts.supporting_files).toBeGreaterThanOrEqual(1)
  expect(dry.counts.ancestryKeys).toBeGreaterThanOrEqual(2)
  expect(await snapshot()).toEqual(before)

  const db = drizzleOf(fx.payload)
  await db.execute(sql`
    CREATE FUNCTION deck_identity_reset_fail() RETURNS trigger AS $$
    BEGIN RAISE EXCEPTION 'injected'; END $$ LANGUAGE plpgsql;
    CREATE TRIGGER deck_identity_reset_fail BEFORE UPDATE ON system_settings
      FOR EACH ROW EXECUTE FUNCTION deck_identity_reset_fail();
  `)
  try {
    await expect(
      resetInstallationIdentity(fx.payload, { apply: true, requireSoleClient: false }),
    ).rejects.toMatchObject({ cause: { message: 'injected' } })
    expect(await snapshot()).toEqual(before)
  } finally {
    await db.execute(sql`
      DROP TRIGGER deck_identity_reset_fail ON system_settings;
      DROP FUNCTION deck_identity_reset_fail();
    `)
  }

  const report = await resetInstallationIdentity(fx.payload, {
    apply: true,
    requireSoleClient: false,
  })
  const [newDeck, newRoot, newGrandchild, newGreatGrandchild, newFile, installation] =
    await snapshot()
  expect(installation).toMatch(uuid)
  expect(installation).toBe(report.current)
  expect(installation).not.toBe(originalOrigin)
  const newDeadKey = newGrandchild.sourceVersionKey
  expect(newDeadKey).toMatch(uuid)
  expect(newDeadKey).not.toBe(child.uid)
  expect(newGrandchild.lineageKeys).toEqual([fingerprint, newDeadKey])
  expect(newGreatGrandchild.sourceVersionKey).toBe(newGrandchild.uid)
  expect(newGreatGrandchild.lineageKeys).toEqual([fingerprint, newDeadKey, newGrandchild.uid])
  for (const [oldRow, newRow] of [
    [deck, newDeck],
    [root, newRoot],
    [grandchild, newGrandchild],
    [greatGrandchild, newGreatGrandchild],
    [file, newFile],
  ]) {
    expect(newRow.uid).toMatch(uuid)
    expect(newRow.uid).not.toBe(oldRow.uid)
  }
  for (const row of [newRoot, newGrandchild, newGreatGrandchild, newFile]) {
    expect(row.originInstallation).toBe(installation)
  }
  expect(newRoot.releaseFingerprint).toBe(fingerprint)
  expect(newFile.contentHash).toBe(file.contentHash)
})

it('migrates historical rows and their surviving ancestry, then keeps issued values on rerun', async () => {
  const { deck, root, child } = await imported(5)
  await fork(child, '1.0.2')
  const file = await supportingFile()
  const installation = await readInstallationId(fx.payload)
  const req = await createLocalReq({}, fx.payload)
  await initTransaction(req)
  const db = (await txDb(req, { requireTransaction: true })) as Parameters<typeof up>[0]['db']
  const args = { db, payload: fx.payload, req }
  try {
    // Work inside one rolled-back transaction so the suite leaves the rest of the DB untouched.
    await down(args)
    expect(
      rowsOf(await db.execute(sql`SELECT to_regclass('public.deck_versions_texts') AS table_name`)),
    ).toEqual([{ table_name: null }])
    await up(args)
    const versions = async () =>
      rowsOf<{
        uid: string
        origin_installation: string
        release_fingerprint: string | null
        source_version_key: string | null
        keys: string[]
      }>(
        await db.execute(sql`
      SELECT v.uid, v.origin_installation, v.release_fingerprint, v.source_version_key,
        ARRAY(SELECT text FROM deck_versions_texts WHERE parent_id = v.id AND path = 'lineageKeys'
              ORDER BY "order") AS keys
      FROM deck_versions v WHERE v.deck_id = ${deck.id} ORDER BY v.id
    `),
      )
    const before = await versions()
    expect(before).toEqual([
      {
        uid: expect.stringMatching(uuid),
        origin_installation: installation,
        release_fingerprint: null,
        source_version_key: null,
        keys: [],
      },
      {
        uid: expect.stringMatching(uuid),
        origin_installation: installation,
        release_fingerprint: null,
        source_version_key: before[0].uid,
        keys: [before[0].uid],
      },
      {
        uid: expect.stringMatching(uuid),
        origin_installation: installation,
        release_fingerprint: null,
        source_version_key: before[1].uid,
        keys: [before[0].uid, before[1].uid],
      },
    ])
    expect(before[0].uid).not.toBe(root.uid)
    expect(
      rowsOf(
        await db.execute(sql`
      SELECT uid, origin_installation, content_hash FROM supporting_files WHERE id = ${file.id}
    `),
      ),
    ).toEqual([
      { uid: expect.stringMatching(uuid), origin_installation: installation, content_hash: null },
    ])
    // A later deletion, followed by a rerun, cannot change the historical keys.
    await db.execute(sql`DELETE FROM deck_versions WHERE id = ${child.id}`)
    await up(args)
    expect(await versions()).toEqual([before[0], before[2]])
  } finally {
    await killTransaction(req)
  }
})
