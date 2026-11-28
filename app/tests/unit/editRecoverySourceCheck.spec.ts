/**
 * `edit_recovery`'s CHECK constraints are written in three places: `EDIT_RECOVERY_CHECKS` (which
 * `payload.config.ts` hands to dev/test `push`), the production migration, and the migration's schema
 * snapshot. Production runs only the migration and every test database is built by `push`, so if the
 * two drifted, the int suite would keep passing against a constraint production does not have.
 *
 * The migration is read as text on purpose: it must not import live code, so nothing else ties it to
 * the constant.
 */
import { readFileSync } from 'fs'
import { describe, expect, it } from 'vitest'

import { EDIT_RECOVERY_CHECKS } from '../../src/collections/EditRecovery'

const MIGRATION = '20261128_060000_edit_recovery_source_check'
const read = (file: string) =>
  readFileSync(new URL(`../../src/migrations/${file}`, import.meta.url), 'utf8')
const squash = (text: string) => text.replace(/\s+/g, ' ')

describe('edit_recovery CHECK constraints', () => {
  const migration = squash(read(`${MIGRATION}.ts`))
  const snapshot = JSON.parse(read(`${MIGRATION}.json`)) as {
    tables: Record<string, { checkConstraints: Record<string, { name: string; value: string }> }>
  }

  for (const { name, expression } of Object.values(EDIT_RECOVERY_CHECKS)) {
    it(`${name}: the migration adds it with the same expression push uses`, () => {
      expect(migration).toContain(`ADD CONSTRAINT "${name}" CHECK (${expression});`)
      expect(migration).toContain(`DROP CONSTRAINT IF EXISTS "${name}";`)
    })
  }

  it('the snapshot records exactly these constraints, so migrate:create proposes nothing', () => {
    expect(snapshot.tables['public.edit_recovery'].checkConstraints).toEqual(
      Object.fromEntries(
        Object.values(EDIT_RECOVERY_CHECKS).map(({ name, expression }) => [
          name,
          { name, value: expression },
        ]),
      ),
    )
  })
})
