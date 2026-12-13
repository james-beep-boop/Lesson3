import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createLocalReq } from 'payload'
import { expect, it } from 'vitest'

import { sha256 } from '../../src/ingest/lessonManifest'
import { relId } from '../../src/lib/relId'
import { readDeckSpec } from '../../src/decks/storage'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import { runSetupImport } from '../../src/ingest/schoolSetup/run'
import { incomingSources } from '../../src/ingest/schoolSetup/sources'
import { MARK, setupRoleFixture } from '../helpers/fixtures'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

it('imports only the winning plans and presentations at 1.0.0', async () => {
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
  } finally {
    if (original === undefined) delete process.env.SCHOOL_INCOMING_DIR
    else process.env.SCHOOL_INCOMING_DIR = original
    await rm(dir, { recursive: true, force: true })
    await fx.teardown()
  }
}, 120_000)
