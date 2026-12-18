import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PayloadRequest } from 'payload'
import { expect, it, vi } from 'vitest'

import { validatePlanContent } from '../../src/ingest'
import type { PlanDestination } from '../../src/ingest/aresUpload/types'
import {
  INSTALLED,
  materialKey,
  newestMaterials,
  type Material,
  type MaterialKind,
} from '../../src/ingest/schoolSetup/plan'
import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import {
  chooseSources,
  incomingSources,
  inspectSetupSource,
} from '../../src/ingest/schoolSetup/sources'
import { teachingMaterialsProgress } from '../../src/lib/setupProgress'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

const plan: PlanDestination = {
  id: 1,
  official: 1,
  subjectGrade: 1,
  subject: 'Chemistry',
  grade: 10,
  title: 'Acids',
  substrandId: '1.1',
  prefix: 'Chemistry_Acids',
  outputDir: 'Chemistry',
  unitId: 'unit-1',
  lessonIds: ['lesson-1', 'lesson-2'],
  lessons: [
    { number: 1, title: 'Acids' },
    { number: 2, title: 'Bases' },
  ],
}

it.each(['plan', 'deck', 'picture', 'document'] as const)(
  'keeps the installed %s on equal dates',
  (kind: MaterialKind) => {
    const item: Material = {
      match: { kind, plan, lesson: 1, name: 'fixture' },
      source: INSTALLED,
      date: '2026-12-01',
    }
    const zip = { ...item, source: 'zip' }
    for (const copies of [
      [item, zip],
      [zip, item],
    ]) {
      expect(newestMaterials(copies).get(materialKey(item.match))).toBe(item)
    }
    expect(
      newestMaterials([item, { ...zip, date: '2026-12-02' }]).get(materialKey(item.match))?.source,
    ).toBe('zip')
  },
)

it('chooses a newer partial phone release, reads file dates and keeps a broken ZIP visible', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'setup-sources-'))
  const seed = setupReleaseFixture()
  seed.plan.META.subject = 'Chemistry'
  validatePlanContent(seed.plan)
  try {
    await writeFile(
      join(dir, 'server.zip'),
      await setupZipFixture(
        [
          { path: 'plan.json', data: seed.plan, kind: 'lesson-plan' },
          { path: 'L01.spec.json', data: seed[1].spec, kind: 'lesson-deck' },
          { path: 'L09.spec.json', data: seed[9].spec, kind: 'lesson-deck' },
        ],
        '2026-11-27',
      ),
    )
    await writeFile(
      join(dir, 'phone.zip'),
      await setupZipFixture(
        [{ path: 'L09.spec.json', data: seed[9].spec, kind: 'lesson-deck' }],
        '2026-12-01',
        false,
      ),
    )
    await writeFile(join(dir, 'broken.zip'), 'not a ZIP')
    const sources = await incomingSources(dir)
    const req = {
      user: { id: 1, collection: 'users', roles: ['siteAdmin'] },
      payload: { find: vi.fn(async () => ({ docs: [] })), secret: 'setup-spec' },
    } as unknown as PayloadRequest
    const review = await reviewTeachingMaterials(req, sources)
    const phone = review.summary.sources.find(({ label }) => label === 'phone.zip')!
    const server = review.summary.sources.find(({ label }) => label === 'server.zip')!
    expect(phone, JSON.stringify(review.summary)).toMatchObject({
      date: '2026-12-01',
      guessed: true,
      counts: { plan: 0, deck: 1 },
      subjects: ['Chemistry'],
    })
    expect(review.summary.sources.find(({ label }) => label === 'broken.zip')?.error).toMatch(
      /couldn't be read/,
    )
    expect(review.summary.groups).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ source: server.id, kind: 'plan', count: 1 }),
        expect.objectContaining({ source: server.id, kind: 'deck', count: 1 }),
        expect.objectContaining({ source: phone.id, kind: 'deck', count: 1 }),
      ]),
    )
    expect(review.selectedRows.size).toBe(3)
    expect(review.summary.missing).toEqual([])
    const serverOnly = await reviewTeachingMaterials(req, sources, [server.id])
    expect(serverOnly.summary.groups.find(({ kind }) => kind === 'deck')).toMatchObject({
      source: server.id,
      count: 2,
    })
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('refuses paths and symlinks outside the incoming folder', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'setup-links-'))
  try {
    await symlink('/etc/passwd', join(dir, 'outside.zip'))
    const sources = await incomingSources(dir)
    expect(() => chooseSources(sources, ['/etc/passwd'])).toThrow(/no longer available/)
    expect(await inspectSetupSource(sources[0])).toHaveProperty(
      'error',
      "This ZIP couldn't be read.",
    )
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
})

it('estimates the time from completed work and names the finished state', () => {
  expect(teachingMaterialsProgress(0, 4, 0)).toBe(
    '0 of 4 lesson plans and presentations done. Estimating time left…',
  )
  expect(teachingMaterialsProgress(2, 4, 120_000)).toBe(
    '2 of 4 lesson plans and presentations done. About 2 minutes left.',
  )
  expect(teachingMaterialsProgress(2, 6, 1_800_000)).toContain('About 1 hour left.')
  expect(teachingMaterialsProgress(4, 4, 240_000)).toBe('Teaching materials ready')
})
