/**
 * The first import of teaching materials must not hold the importing administrator's account row
 * (issue 1346; Mark's v1.26/v1.27 reports on coordination #297). The import is one long transaction
 * of 6 to 10 minutes at a school. Payload saves a user (a sign-in's new session, the welcome window's
 * choice) as `INSERT … ON CONFLICT (id) DO UPDATE SET id = …`, which takes the same row lock as
 * `FOR UPDATE`, and that waits for any `FOR KEY SHARE` a foreign key to the row holds. So while
 * the import's own writes referenced the administrator (`lesson_plans.official_changed_by_id`), the
 * administrator could not sign in or dismiss the welcome window until the import committed.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq } from 'payload'
import { expect, it, vi } from 'vitest'

import { reviewTeachingMaterials } from '../../src/ingest/schoolSetup/review'
import { runSetupImport } from '../../src/ingest/schoolSetup/run'
import { incomingSources } from '../../src/ingest/schoolSetup/sources'
import { relId } from '../../src/lib/relId'
import { drizzleOf } from '../helpers/db'
import { MARK, setupRoleFixture } from '../helpers/fixtures'
import { setupReleaseFixture, setupZipFixture } from '../helpers/setupZip'

it('leaves the administrator free to sign in and save while the setup import is still open', async () => {
  const fx = await setupRoleFixture()
  const { payload } = fx
  const admin = fx.users.siteAdmin
  const dir = await mkdtemp(join(tmpdir(), 'setup-account-lock-'))
  vi.stubEnv('SCHOOL_INCOMING_DIR', dir)
  try {
    const release = setupReleaseFixture()
    release.plan.META.subject = fx.subject.name
    release.plan.META.grade = fx.subjectGrade.grade
    release.plan.META.titleDoc = `${MARK} setup account lock`
    await writeFile(
      join(dir, 'materials.zip'),
      await setupZipFixture(
        [
          { path: 'plan.json', data: release.plan, kind: 'lesson-plan' },
          { path: 'L01.spec.json', data: release[1].spec, kind: 'lesson-deck' },
        ],
        '2026-11-27',
      ),
    )
    const req = await createLocalReq({ user: { ...admin, collection: 'users' } }, payload)
    const sources = await incomingSources()
    const selected = sources.map(({ id }) => id)
    const review = await reviewTeachingMaterials(req, sources, selected)
    const checked: string[] = []

    await runSetupImport(
      req,
      { owner: admin.id, sources: selected, selected, review: review.report.checkToken },
      undefined,
      async (preparation) => {
        // `installed` is saved inside the import's transaction, after every write and before the
        // commit: the moment a technician meets the welcome window or signs in again.
        if (!('installed' in preparation)) return
        // The strongest row lock Payload's own user save takes. Another connection, no waiting.
        await drizzleOf(payload).execute(
          sql`SELECT id FROM users WHERE id = ${admin.id} FOR UPDATE NOWAIT`,
        )
        checked.push('row lock')
        // And a real Payload save of the same account, on its own transaction.
        const saved = await Promise.race([
          payload
            .update({
              collection: 'users',
              id: admin.id,
              data: { adminWelcomeDeferredAt: new Date().toISOString() },
              depth: 0,
              overrideAccess: true,
            })
            .then(() => 'saved'),
          delay(5_000, 'timed out'),
        ])
        expect(saved, 'saving the administrator must not wait for the import').toBe('saved')
        checked.push('payload save')
      },
    )
    expect(checked).toEqual(['row lock', 'payload save'])

    // The uploader is still recorded once the import has committed.
    const { docs: plans } = await payload.find({
      collection: 'lesson-plans',
      where: { aresUnitId: { equals: release.plan.META.unitId } },
      depth: 0,
    })
    expect(plans).toHaveLength(1)
    expect(plans[0]).toMatchObject({ officialChangeSource: 'upload' })
    await expect
      .poll(
        async () =>
          relId(
            (await payload.findByID({ collection: 'lesson-plans', id: plans[0].id, depth: 0 }))
              .officialChangedBy,
          ),
        { timeout: 5_000 },
      )
      .toBe(admin.id)
  } finally {
    vi.unstubAllEnvs()
    await rm(dir, { recursive: true, force: true })
  }
  // A whole setup import (review, write, prepare): 4 s locally, more on CI's shared runners.
}, 60_000)
