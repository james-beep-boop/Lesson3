import { randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { sql } from '@payloadcms/db-postgres'
import sharp from 'sharp'
import { createLocalReq } from 'payload'
import { expect, it, vi } from 'vitest'

import { sha256 } from '../../src/ingest/lessonManifest'
import { relId } from '../../src/lib/relId'
import { readDeckSpec, storeDeckSpec } from '../../src/decks/storage'
import { installedMaterials, newestMaterialsDate } from '../../src/ingest/schoolSetup/installed'
import { INSTALLED } from '../../src/ingest/schoolSetup/plan'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import {
  jobPhone,
  runSetupImport,
  SETUP_MATERIALS_TASK,
  type SetupImport,
} from '../../src/ingest/schoolSetup/run'
import { incomingSources } from '../../src/ingest/schoolSetup/sources'
import { setupZip } from '../../src/ingest/schoolSetup/zipSnapshot'
import { setupStatus } from '../../src/ingest/schoolSetup/status'
import { signSetup } from '../../src/ingest/aresUpload/tokens'
import type { DeckVersion } from '../../src/payload-types'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture } from '../helpers/fixtures'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

it('imports only the winning materials and reads their release date from Postgres', async () => {
  const fx = await setupRoleFixture()
  const dir = await mkdtemp(join(tmpdir(), 'setup-int-'))
  const original = process.env.SCHOOL_INCOMING_DIR
  process.env.SCHOOL_INCOMING_DIR = dir
  try {
    const release = setupReleaseFixture()
    release.plan.META.subject = fx.subject.name
    release.plan.META.grade = fx.subjectGrade.grade
    release.plan.META.titleDoc = `${MARK} setup materials`
    const documentPath = `${release.plan.META.filePrefix}_StudentMaterials.pdf`
    const olderDocument = await readFile(
      new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url),
    )
    const newerDocument = Buffer.concat([olderDocument, Buffer.from('\n% Newer copy\n')])
    const picturePath = `${release[9].spec.hero.art_id}.png`
    const picture = await sharp({
      create: { width: 16, height: 9, channels: 3, background: '#336699' },
    })
      .png()
      .toBuffer()
    const newerDeck = { ...release[9].spec, lesson_title_short: 'Updated presentation' }
    const earlier = await setupZipFixture(
      [
        { path: 'plan.json', data: release.plan, kind: 'lesson-plan' },
        { path: 'L01.spec.json', data: release[1].spec, kind: 'lesson-deck' },
        { path: 'L09.spec.json', data: release[9].spec, kind: 'lesson-deck' },
        { path: documentPath, data: olderDocument, kind: 'supporting-file' },
      ],
      '2026-11-27',
    )
    const later = await setupZipFixture(
      [
        { path: 'L09.spec.json', data: newerDeck, kind: 'lesson-deck' },
        { path: documentPath, data: newerDocument, kind: 'supporting-file' },
        { path: picturePath, data: picture, kind: 'deck-art' },
      ],
      '2026-12-01',
    )
    await writeFile(join(dir, 'older.zip'), earlier)
    await writeFile(join(dir, 'newer.zip'), later)
    const req = await createLocalReq(
      { user: { ...fx.users.siteAdmin, collection: 'users' } },
      fx.payload,
    )
    const sources = await incomingSources()
    const selected = sources.map(({ id }) => id)
    const review = await reviewTeachingMaterials(req, sources, selected)
    expect(review.selectedRows.size, JSON.stringify(review.summary)).toBe(5)
    await runSetupImport(req, {
      owner: fx.users.siteAdmin.id,
      sources: selected,
      selected,
      review: review.report.checkToken,
    })

    const planVersions = await fx.payload.find({
      collection: 'lesson-bundle-versions',
      where: { 'meta.unitId': { equals: release.plan.META.unitId } },
    })
    expect(planVersions.docs).toMatchObject([{ semver: '1.0.0', aresReleaseDate: '2026-11-27' }])
    const deckVersions = await fx.payload.find({
      collection: 'deck-versions',
      where: {
        'spec.lessonId': { in: [release[1].ids.lessonId, release[9].ids.lessonId] },
      },
    })
    const supporting = await fx.payload.find({
      collection: 'supporting-files',
      where: { lessonPlan: { equals: relId(planVersions.docs[0].lessonPlan) } },
    })
    expect(supporting.docs).toHaveLength(2)
    expect(supporting.docs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'student-materials',
          aresReleaseDate: '2026-12-01',
          contentHash: `sha256:${sha256(newerDocument)}`,
        }),
        expect.objectContaining({
          kind: 'deck-art',
          aresReleaseDate: '2026-12-01',
          lessonNumber: 9,
        }),
      ]),
    )
    expect(deckVersions.docs).toHaveLength(2)
    for (const version of deckVersions.docs) expect(version.semver).toBe('1.0.0')
    expect(
      deckVersions.docs.map(({ spec, aresReleaseDate }) => [readDeckSpec(spec), aresReleaseDate]),
    ).toEqual(
      expect.arrayContaining([
        [
          expect.objectContaining({ lesson_title_short: newerDeck.lesson_title_short }),
          '2026-12-01',
        ],
        [
          expect.objectContaining({ lesson_title_short: release[1].spec.lesson_title_short }),
          '2026-11-27',
        ],
      ]),
    )

    const payload = fx.payload
    const db = drizzleOf(payload)
    const official = deckVersions.docs.find(
      ({ aresReleaseDate }) => aresReleaseDate === '2026-11-27',
    )!
    // Dates beyond the other fixture releases make each source's contribution observable.
    const planDate = '2099-01-01'
    const deckDate = '2099-01-02'
    await db.execute(sql`
      UPDATE lesson_bundle_versions SET ares_identity_release_date = ${planDate}
      WHERE id = ${planVersions.docs[0].id}
    `)
    await payload.update({
      collection: 'deck-versions',
      id: official.id,
      data: { aresReleaseDate: deckDate },
    })
    const addDeckVersion = (
      semver: string,
      dates: Pick<DeckVersion, 'author' | 'aresReleaseDate' | 'setupFileDate'>,
    ) =>
      payload.create({
        collection: 'deck-versions',
        data: {
          ...dates,
          semver,
          deck: relId(official.deck)!,
          subjectGrade: fx.subjectGrade.id,
          spec: storeDeckSpec(release[1].spec) as DeckVersion['spec'],
        },
      })
    await addDeckVersion('1.0.1', { author: fx.users.editor.id, aresReleaseDate: '2099-01-03' })

    const expectDate = async (expected: string) => {
      const { materials } = await installedMaterials({ payload })
      const inventoryDate = materials
        .filter(({ guessed }) => !guessed)
        .map(({ date }) => date ?? '')
        .sort()
        .at(-1)
      expect(inventoryDate).toBe(expected)
      expect(await newestMaterialsDate(payload)).toBe(inventoryDate)
    }
    await expectDate(deckDate)

    // The later row wins when the two dates tie. Its date is guessed, so the plan now wins.
    const guessed = await addDeckVersion('1.0.2', { setupFileDate: deckDate })
    await db.execute(sql`
      UPDATE deck_versions SET created_at = '2099-01-04' WHERE id = ${guessed.id}
    `)
    await expectDate(planDate)

    await db.execute(sql`UPDATE deck_versions SET replaced_at = now() WHERE id = ${guessed.id}`)
    await expectDate(deckDate)
  } finally {
    if (original === undefined) delete process.env.SCHOOL_INCOMING_DIR
    else process.env.SCHOOL_INCOMING_DIR = original
    await rm(dir, { recursive: true, force: true })
    await fx.teardown()
  }
}, 120_000)

