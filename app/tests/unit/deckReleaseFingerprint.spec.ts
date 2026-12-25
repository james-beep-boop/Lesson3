import { expect, it, vi } from 'vitest'

import { stampDeckAncestry } from '../../src/decks/versionIdentity'
import { MAX_LINEAGE } from '../../src/lib/combine/lineage'
import { deckReleaseFingerprint } from '../../src/lib/identity/deckReleaseFingerprint'
import type { CollectionBeforeChangeHook } from 'payload'

const spec = {
  unit_title: 'Cells',
  slides: [
    { title: 'Why?', phase: 'predict' },
    { title: 'Miti 🌱', phase: 'observe' },
  ],
}

// Independently hashed with sha256sum over the UTF-8 canonical JSON for each vector.
it.each([
  [undefined, '45456a66c7cfd314f43597591a0ffd7fffbe1a2a769a8eaac849d97d0516b673'],
  [
    { aids: [{ title: 'Notes', intro: 'Line one\nLine two' }] },
    '284307fecb0cadb96b51d897a1071a99ca222caece4a0aec344577c06f1f1229',
  ],
  [{ aids: [] }, '8166bdc4acdca12e1b900d5eaf67a0a6f99f628f8377bbb1f932b3ff1f3af84d'],
])('pins the ares-deck-v1 fingerprint with aids %j', (aids, digest) => {
  expect(deckReleaseFingerprint(spec, aids)).toBe(`ares-deck-v1:sha256:${digest}`)
})

it('ignores JSON object key order and preserves slide order', () => {
  const slides = spec.slides.map(({ phase, title }) => ({ phase, title }))
  expect(deckReleaseFingerprint({ slides, unit_title: spec.unit_title })).toBe(
    deckReleaseFingerprint(spec),
  )
  expect(deckReleaseFingerprint({ ...spec, slides: slides.reverse() })).not.toBe(
    deckReleaseFingerprint(spec),
  )
})

it('keeps only the newest deck ancestor keys in their original order', async () => {
  const lineageKeys = Array.from({ length: MAX_LINEAGE }, (_, i) => `ancestor-${i}`)
  const req = {
    payload: { findByID: vi.fn().mockResolvedValue({ uid: 'parent', lineageKeys }) },
  }
  const stamped = await stampDeckAncestry({
    data: { sourceVersion: 2 },
    operation: 'create',
    req,
  } as unknown as Parameters<CollectionBeforeChangeHook>[0])
  expect(stamped.sourceVersionKey).toBe('parent')
  expect(stamped.lineageKeys).toEqual([...lineageKeys.slice(1), 'parent'])
})
