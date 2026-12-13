import { spawnSync } from 'node:child_process'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { buildDeck } from '../../src/decks'
import { pilotV2, pilotV2Plan, stubArt } from '../helpers/pilotV2Fixture'

const { spec, aids, ids } = pilotV2[1]
const plan = pilotV2Plan()
const strand = join('Biology', ids.folder)
const inputs = join('_json_for_lesson_editor', strand)
const presentation = join(
  strand,
  'Presentations',
  'Lesson_01_Why_does_our_sukuma_wiki_wilt',
  ids.deck,
)

let dir: string
let original: Buffer
let artFiles: Map<string, Buffer>

async function write(file: string, bytes: Buffer | string) {
  const path = join(dir, file)
  await mkdir(dirname(path), { recursive: true })
  await writeFile(path, bytes)
}

function run(packageFolder: string, ...args: string[]) {
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      'scripts/byte-check-decks.ts',
      join(dir, packageFolder),
      join(dir, 'data'),
      ...args,
    ],
    { encoding: 'utf8', timeout: 30_000 },
  )
  if (result.error) throw result.error
  return { status: result.status, lines: result.stdout.trim().split('\n'), stderr: result.stderr }
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'byte-check-decks-'))
  await write(join('data', strand, 'Biology_Plant_Nutrition_data.json'), JSON.stringify(plan))
})

afterAll(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('with a reference presentation built from the pilot fixture', () => {
  beforeAll(async () => {
    artFiles = await stubArt(spec)
    const jpeg = await sharp(artFiles.get(spec.hero.art_id)!).jpeg().toBuffer()
    artFiles.set(spec.hero.art_id, jpeg)
    original = await buildDeck(spec, plan, ids.lesson, artFiles)

    await write(join('package', inputs, 'L01.spec.json'), JSON.stringify(spec))
    await write(join('package', inputs, 'L01.aids.json'), JSON.stringify(aids))
    await write(join('package', inputs, 'L01.ids.json'), JSON.stringify(ids))
    for (const [id, bytes] of artFiles) {
      await write(
        join('package', inputs, 'art', `${id}.${id === spec.hero.art_id ? 'jpg' : 'png'}`),
        bytes,
      )
    }
    await write(join('package', presentation), original)
  }, 60_000)

  it('prints same and exits 0 for a matching build, and writes it under --out', async () => {
    const out = join(dir, 'builds')
    const result = run('package', '--out', out)
    expect(result, result.stderr).toMatchObject({
      status: 0,
      lines: [`${ids.deck}: same`, '1 same, 0 different, 0 could not build'],
    })
    expect(await readFile(join(out, strand, ids.deck))).toEqual(original)
  }, 60_000)

  it('prints bytes only and exits 1 when one ZIP time byte differs', async () => {
    const changed = Buffer.from(original)
    // Offset 10 is the first local ZIP header's timestamp. No part contents change.
    changed.writeUInt8(changed.readUInt8(10) ^ 1, 10)
    await write(join('package', presentation), changed)
    const result = run('package')
    expect(result, result.stderr).toMatchObject({
      status: 1,
      lines: [`${ids.deck}: different (bytes only)`, '0 same, 1 different, 0 could not build'],
    })
  }, 60_000)

  it('builds and matches a package with no aids file', async () => {
    const packageFolder = 'without-aids'
    const jsonFolder = join('_json_for_lesson_editor', strand)
    await write(join(packageFolder, jsonFolder, 'L01.spec.json'), JSON.stringify(spec))
    await write(join(packageFolder, jsonFolder, 'L01.ids.json'), JSON.stringify(ids))
    for (const [id, bytes] of artFiles) {
      await write(
        join(packageFolder, jsonFolder, 'art', `${id}.${id === spec.hero.art_id ? 'jpg' : 'png'}`),
        bytes,
      )
    }
    await write(join(packageFolder, presentation), original)

    const result = run(packageFolder)
    expect(result, result.stderr).toMatchObject({
      status: 0,
      lines: [`${ids.deck}: same`, '1 same, 0 different, 0 could not build'],
    })
  }, 60_000)

  it('finds the JSON and presentation trees from a Drive folder download', async () => {
    const packageFolder = 'drive-package'
    const jsonFolder = join('Biology_JSON', ids.folder)
    const deckStrand = join('Biology', ids.folder)
    await write(join(packageFolder, jsonFolder, 'L01.spec.json'), JSON.stringify(spec))
    await write(join(packageFolder, jsonFolder, 'L01.aids.json'), JSON.stringify(aids))
    await write(join(packageFolder, jsonFolder, 'L01.ids.json'), JSON.stringify(ids))
    for (const [id, bytes] of artFiles) {
      await write(
        join(packageFolder, jsonFolder, 'art', `${id}.${id === spec.hero.art_id ? 'jpg' : 'png'}`),
        bytes,
      )
    }
    await write(
      join(
        packageFolder,
        deckStrand,
        'Presentations',
        'Lesson_01_Why_does_our_sukuma_wiki_wilt',
        ids.deck,
      ),
      original,
    )

    const result = run(packageFolder)
    expect(result, result.stderr).toMatchObject({
      status: 0,
      lines: [`${ids.deck}: same`, '1 same, 0 different, 0 could not build'],
    })
  }, 60_000)
})

it('reports a missing picture and an unmatched plan in the same batch', async () => {
  const unmatchedUnitId = 'ARES-U-00000000'
  const ninth = pilotV2[9]
  const unmatchedInputs = join('partial-package', '_json_for_lesson_editor', 'Biology', 'Other')
  await write(
    join(unmatchedInputs, 'L09.ids.json'),
    JSON.stringify({ ...ninth.ids, unitId: unmatchedUnitId }),
  )
  await write(join('partial-package', inputs, 'L09.spec.json'), JSON.stringify(ninth.spec))
  await write(join('partial-package', inputs, 'L09.aids.json'), JSON.stringify(ninth.aids))
  await write(join('partial-package', inputs, 'L09.ids.json'), JSON.stringify(ninth.ids))

  const result = run('partial-package')
  expect(result.status, result.stderr).toBe(1)
  expect(result.lines).toEqual([
    expect.stringMatching(new RegExp(`could not build.*${unmatchedUnitId}`)),
    expect.stringMatching(new RegExp(`could not build.*${ninth.spec.hero.art_id}`)),
    '0 same, 0 different, 2 could not build',
  ])
}, 60_000)
