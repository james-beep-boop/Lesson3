import { describe, expect, it } from 'vitest'
import type { Field } from 'payload'

import { MAX_LINEAGE } from '../../src/lib/combine/lineage'
import { collectionClasses } from '../../src/lib/identity/collectionClasses'

function checkCollections(collections: readonly { slug: string; fields: Field[] }[]) {
  for (const { slug, fields } of collections) {
    if (!Object.hasOwn(collectionClasses, slug)) {
      throw new Error(`Classify "${slug}" as shared, local or reference in collectionClasses.ts.`)
    }
    const classification = collectionClasses[slug as keyof typeof collectionClasses]
    if (classification.kind !== 'shared') continue

    const field = (name: string) => fields.find((f) => 'name' in f && f.name === name)
    expect(field('uid'), `${slug} must declare a uid.`).toMatchObject({
      type: 'text',
      unique: true,
    })
    if (classification.origin) {
      expect(field('originInstallation'), `${slug} must record its origin.`).toMatchObject({
        type: 'text',
      })
    }
    if ('parentKeys' in classification) {
      for (const key of classification.parentKeys) {
        expect(field(key), `${slug} must record ${key}.`).toMatchObject({ type: 'text' })
      }
      expect(field('lineageKeys'), `${slug} must record ordered ancestry keys.`).toMatchObject({
        type: 'text',
        hasMany: true,
        maxRows: MAX_LINEAGE,
      })
    }
  }
}

const builtCollections = async () =>
  (await (await import('../../src/payload.config')).default).collections

describe('worldwide identity in the built Payload config', () => {
  it('classifies every collection and wires its identity fields', { timeout: 30_000 }, async () => {
    const collections = await builtCollections()
    checkCollections(collections)
    expect(Object.keys(collectionClasses).sort()).toEqual(
      collections.map(({ slug }) => slug).sort(),
    )
  })

  it('asks for a decision when a collection is added', { timeout: 30_000 }, async () => {
    const collections = await builtCollections()
    expect(() =>
      checkCollections([...collections, { ...collections[0], slug: 'quizzes' }]),
    ).toThrow('Classify "quizzes" as shared, local or reference in collectionClasses.ts.')
  })
})