it('finishes a phone ZIP setup job when an older document could not be moved after commit', async () => {
  const fx = await setupRoleFixture()
  const { payload } = fx
  const original = await payload.findGlobal({ slug: 'system-settings' })
  const dir = await mkdtemp(join(tmpdir(), 'setup-cleanup-int-'))
  vi.stubEnv('SCHOOL_INCOMING_DIR', dir)
  vi.stubEnv('ARTIFACT_CACHE_DIR', dir)
  try {
    const release = setupReleaseFixture()
    release.plan.META.subject = fx.subject.name
    release.plan.META.grade = fx.subjectGrade.grade
    release.plan.META.titleDoc = `${MARK} setup cleanup`
    const path = `${release.plan.META.filePrefix}_StudentMaterials.pdf`
    const older = await readFile(
      new URL('../fixtures/pdf-library/public-wire.pdf', import.meta.url),
    )
    const newer = Buffer.concat([older, Buffer.from('\n% Newer copy\n')])
    const olderZip = join(dir, 'older.zip')
    await writeFile(
      olderZip,
      await setupZipFixture(
        [
          { path: 'plan.json', data: release.plan, kind: 'lesson-plan' },
          { path, data: older, kind: 'supporting-file' },
        ],
        '2026-11-27',
      ),
    )
    const owner = fx.users.siteAdmin.id
    const req = await createLocalReq(
      { user: { ...fx.users.siteAdmin, collection: 'users' } },
      payload,
    )
    const incoming = await incomingSources()
    const selected = incoming.map(({ id }) => id)
    const review = await reviewTeachingMaterials(req, incoming, selected)
    await runSetupImport(req, {
      owner,
      sources: selected,
      selected,
      review: review.report.checkToken,
    })
    await rm(olderZip)

    const ticket = randomUUID()
    const zip = setupZip(ticket)
    await mkdir(dirname(zip), { recursive: true })
    await writeFile(
      zip,
      await setupZipFixture(
        [
          { path: 'L01.spec.json', data: release[1].spec, kind: 'lesson-deck' },
          { path, data: newer, kind: 'supporting-file' },
        ],
        '2026-12-01',
      ),
    )
    const phone = { id: ticket, label: 'New teaching materials.zip' }
    const selection: SetupImport = {
      owner,
      ticket,
      phone,
      sources: [phone.id],
      selected: [INSTALLED, phone.id],
      review: '',
    }
    const checked = await reviewTeachingMaterials(req, [jobPhone(selection)!], selection.selected)
    expect(checked.summary.requiresPassword).toBe(true)
    selection.review = checked.report.checkToken
    const job = await payload.jobs.queue({
      task: SETUP_MATERIALS_TASK,
      input: { selection, signature: signSetup(payload, selection) },
    })
    await payload.updateGlobal({
      slug: 'system-settings',
      data: { setupMaterialsJobId: job.id, setupMaterialsSkipped: false, setupPreparation: null },
    })
    const remove = vi.spyOn(payload, 'delete').mockRejectedValueOnce(new Error('Delete failed'))
    try {
      const result = await payload.jobs.run({ where: { id: { equals: job.id } } })
      expect(result.jobStatus?.[job.id]?.status).toBe('success')
      expect(remove).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ collection: 'supporting-files' }),
      )
    } finally {
      remove.mockRestore()
    }

    const deckVersions = await payload.find({
      collection: 'deck-versions',
      where: { 'spec.lessonId': { equals: release[1].ids.lessonId } },
    })
    expect(deckVersions.docs).toMatchObject([{ semver: '1.0.0', aresReleaseDate: '2026-12-01' }])
    const deck = await payload.findByID({
      collection: 'decks',
      id: relId(deckVersions.docs[0].deck)!,
    })
    const { docs: documents } = await payload.find({
      collection: 'supporting-files',
      where: { lessonPlan: { equals: relId(deck.lessonPlan) } },
      sort: 'id',
    })
    expect(documents).toMatchObject([
      { aresReleaseDate: '2026-11-27' },
      { aresReleaseDate: '2026-12-01' },
    ])
    const settings = await payload.findGlobal({ slug: 'system-settings' })
    expect(await setupStatus(payload, settings)).toMatchObject({
      state: expect.stringMatching(/^(preparing|ready|partlyReady)$/),
      cleanupWarnings: [
        {
          message: expect.stringContaining(
            'Your materials are installed. 1 older supporting document',
          ),
          documents: [{ id: documents[0].id, title: path }],
        },
      ],
    })
    await expect(readFile(zip)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    vi.unstubAllEnvs()
    await payload.updateGlobal({
      slug: 'system-settings',
      data: {
        setupMaterialsJobId: original.setupMaterialsJobId ?? null,
        setupMaterialsSkipped: original.setupMaterialsSkipped ?? false,
        setupPreparation: original.setupPreparation ?? null,
      },
    })
    await rm(dir, { recursive: true, force: true })
    await fx.teardown()
  }
}, 120_000)
