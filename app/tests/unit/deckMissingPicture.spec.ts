/**
 * Issue 656: a presentation picture whose record survives but whose file is gone from storage. A
 * download still fails loudly; the editor's real slide and the save check build anyway and let the
 * builder report the picture as missing, so a word edit elsewhere is not refused for it.
 */
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { PayloadRequest } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { DeckBuildError } from '../../src/decks'
import { builderNotes, newBuilderErrors } from '../../src/decks/buildMessages'
import { deckArtIds } from '../../src/decks/spec'
import pilotBundle from '../../src/decks/vendor/fixtures/Biology_Cell_Structure_data.json'
import { rawToBundle } from '../../src/ingest/toBundle'
import type { LessonBundleVersion } from '../../src/payload-types'
import { pilotDeckSpec } from '../helpers/pilotDeckSpec'
import { withAresIds } from '../helpers/pilotV2Fixture'

vi.mock('../../src/decks/art', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/decks/art')>()),
  // Every picture has a record; only `kept.png` has a file.
  findDeckArt: async (_req: unknown, _plan: number, _lesson: number, artId: string) => ({
    id: artId.length,
    filename: artId === keptId ? 'kept.png' : 'gone.png',
    mimeType: 'image/png',
  }),
}))

const { buildDeckFromSpec, findDeckPictures, loadDeckArt } =
  await import('../../src/decks/renderVersion')

const spec = pilotDeckSpec()
const [keptId, ...goneIds] = [...deckArtIds(spec)].filter(Boolean)
const planVersion = rawToBundle(withAresIds(pilotBundle)) as unknown as LessonBundleVersion
let staticDir: string
let req: PayloadRequest

beforeAll(async () => {
  staticDir = await mkdtemp(join(tmpdir(), 'deck-art-'))
  // The smallest PNG: the builder only needs a file it can place.
  await writeFile(
    join(staticDir, 'kept.png'),
    Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
      'base64',
    ),
  )
  req = {
    payload: {
      collections: { 'supporting-files': { config: { upload: { staticDir } } } },
      logger: { warn: vi.fn() },
    },
  } as unknown as PayloadRequest
})

afterAll(async () => {
  await rm(staticDir, { recursive: true, force: true })
})

describe('a picture record whose file is missing', () => {
  it('fails a download, as before, now naming the picture in plain words (issue 712)', async () => {
    expect(goneIds.length).toBeGreaterThan(0)
    const pictures = await findDeckPictures(req, 1, 1, spec, planVersion)
    const refusal = await loadDeckArt(req, pictures).catch((error: unknown) => error)
    expect(refusal).toBeInstanceOf(DeckBuildError)
    expect((refusal as DeckBuildError).lines).toEqual([
      `The picture “${goneIds[0]}” is missing. Ask an administrator to upload the files again.`,
    ])
    const art = await loadDeckArt(req, pictures, { leaveOutMissing: true })
    expect([...art.keys()]).toEqual([keptId])
  })

  it('is reported by the builder for the real slide, and is not the edit’s problem on save', async () => {
    vi.stubEnv('DECK_ALLOW_MISSING_ART', '')
    const before = await buildDeckFromSpec(req, { planId: 1, lessonNumber: 1, planVersion, spec })
    expect(before.pptx).not.toBeNull()
    const missing = builderNotes(before.report, spec).errors.map(({ text }) => text)
    expect(missing).toHaveLength(goneIds.length)
    for (const id of goneIds) {
      expect(missing).toContainEqual(expect.stringContaining(`The picture “${id}” is missing.`))
    }

    // A typo fixed on another slide.
    // The version has only some of its document IDs, which would stop a build with them (issue 1212).
    const edited = { ...structuredClone(spec), documents: { TeacherNotes: 'ARES-D-00000002' } }
    edited.slides[5]!.title = `${spec.slides[5]!.title}.`
    const after = await buildDeckFromSpec(req, {
      planId: 1,
      lessonNumber: 1,
      planVersion,
      spec: edited,
    })
    expect(after.report.errors).toHaveLength(goneIds.length)
    expect(
      newBuilderErrors({ report: after.report, spec: edited }, { report: before.report, spec }),
    ).toEqual([])
    vi.unstubAllEnvs()
  }, 60_000)
})
