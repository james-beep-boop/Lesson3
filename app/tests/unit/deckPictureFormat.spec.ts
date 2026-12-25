import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import JSZip from 'jszip'
import type { PayloadRequest } from 'payload'
import sharp from 'sharp'
import { expect, it } from 'vitest'

import { buildDeck } from '../../src/decks'
import { loadDeckArt, type DeckPicture } from '../../src/decks/renderVersion'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

it.each([pilotV2[1].spec.hero.art_id, 'micro_leaf_section'])(
  'embeds supplied JPEG %s in a .jpg media part',
  async (id) => {
    const source = pilotV2[1].spec
    const spec = { ...source, hero: { ...source.hero, art_id: id } }
    const art = await stubArt(spec)
    const jpeg = await sharp(art.get(id)!).jpeg().toBuffer()
    art.set(id, jpeg)

    const zip = await JSZip.loadAsync(await buildDeck(spec, pilotV2Plan(), 1, art))
    const pictures = zip.file(/^ppt\/media\/.+\.jpg$/)
    const bytes = await Promise.all(pictures.map((part) => part.async('nodebuffer')))
    expect(bytes).toContainEqual(jpeg)
  },
  60_000,
)

it('passes stored JPEG bytes through to the builder', async () => {
  const staticDir = await mkdtemp(join(tmpdir(), 'deck-picture-format-'))
  try {
    const { spec } = pilotV2[1]
    const artId = spec.hero.art_id
    const image = (await stubArt(spec)).get(artId)!
    const jpeg = await sharp(image).jpeg().toBuffer()
    const filename = `${artId}.jpeg`
    await writeFile(join(staticDir, filename), jpeg)
    const req = {
      payload: { collections: { 'supporting-files': { config: { upload: { staticDir } } } } },
    } as unknown as PayloadRequest
    const pictures = [{ artId, file: { id: 1, filename, mimeType: 'image/jpeg' } }] as DeckPicture[]
    expect((await loadDeckArt(req, pictures)).get(artId)).toEqual(jpeg)
  } finally {
    await rm(staticDir, { recursive: true, force: true })
  }
})
