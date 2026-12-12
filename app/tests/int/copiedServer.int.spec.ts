import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { sql, type PostgresAdapter } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, expect, it } from 'vitest'

import { writeImportDeck } from '../../src/decks/importDeck'
import { deckArtIds } from '../../src/decks/spec'
import { storeDeckSpec } from '../../src/decks/storage'
import { resolveCopiedServer } from '../../src/endpoints/copiedServer'
import { RELEASE_FINGERPRINT_CONTEXT } from '../../src/fields/identity'
import { supportingFilePath } from '../../src/lib/deletedItems'
import config from '../../src/payload.config'
import type { DeckVersion } from '../../src/payload-types'
import { COPIED_HARDWARE, SCHOOL_CODE, flagCopiedSchool } from '../helpers/copiedSchool'
import { drizzleOf, rowsOf } from '../helpers/db'
import { createUserVerified, minimalBundleContent } from '../helpers/fixtures'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'

// The reset covers the whole database. Give it a database of its own even in the disposable
// integration stack, so parallel CI shards and other integration fixtures are outside the reset.
const database = `lesson3_test_copy_${randomUUID().replaceAll('-', '')}`
let payload: Payload
let backupDirectory: string
let filePath: string | undefined

beforeAll(async () => {
  const uri = new URL(process.env.DATABASE_URI!)
  expect(uri.pathname).toBe('/lesson3_test')
  uri.pathname = `/${database}`
  const original = await config
  const isolated = {
    ...original,
    db: {
      ...original.db,
      init: (args: Parameters<typeof original.db.init>[0]) => {
        const adapter = original.db.init(args) as PostgresAdapter
        adapter.poolOptions = { ...adapter.poolOptions, connectionString: uri.href }
        return adapter
      },
    },
  }
  payload = await getPayload({ config: isolated, key: database })
  backupDirectory = await mkdtemp(join(tmpdir(), 'lesson3-copied-school-'))
}, 60_000)

afterAll(async () => {
  try {
    if (filePath) await rm(filePath, { force: true })
    if (backupDirectory) await rm(backupDirectory, { recursive: true, force: true })
  } finally {
    if (payload) {
      const adapter = payload.db as unknown as PostgresAdapter
      await payload.destroy()
      // Payload stops its jobs and resets its adapter state. The test owns the pool's sockets.
      await adapter.pool.end()
      const uri = new URL(adapter.poolOptions.connectionString!)
      uri.pathname = '/postgres'
      const client = new adapter.pg.Client({ connectionString: uri.href })
      await client.connect()
      try {
        await client.query(`DROP DATABASE "${database}"`)
      } finally {
        await client.end()
      }
    }
  }
})

const snapshot = async (
  db: { execute: (query: ReturnType<typeof sql>) => PromiseLike<unknown> } = drizzleOf(payload),
) =>
  rowsOf(
    await db.execute(sql`SELECT
      (SELECT count(*)::int FROM users) AS users,
      (SELECT count(*)::int FROM lesson_bundle_versions) AS versions,
      (SELECT count(*)::int FROM deck_versions) AS presentation_versions,
      (SELECT count(*)::int FROM edit_recovery) AS drafts,
      (SELECT count(*)::int FROM discussion_topics) AS discussions,
      (SELECT count(*)::int FROM discussion_replies) AS replies,
      (SELECT count(*)::int FROM messages) AS messages,
      (SELECT count(*)::int FROM supporting_files) AS files,
      installation_id, copied_hardware_id, hardware_id, school_name, ares_school_code, setup_by
      FROM system_settings`),
  )[0]

