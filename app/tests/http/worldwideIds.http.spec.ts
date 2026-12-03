/**
 * Worldwide identity over the WIRE, against the schema the real migrations built (2026-10-19).
 *
 *   - the database itself refuses a missing or duplicate uid (NOT NULL + UNIQUE from the migration);
 *   - a person's uid is read like their email: themselves and Site Administrators only;
 *   - a version's uid is readable by anyone who can read the version;
 *   - no API write can set or change a uid;
 *   - a teacher's save from an ARES release gets its own uid and no release fingerprint;
 *   - (2026-10-29) messages, topics and replies have uids too; every new record carries this
 *     installation as its origin and every version its ancestry by worldwide key, which no API
 *     write can choose — and a person's origin is read like their email.
 */
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sql } from '@payloadcms/db-postgres'

import { MARK, setupRoleFixture, type RoleFixture, type RoleKey } from '../helpers/fixtures'
import { drizzleOf, rowsOf } from '../helpers/db'
import { login, url } from '../helpers/httpWire'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { deckReleaseFingerprint } from '../../src/lib/identity/deckReleaseFingerprint'
import { readInstallationId } from '../../src/lib/identity/installationId'
import { relId } from '../../src/lib/relId'
import { stripIds } from '../../src/lib/stripIds'
import type { DeckVersion } from '../../src/payload-types'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
let fx: RoleFixture
const tokens: Partial<Record<RoleKey, string>> = {}
const get = (path: string, as?: RoleKey) =>
  fetch(url(path), { headers: as ? { Authorization: `JWT ${tokens[as]}` } : {} })

beforeAll(async () => {
  fx = await setupRoleFixture()
  for (const key of ['siteAdmin', 'subjectAdmin', 'editor', 'teacher'] as RoleKey[]) {
    tokens[key] = await login(fx.users[key].email, fx.password)
  }
}, 120_000)

afterAll(async () => {
  await fx?.teardown()
})

describe('the database enforces worldwide ids', () => {
  it('refuses a missing uid and a duplicate uid', async () => {
    const db = drizzleOf(fx.payload)
    await expect(
      db.execute(sql`UPDATE lesson_plans SET uid = NULL WHERE id = ${fx.plan.id}`),
    ).rejects.toThrow()
    const other = (
      await fx.payload.findByID({
        collection: 'users',
        id: fx.users.teacher.id,
        overrideAccess: true,
      })
    ).uid
    await expect(
      db.execute(sql`UPDATE users SET uid = ${other} WHERE id = ${fx.users.editor.id}`),
    ).rejects.toThrow()
  })

  it('makes the 2026-10-29 identity columns NOT NULL, and the new uids UNIQUE', async () => {
    // Read from the catalogue rather than by writing: these tables may hold no rows yet.
    const columns = rowsOf<{ table_name: string; column_name: string; is_nullable: string }>(
      await drizzleOf(fx.payload).execute(sql`
        SELECT table_name, column_name, is_nullable FROM information_schema.columns
        WHERE table_schema = 'public' AND column_name IN ('uid', 'origin_installation')
          AND table_name IN ('users', 'lesson_bundle_versions', 'messages',
                             'discussion_topics', 'discussion_replies', 'decks',
                             'deck_versions', 'supporting_files')`),
    )
    const expected = [
      'deck_versions.origin_installation',
      'deck_versions.uid',
      'decks.uid',
      'discussion_replies.origin_installation',
      'discussion_replies.uid',
      'discussion_topics.origin_installation',
      'discussion_topics.uid',
      'lesson_bundle_versions.origin_installation',
      'lesson_bundle_versions.uid',
      'messages.origin_installation',
      'messages.uid',
      'supporting_files.origin_installation',
      'supporting_files.uid',
      'users.origin_installation',
      'users.uid',
    ]
    expect(columns.map((c) => `${c.table_name}.${c.column_name}`).sort()).toEqual(expected)
    for (const c of columns) expect(c.is_nullable, `${c.table_name}.${c.column_name}`).toBe('NO')
    const unique = rowsOf<{ indexname: string }>(
      await drizzleOf(fx.payload).execute(sql`
        SELECT indexname FROM pg_indexes WHERE indexdef LIKE 'CREATE UNIQUE INDEX%'
          AND indexname IN ('messages_uid_idx', 'discussion_topics_uid_idx', 'discussion_replies_uid_idx',
                            'decks_uid_idx', 'deck_versions_uid_idx', 'supporting_files_uid_idx')`),
    )
    expect(unique).toHaveLength(6)
  })
})

