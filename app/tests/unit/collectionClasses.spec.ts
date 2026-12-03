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
    const parentKeys: readonly string[] =
      'parentKeys' in classification ? classification.parentKeys : []
    for (const parent of ['sourceVersion', 'mergedFrom']) {
      if (field(parent)?.type === 'relationship') {
        expect(
          parentKeys,
          `Add ${parent}Key to parentKeys for "${slug}" in collectionClasses.ts.`,
        ).toContain(`${parent}Key`)
      }
    }
    if (parentKeys.length) {
      for (const key of parentKeys) {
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

  it.each(['sourceVersion', 'mergedFrom'])(
    'requires a reset mapping when a shared collection has a %s relationship',
    { timeout: 30_000 },
    async (name) => {
      const files = (await builtCollections()).find(({ slug }) => slug === 'supporting-files')!
      const fields: Field[] = [
        ...files.fields,
        { name, type: 'relationship', relationTo: files.slug },
      ]
      expect(() => checkCollections([{ slug: files.slug, fields }])).toThrow(
        `Add ${name}Key to parentKeys for "supporting-files" in collectionClasses.ts.`,
      )
    },
  )
})
