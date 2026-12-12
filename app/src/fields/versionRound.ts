/**
 * Rounds and replaced versions (issue 770, operator decision 2026-12-12).
 *
 * When an upload REPLACES a lesson plan or presentation, the new one starts again at 1.0.0. The
 * parent's `round` goes up by one and version numbers are unique per (parent, round, semver), so the
 * new 1.0.0 cannot clash with the old one. The ARES-imported versions of the earlier rounds are
 * stamped `replacedAt` and hidden from everyone except Site administrators
 * (`lib/versionReadAccess.ts`); people's own versions stay where they are, shown as "Based on an older
 * plan". The one writer of both is `replaceSeries` (`lib/replaceSeries.ts`), in SQL.
 *
 * ⚑ LOCAL, SYSTEM-ONLY, NOT CONTENT. No API or form may set either field: field access is
 * `systemOnly`, and the field hooks below decide the value for every caller, trusted or not, the
 * same way the worldwide-id hooks do (`fields/identity.ts`). Both are in `DROP_KEYS`
 * (`lib/versionContent.ts`), so a copy, comparison, export or fingerprint never carries them.
 *
 * ⚑ NOT `required` HERE, NOT NULL DEFAULT 1 IN THE DATABASE (migration `…_version_rounds`), like
 * `uid`: Payload's generated create types would otherwise demand a round from every caller. The
 * database default is load-bearing: Recently deleted restores rows with the adapter's own create,
 * and an item held before this migration has no `round` in its snapshot, so it comes back in round 1.
 */
import type { DateField, FieldHook, NumberField } from 'payload'

import { systemOnly } from '../access/bundle'
import { relId } from '../lib/relId'
import type { VersionSeries } from '../lib/versionSeries'

const fixed = { create: systemOnly, update: systemOnly }

/**
 * ⚑ AN UPDATE NEVER WRITES THESE COLUMNS, not even their previous value (review of #795, R4). Payload
 * writes whatever a field hook returns, and `previousValue` is what this request read BEFORE it
 * waited for the row lock. A bulk update that read round 1 and then waited while a replace committed
 * round 2 would write round 1 back, and the next replace would collide with the existing round-2
 * 1.0.0 (or, for `replacedAt`, a replaced version would come back into sight). So the key is taken out
 * of the update altogether, whoever sent it, and the database keeps what `replaceSeries` wrote.
 */
const neverOnUpdate =
  (onCreate: FieldHook): FieldHook =>
  (args) => {
    if (args.operation === 'create') return onCreate(args)
    delete (args.siblingData as Record<string, unknown>)[args.field.name as string]
    return undefined
  }

/** A plan's or presentation's current round. Starts at 1; only `replaceSeries` moves it, in SQL. */
export const parentRoundField: NumberField = {
  name: 'round',
  type: 'number',
  access: fixed,
  admin: { hidden: true, readOnly: true },
  hooks: { beforeChange: [neverOnUpdate(() => 1)] },
}

/**
 * The round a version belongs to. A trusted writer that knows it passes it (a save passes its
 * source's round, a Combine the newer of its two); otherwise a new version joins its parent's
 * current round (an upload's next version). An update never moves it.
 */
export const versionRoundField = (series: VersionSeries): NumberField => ({
  name: 'round',
  type: 'number',
  access: fixed,
  admin: { hidden: true, readOnly: true },
  hooks: {
    beforeChange: [
      neverOnUpdate(async ({ value, siblingData, req }) => {
        if (typeof value === 'number' && Number.isInteger(value) && value >= 1) return value
        const parentId = relId((siblingData as Record<string, unknown>)[series.parentKey])
        // Required-field validation reports a missing parent.
        if (parentId === null) return 1
        const parent = (await req.payload.findByID({
          collection: series.parent,
          id: parentId,
          depth: 0,
          select: { round: true },
          overrideAccess: true,
          disableErrors: true,
          req,
        })) as { round?: number | null } | null
        return parent?.round ?? 1
      }),
    ],
  },
})

/** When this version was replaced; null for every version that was not. Only SQL sets it. */
export const replacedAtField: DateField = {
  name: 'replacedAt',
  type: 'date',
  index: true,
  access: fixed,
  admin: { hidden: true, readOnly: true },
  hooks: { beforeChange: [neverOnUpdate(() => null)] },
}
