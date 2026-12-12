/**
 * Issue 772: an upload takes over a presentation's Official only when that Official was imported,
 * and counts the versions people saved. `isImportedDeckVersion` is the TypeScript twin of
 * `deckSeries.importedSql`, which `replaceSeries` uses to choose what it archives.
 */
import { expect, it } from 'vitest'

import { deckSeries, isImportedDeckVersion } from '../../src/lib/versionSeries'

it.each([
  [
    'an import with a release fingerprint',
    { releaseFingerprint: 'ares-deck-v1:x', semver: '3.0.0' },
  ],
  [
    'an import added as a new version',
    { releaseFingerprint: 'ares-deck-v1:y', sourceVersion: 4, semver: '2.0.0' },
  ],
  ['an import from before fingerprints', { author: null, sourceVersion: null, semver: '1.0.0' }],
])('counts %s as imported', (_, version) => {
  expect(isImportedDeckVersion(version)).toBe(true)
})

it.each([
  ['a person’s save', { author: 7, sourceVersion: 3, semver: '1.0.1' }],
  ['a person’s 1.0.0 with an author', { author: 7, sourceVersion: null, semver: '1.0.0' }],
  ['a save whose author’s account is gone', { author: null, sourceVersion: 3, semver: '1.0.2' }],
  [
    'a save that lost its author and source',
    { author: null, sourceVersion: null, semver: '1.0.3' },
  ],
])('counts %s as a person’s version', (_, version) => {
  expect(isImportedDeckVersion(version)).toBe(false)
})

it('names the same three columns as the SQL the replace uses', () => {
  for (const column of [
    'release_fingerprint',
    'author_id',
    'source_version_id',
    "semver = '1.0.0'",
  ])
    expect(deckSeries.importedSql).toContain(column)
})