describe('who can read a person’s worldwide id', () => {
  it('the person and Site Administrators — no one else', async () => {
    const path = `/api/users/${fx.users.teacher.id}`
    const own = (await (await get(path, 'teacher')).json()) as { uid?: string }
    expect(own.uid).toMatch(UUID)
    const admin = (await (await get(path, 'siteAdmin')).json()) as { uid?: string }
    expect(admin.uid).toBe(own.uid)
    for (const role of ['subjectAdmin', 'editor'] as RoleKey[]) {
      const response = await get(path, role)
      if (response.ok) expect(((await response.json()) as { uid?: string }).uid).toBeUndefined()
      else expect([403, 404]).toContain(response.status)
    }
    // The directory: the caller may see only their OWN uid (read like email: self or Site Admin).
    const list = (await (await get('/api/users?limit=100', 'editor')).json()) as {
      docs?: { id: number; uid?: string }[]
    }
    expect(list.docs?.length).toBeGreaterThan(1)
    for (const doc of list.docs ?? []) {
      if (doc.id === fx.users.editor.id) expect(doc.uid, 'own uid').toMatch(UUID)
      else expect(doc.uid, `user ${doc.id} uid visible to another user`).toBeUndefined()
    }
  })

  it('a person’s origin installation is read the same way', async () => {
    const path = `/api/users/${fx.users.teacher.id}`
    const own = (await (await get(path, 'teacher')).json()) as { originInstallation?: string }
    expect(own.originInstallation).toBe(await readInstallationId(fx.payload))
    const admin = (await (await get(path, 'siteAdmin')).json()) as { originInstallation?: string }
    expect(admin.originInstallation).toBe(own.originInstallation)
    for (const role of ['subjectAdmin', 'editor'] as RoleKey[]) {
      const response = await get(path, role)
      if (response.ok) {
        const body = (await response.json()) as { originInstallation?: string }
        expect(body.originInstallation).toBeUndefined()
      } else expect([403, 404]).toContain(response.status)
    }
  })

  it('a version’s uid is readable by anyone who can read the version', async () => {
    const body = (await (
      await get(`/api/lesson-bundle-versions/${fx.version.id}`, 'teacher')
    ).json()) as {
      uid?: string
    }
    expect(body.uid).toMatch(UUID)
  })
})

describe('no API write sets or changes a uid', () => {
  it('a Site Administrator’s PATCH cannot change a person’s uid', async () => {
    const before = (
      await fx.payload.findByID({
        collection: 'users',
        id: fx.users.teacher.id,
        overrideAccess: true,
      })
    ).uid
    const response = await fetch(url(`/api/users/${fx.users.teacher.id}`), {
      method: 'PATCH',
      headers: { Authorization: `JWT ${tokens.siteAdmin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ uid: '00000000-0000-4000-8000-000000000000' }),
    })
    expect(response.status).toBeLessThan(500)
    const after = (
      await fx.payload.findByID({
        collection: 'users',
        id: fx.users.teacher.id,
        overrideAccess: true,
      })
    ).uid
    expect(after).toBe(before)
  })
})

describe('no API write chooses an origin or a message uid', () => {
  it('a message POST gets its own uid and this installation, whatever it sends', async () => {
    const response = await fetch(url('/api/messages'), {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.teacher}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recipient: fx.users.editor.id,
        body: `${MARK}forged identity`,
        uid: '00000000-0000-4000-8000-000000000000',
        originInstallation: 'forged',
      }),
    })
    expect(response.status).toBe(201)
    const { doc } = (await response.json()) as { doc: { id: number } }
    const stored = await fx.payload.findByID({
      collection: 'messages',
      id: doc.id,
      overrideAccess: true,
    })
    expect(stored.uid).toMatch(UUID)
    expect(stored.uid).not.toBe('00000000-0000-4000-8000-000000000000')
    expect(stored.originInstallation).toBe(await readInstallationId(fx.payload))
  })
})

describe('a teacher’s save from an ARES release', () => {
  it('gets a fresh uid and never inherits the release fingerprint', async () => {
    const fingerprint = `ares-content-v1:sha256:${'a'.repeat(64)}`
    // Make the fixture's source version an ARES release, as ingest would have stamped it.
    await drizzleOf(fx.payload).execute(
      sql`UPDATE lesson_bundle_versions SET release_fingerprint = ${fingerprint} WHERE id = ${fx.version.id}`,
    )
    const source = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: fx.version.id,
      depth: 0,
      overrideAccess: true,
    })
    expect(source.releaseFingerprint).toBe(fingerprint)
    const body = new FormData()
    // The full source document, identity included — exactly what an editor form round-trips.
    body.set(
      'data',
      JSON.stringify({
        ...source,
        lessons: source.lessons!.map((lesson) => ({ ...lesson, overview: `${MARK}identity edit` })),
      }),
    )
    const response = await fetch(url(`/api/lesson-bundle-versions/${fx.version.id}/save-as-new`), {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.editor}` },
      body,
    })
    expect(response.status).toBe(200)
    const { adminUrl } = (await response.json()) as { adminUrl: string }
    const created = await fx.payload.findByID({
      collection: 'lesson-bundle-versions',
      id: Number(adminUrl.split('/').pop()),
      depth: 0,
      overrideAccess: true,
    })
    expect(created.uid).toMatch(UUID)
    expect(created.uid).not.toBe(source.uid)
    expect(created.releaseFingerprint ?? null).toBeNull()
    // Ancestry by worldwide key: the release is named by its fingerprint, aligned with `lineage`, and
    // the origin is this installation — none of it taken from the round-tripped source document.
    expect(created.sourceVersionKey).toBe(fingerprint)
    expect(created.lineage).toEqual([...(source.lineage ?? []), source.id])
    expect(created.lineageKeys).toHaveLength(created.lineage!.length)
    expect(created.lineageKeys!.at(-1)).toBe(fingerprint)
    expect(created.originInstallation).toBe(await readInstallationId(fx.payload))
  })
})