it('backs up the copied school before replacing its identity and deleting school records', async () => {
  const admin = await createUserVerified(payload, {
    name: 'Local Administrator',
    email: 'administrator@example.test',
    password: 'Copied school password!',
    roles: ['siteAdmin'],
  })
  const teacher = await createUserVerified(payload, {
    name: 'Local Teacher',
    email: 'teacher@example.test',
    password: 'Copied school password!',
  })
  const subject = await payload.create({ collection: 'subjects', data: { name: 'Biology' } })
  const grade = await payload.create({
    collection: 'subject-grades',
    data: { subject: subject.id, grade: 12 },
  })
  const plan = await payload.create({
    collection: 'lesson-plans',
    data: { title: 'Copied plan', subjectGrade: grade.id },
  })
  const baseContent = minimalBundleContent()
  const content = {
    ...baseContent,
    lessons: [1, 2].map((number) => ({ ...baseContent.lessons[0]!, number })),
  }
  const releaseFingerprint = 'ares-content-v1:sha256:' + 'a'.repeat(64)
  const release = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      title: 'ARES release',
      lessonPlan: plan.id,
      subjectGrade: grade.id,
      semver: '1.0.0',
    } as never,
    context: { [RELEASE_FINGERPRINT_CONTEXT]: releaseFingerprint },
  })
  const version = await payload.create({
    collection: 'lesson-bundle-versions',
    data: {
      ...content,
      title: 'School lesson save',
      lessonPlan: plan.id,
      subjectGrade: grade.id,
      semver: '1.0.1',
      author: teacher.id,
      sourceVersion: release.id,
    } as never,
  })
  await payload.update({
    collection: 'lesson-plans',
    id: plan.id,
    data: { officialVersion: version.id },
  })

  const spec = pilotDeckSpec()
  const { deckId, versionId: presentationId } = await writeImportDeck(
    await createLocalReq({}, payload),
    {
      lessonPlan: plan.id,
      subjectGrade: grade.id,
      substrandId: content.meta.substrand_id,
      lessonNumber: 1,
    },
    { title: spec.lesson_title_short, raw: spec, artIds: deckArtIds(spec), lessonNumber: 1 },
  )
  const presentation = await payload.findByID({ collection: 'deck-versions', id: presentationId })
  const editedPresentation = await payload.create({
    collection: 'deck-versions',
    data: {
      deck: deckId,
      subjectGrade: grade.id,
      semver: '1.0.1',
      sourceVersion: presentationId,
      author: teacher.id,
      spec: storeDeckSpec(spec) as DeckVersion['spec'],
    },
  })
  await payload.update({
    collection: 'decks',
    id: deckId,
    data: { officialVersion: editedPresentation.id },
  })
  const deck = await payload.findByID({ collection: 'decks', id: deckId })
  const { versionId: legacyId } = await writeImportDeck(
    await createLocalReq({}, payload),
    {
      lessonPlan: plan.id,
      subjectGrade: grade.id,
      substrandId: content.meta.substrand_id,
      lessonNumber: 2,
    },
    { title: spec.lesson_title_short, raw: spec, artIds: deckArtIds(spec), lessonNumber: 2 },
  )
  const db = drizzleOf(payload)
  await db.execute(sql`UPDATE deck_versions SET release_fingerprint = NULL WHERE id = ${legacyId}`)
  const legacy = await payload.findByID({ collection: 'deck-versions', id: legacyId })
  const bytes = await readFile(new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url))
  const file = await payload.create({
    collection: 'supporting-files',
    data: { title: 'Quick check', kind: 'quick-check', lessonPlan: plan.id },
    file: { name: 'quick-check.pdf', mimetype: 'application/pdf', data: bytes, size: bytes.length },
    user: admin,
  })
  filePath = supportingFilePath(payload, file.filename)

  await db.execute(sql`
    INSERT INTO edit_recovery (user_id, lesson_plan_id, source_version_id, generation, revision, base_updated_at, schema_version)
    VALUES (${teacher.id}, ${plan.id}, ${version.id}, 1, 1, now(), '1')
  `)
  const topic = await payload.create({
    collection: 'discussion-topics',
    data: { title: 'Lesson feedback', body: 'A local discussion', author: teacher.id },
  })
  await payload.create({
    collection: 'discussion-replies',
    data: { topic: topic.id, seq: 1, body: 'A local reply', author: admin.id },
  })
  await payload.create({
    collection: 'messages',
    data: { sender: teacher.id, recipient: admin.id, body: 'A private message' },
  })

  const { school } = await flagCopiedSchool(payload, admin.id)
  const before = await snapshot()
  expect(before).toMatchObject({
    users: 2,
    versions: 2,
    presentation_versions: 3,
    drafts: 1,
    discussions: 1,
    replies: 1,
    messages: 1,
    files: 1,
  })
  const req = () =>
    createLocalReq(
      {
        req: {
          headers: new Headers({ 'Content-Type': 'application/json' }),
          json: async () => ({ schoolCode: SCHOOL_CODE, decision: school.decision }),
        },
      },
      payload,
    )
  const failedBackup = async () => {
    throw new Error('Failed to write the backup')
  }
  await expect(resolveCopiedServer(await req(), true, failedBackup)).rejects.toMatchObject({
    status: 503,
  })
  expect(await snapshot()).toEqual(before)
  await expect(readFile(filePath)).resolves.toEqual(bytes)

  const record = join(backupDirectory, 'premigrate.json')
  const backup = async (installationId: string, hardwareId: string, snapshotId: string) => {
    expect(installationId).toBe(school.installationId)
    expect(hardwareId).toBe(COPIED_HARDWARE)
    const locks = rowsOf(
      await db.execute(sql`
      SELECT mode FROM pg_locks
      WHERE relation = 'lesson_bundle_versions'::regclass AND mode = 'ShareRowExclusiveLock'
    `),
    )
    expect(locks).toHaveLength(1)
    await expect(resolveCopiedServer(await req(), true, failedBackup)).rejects.toMatchObject({
      status: 409,
    })
    // Import the snapshot on a new connection just as pg_dump does on the school host.
    expect(snapshotId).toMatch(/^[0-9A-F]{8}-[0-9A-F]{8}-[0-9]+$/)
    const adapter = payload.db as unknown as PostgresAdapter
    const backedUp = await adapter.drizzle.transaction(
      async (tx) => {
        await tx.execute(sql.raw(`SET TRANSACTION SNAPSHOT '${snapshotId}'`))
        return snapshot(tx)
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' },
    )
    await writeFile(record, JSON.stringify(backedUp))
  }

  // A failure after the backup and the deletes must roll back the entire school decision.
  await db.execute(
    sql`ALTER TABLE system_settings ADD CONSTRAINT fixture_require_setup CHECK (setup_at IS NOT NULL)`,
  )
  try {
    await expect(resolveCopiedServer(await req(), true, backup)).rejects.toThrow()
    expect(await snapshot()).toEqual(before)
  } finally {
    await db.execute(sql`ALTER TABLE system_settings DROP CONSTRAINT fixture_require_setup`)
  }

  const response = await resolveCopiedServer(await req(), true, backup)
  expect(response.status).toBe(200)
  expect(JSON.parse(await readFile(record, 'utf8'))).toEqual(before)
  const after = await snapshot()
  expect(after).toMatchObject({
    users: 0,
    versions: 1,
    presentation_versions: 2,
    drafts: 0,
    discussions: 0,
    replies: 0,
    messages: 0,
    files: 1,
    copied_hardware_id: null,
  })
  expect(after?.installation_id).toMatch(/^[0-9a-f-]{36}$/)
  expect(after?.installation_id).not.toBe(school.installationId)
  const settings = await payload.findGlobal({ slug: 'system-settings', depth: 0 })
  expect(settings).toMatchObject({
    hardwareId: COPIED_HARDWARE,
    schoolName: null,
    aresSchoolCode: null,
    setupBy: null,
    setupAt: null,
  })

  const keptPlan = await payload.findByID({ collection: 'lesson-plans', id: plan.id, depth: 0 })
  const keptRelease = await payload.findByID({
    collection: 'lesson-bundle-versions',
    id: release.id,
  })
  const keptDeck = await payload.findByID({ collection: 'decks', id: deck.id, depth: 0 })
  const keptPresentation = await payload.findByID({
    collection: 'deck-versions',
    id: presentation.id,
  })
  const keptLegacy = await payload.findByID({ collection: 'deck-versions', id: legacy.id })
  const keptFile = await payload.findByID({ collection: 'supporting-files', id: file.id })
  expect(keptPlan.officialVersion).toBe(release.id)
  expect(keptDeck.officialVersion).toBe(presentation.id)
  expect(keptRelease.releaseFingerprint).toBe(releaseFingerprint)
  expect(keptPresentation.releaseFingerprint).toBe(presentation.releaseFingerprint)
  for (const [after, before] of [
    [keptPlan, plan],
    [keptRelease, release],
    [keptDeck, deck],
    [keptPresentation, presentation],
    [keptLegacy, legacy],
    [keptFile, file],
  ]) {
    expect(after?.uid).toBeTruthy()
    expect(after?.uid).not.toBe(before?.uid)
  }
  expect(keptFile.filename).toBe(file.filename)
  await expect(readFile(filePath)).resolves.toEqual(bytes)
}, 60_000)