describe('worldwide identities for presentations and other files', () => {
  const forged = {
    uid: '00000000-0000-4000-8000-000000000000',
    originInstallation: 'arbitrary origin',
    releaseFingerprint: 'arbitrary fingerprint',
    sourceVersionKey: 'arbitrary parent',
    lineageKeys: ['arbitrary ancestor'],
  }

  const storedVersion = (id: number) =>
    fx.payload.findByID({ collection: 'deck-versions', id, depth: 0, overrideAccess: true })

  function saveDeck(source: DeckVersion, spec = source.spec) {
    const body = new FormData()
    body.set('data', JSON.stringify({ ...source, ...forged, spec }))
    return fetch(url(`/api/deck-versions/${source.id}/save-as-new`), {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.editor}` },
      body,
    })
  }

  it('stamps imports and saves and keeps the keys after deleting a parent', async () => {
    const spec = pilotDeckSpec()
    const body = new FormData()
    body.set('lessonPlan', String(fx.plan.id))
    body.append('file', new File([JSON.stringify(spec)], 'L1.spec.json'))
    const imported = await fetch(url('/api/decks/upload'), {
      method: 'POST',
      headers: { Authorization: `JWT ${tokens.subjectAdmin}` },
      body,
    })
    const result = (await imported.json()) as { decks: { id: number }[] }
    expect(imported.status, JSON.stringify(result)).toBe(200)
    const deck = await fx.payload.findByID({
      collection: 'decks',
      id: result.decks[0].id,
      depth: 0,
    })
    expect(deck.uid).toMatch(UUID)
    const root = await storedVersion(relId(deck.officialVersion)!)
    const origin = await readInstallationId(fx.payload)
    const fingerprint = deckReleaseFingerprint(spec)
    expect(root.uid).toMatch(UUID)
    expect(root.originInstallation).toBe(origin)
    expect(root.releaseFingerprint).toBe(fingerprint)
    expect(root.sourceVersionKey).toBeFalsy()
    expect(root.lineageKeys ?? []).toEqual([])

    // A form that submits only identity edits is still a no-op.
    const noChange = await saveDeck(root)
    expect(noChange.status).toBe(400)
    expect(await noChange.text()).toContain('No changes to save')

    const save = async (source: DeckVersion, line: string) => {
      const response = await saveDeck(source, { ...source.spec, lesson_oneliner: line })
      const saved = (await response.json()) as { id: number }
      expect(response.status, JSON.stringify(saved)).toBe(200)
      return storedVersion(saved.id)
    }

    const parent = await save(root, 'The first saved change.')
    expect(parent.uid).toMatch(UUID)
    expect(parent.uid).not.toBe(forged.uid)
    expect(parent.uid).not.toBe(root.uid)
    expect(parent.originInstallation).toBe(origin)
    expect(parent.releaseFingerprint ?? null).toBeNull()
    expect(parent.sourceVersionKey).toBe(fingerprint)
    expect(parent.lineageKeys).toEqual([fingerprint])

    const child = await save(parent, 'The next saved change.')
    expect(child.uid).toMatch(UUID)
    expect(child.uid).not.toBe(parent.uid)
    expect(child.originInstallation).toBe(origin)
    expect(child.sourceVersionKey).toBe(parent.uid)
    expect(child.lineageKeys).toEqual([fingerprint, parent.uid])

    const patch = await fetch(url(`/api/deck-versions/${child.id}`), {
      method: 'PATCH',
      headers: { Authorization: `JWT ${tokens.siteAdmin}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(forged),
    })
    expect(patch.status).toBe(403)

    const trusted = await fx.payload.create({
      collection: 'deck-versions',
      data: {
        ...forged,
        deck: deck.id,
        subjectGrade: fx.subjectGrade.id,
        semver: '9.0.0',
        spec: stripIds(child.spec) as DeckVersion['spec'],
        sourceVersion: child.id,
      },
      overrideAccess: true,
      depth: 0,
    })
    expect(trusted.uid).toMatch(UUID)
    expect(trusted.uid).not.toBe(forged.uid)
    expect(trusted.originInstallation).toBe(origin)
    expect(trusted.releaseFingerprint ?? null).toBeNull()
    expect(trusted.sourceVersionKey).toBe(child.uid)
    expect(trusted.lineageKeys).toEqual([fingerprint, parent.uid, child.uid])

    const updated = await fx.payload.update({
      collection: 'deck-versions',
      id: trusted.id,
      data: forged,
      overrideAccess: true,
    })
    expect(updated).toMatchObject({
      uid: trusted.uid,
      originInstallation: trusted.originInstallation,
      releaseFingerprint: trusted.releaseFingerprint,
      sourceVersionKey: trusted.sourceVersionKey,
      lineageKeys: trusted.lineageKeys,
    })
    const updatedRoot = await fx.payload.update({
      collection: 'deck-versions',
      id: root.id,
      data: forged,
      overrideAccess: true,
    })
    expect(updatedRoot.releaseFingerprint).toBe(fingerprint)
    expect(updatedRoot.sourceVersionKey).toBeFalsy()
    expect(updatedRoot.lineageKeys ?? []).toEqual([])
    const deleted = await fetch(url(`/api/deck-versions/${parent.id}`), {
      method: 'DELETE',
      headers: { Authorization: `JWT ${tokens.siteAdmin}` },
    })
    expect(deleted.ok).toBe(true)
    const after = await storedVersion(child.id)
    expect(relId(after.sourceVersion)).toBeNull()
    expect(after.sourceVersionKey).toBe(parent.uid)
    expect(after.lineageKeys).toEqual([fingerprint, parent.uid])
  })

  it('hashes the stored supporting-file bytes on create and on replacement', async () => {
    const paper = await readFile(
      new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url),
    )
    const upload = (data: Buffer) => ({
      name: 'quick-check.pdf',
      mimetype: 'application/pdf',
      data,
      size: data.length,
    })
    const hash = (data: Buffer) => `sha256:${createHash('sha256').update(data).digest('hex')}`
    const file = await fx.payload.create({
      collection: 'supporting-files',
      data: {
        uid: forged.uid,
        originInstallation: forged.originInstallation,
        contentHash: 'arbitrary hash',
        title: `${MARK}Quick check`,
        lessonPlan: fx.plan.id,
        kind: 'quick-check',
      },
      file: upload(paper),
      user: fx.users.siteAdmin,
      overrideAccess: true,
    })
    expect(file.uid).toMatch(UUID)
    expect(file.uid).not.toBe(forged.uid)
    expect(file.originInstallation).toBe(await readInstallationId(fx.payload))
    expect(file.contentHash).toBe(hash(paper))

    const replacement = Buffer.concat([paper, Buffer.from('\n% Replacement\n')])
    const replaced = await fx.payload.update({
      collection: 'supporting-files',
      id: file.id,
      data: { contentHash: 'arbitrary hash' },
      file: upload(replacement),
      user: fx.users.siteAdmin,
      overrideAccess: true,
    })
    expect(replaced.uid).toBe(file.uid)
    expect(replaced.originInstallation).toBe(file.originInstallation)
    expect(replaced.contentHash).not.toBe(file.contentHash)
    const response = await get(`/api/supporting-files/file/${replaced.filename}`, 'teacher')
    expect(response.status).toBe(200)
    expect(replaced.contentHash).toBe(hash(Buffer.from(await response.arrayBuffer())))
    expect(replaced.contentHash).toBe(hash(replacement))

    const renamed = await fx.payload.update({
      collection: 'supporting-files',
      id: file.id,
      data: { title: `${MARK}Renamed quick check`, contentHash: 'arbitrary hash' },
      user: fx.users.siteAdmin,
      overrideAccess: true,
    })
    expect(renamed.contentHash).toBe(replaced.contentHash)
  })
})
