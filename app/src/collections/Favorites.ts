import type {
  Access,
  CollectionAfterChangeHook,
  CollectionBeforeDeleteHook,
  CollectionBeforeValidateHook,
  CollectionConfig,
} from 'payload'

import { APIError } from 'payload'

import { isSiteAdmin, isStaffUser, staffUser } from '../access'
import { refreshCaller } from '../endpoints/respond'
import { findReadableVersion } from '../lib/readBundle'
import { relId } from '../lib/relId'
import { countUsageOnCommit } from '../lib/usageCounts'
import { lockRows, lockUserForReference } from '../lib/txDb'
import { deckSeries } from '../lib/versionSeries'

/** Favorites use Payload's native REST create and delete routes. Plans are starred per
 * version. A presentation has one star per owner, moved by creating a favorite on another
 * version. Both follow Official for readers without editing access (SPEC §10).
 */
export const FAVORITE_TARGET_CHECK = {
  name: 'favorites_one_target',
  expression: `(("version_id" IS NOT NULL AND "deck_version_id" IS NULL AND "deck_id" IS NULL)
    OR ("version_id" IS NULL AND "deck_version_id" IS NOT NULL AND "deck_id" IS NOT NULL))`,
}

/** Own rows only; Site Admin sees all (global role, per SPEC §8). */
const ownFavorites: Access = ({ req: { user } }) => {
  const u = staffUser(user)
  if (!u) return false
  if (isSiteAdmin(u)) return true
  return { user: { equals: u.id } }
}

/** Stamp `user` from the session on authenticated creates — beforeValidate, so a REST POST that
 *  (correctly) omits `user` passes the required-field check, and a supplied foreign id is
 *  overridden before anything trusts it. System paths (overrideAccess, no `req.user` — e.g. test
 *  fixtures) may supply `user` explicitly; the field is required. */
const stampFavoriteUser: CollectionBeforeValidateHook = ({ data, operation, req }) => {
  if (operation === 'create' && req.user) {
    return { ...data, user: req.user.id }
  }
  return data
}

/**
 * Refuse a favorite on a version the caller cannot read — including one that does not exist — with
 * a 404 before the insert, rather than letting the foreign key turn it into a generic 500 (audit
 * F-C24-001). The FK stays: a version deleted between this lookup and the insert is still refused by
 * the database, just less politely. System paths (no `req.user`) are trusted, as for the stamp above.
 */
const requireReadableFavoriteVersion: CollectionBeforeValidateHook = async ({
  data,
  operation,
  req,
}) => {
  if (operation !== 'create') return data
  const version = data?.version
  const deckVersion = data?.deckVersion
  if ((version == null) === (deckVersion == null)) {
    throw new APIError('Choose one lesson plan or presentation version.', 400)
  }

  const user = staffUser(req.user)
  if (req.user && !user) throw new APIError('Sign in to save a favourite.', 401)

  if (deckVersion == null) {
    const id = relId(version)
    if (id == null) throw new APIError('That lesson version is not valid.', 400)
    if (
      user &&
      !(await findReadableVersion(req.payload, { id, user, req, select: { semver: true } }))
    ) {
      throw new APIError('That lesson version is not available.', 404)
    }
    return { ...data, version: id, deck: null }
  }

  const id = relId(deckVersion)
  if (id == null) throw new APIError('That presentation version is not valid.', 400)
  const { payload } = req
  const target = await payload.findByID({
    collection: deckSeries.versions,
    id,
    depth: 0,
    select: { deck: true },
    overrideAccess: !user,
    user,
    disableErrors: true,
    req,
  })
  const deck = relId(target?.deck)
  if (deck == null) throw new APIError('That presentation version is not available.', 404)

  // Native create has no upsert across versions. Replace the old star in its transaction, under
  // the same parent lock as promotion and deletion. Take the account reference lock first so
  // deletion of the user cannot pass its cascade while this insert is still in flight.
  const owner = relId(data?.user)
  if (owner == null) throw new APIError('Choose an account for this favourite.', 400)
  if (!(await lockUserForReference(req, owner))) throw new APIError('Account unavailable.', 403)
  await lockRows(req, deckSeries.table, [deck])
  const caller = user ? await refreshCaller(req) : null
  const readable = await payload.findByID({
    collection: deckSeries.versions,
    id,
    depth: 0,
    select: { deck: true },
    overrideAccess: !caller,
    user: caller,
    disableErrors: true,
    req,
  })
  if (!readable) throw new APIError('That presentation version is not available.', 404)

  const { errors } = await payload.delete({
    collection: 'favorites',
    where: { user: { equals: owner }, deck: { equals: deck } },
    depth: 0,
    overrideAccess: true,
    req,
  })
  if (errors.length) throw new APIError('Could not move your presentation favourite.', 500)
  return { ...data, deckVersion: id, deck }
}

/**
 * Usage counts (issue 877): a plan starred by a signed-in staff user, counted against its plan once
 * the create commits (`countUsageOnCommit`). The Official-pointer retarget only updates rows, so it
 * never counts.
 */
const countFavoriteAdded: CollectionAfterChangeHook = ({ doc, operation, req }) => {
  if (operation !== 'create' || doc.version == null) return doc
  countUsageOnCommit(req, req.user, 'favourite-added', async () => {
    const versionId = relId(doc.version)
    const version =
      versionId == null
        ? null
        : await req.payload.findByID({
            collection: 'lesson-bundle-versions',
            id: versionId,
            depth: 0,
            select: { lessonPlan: true },
            overrideAccess: true,
            disableErrors: true,
          })
    const planId = relId(version?.lessonPlan)
    return planId == null ? [] : [{ planId }]
  })
  return doc
}

/**
 * Cascade before the parent goes. The required owner and target check prevent the foreign keys
 * from leaving an orphaned row. Runs in the parent delete's transaction.
 */
const cascadeDeleteFavoritesBy =
  (field: 'version' | 'deckVersion' | 'user'): CollectionBeforeDeleteHook =>
  async ({ id, req }) => {
    await req.payload.delete({
      collection: 'favorites',
      where: { [field]: { equals: id } },
      depth: 0,
      overrideAccess: true,
      req,
    })
  }

/** beforeDelete on `lesson-bundle-versions` — runs per row even for bulk (where-based) deletes,
 *  so the plan-delete version cascade is covered too. */
export const cascadeDeleteVersionFavorites = cascadeDeleteFavoritesBy('version')
export const cascadeDeleteDeckVersionFavorites = cascadeDeleteFavoritesBy('deckVersion')
/** beforeDelete on `users`. */
export const cascadeDeleteUserFavorites = cascadeDeleteFavoritesBy('user')

export const Favorites: CollectionConfig = {
  slug: 'favorites',
  // No native editing locks: no Take over UI here, so a lock could only block App actions
  // (DECISIONS 2026-10-24 "Native document locks"; access/lockedDocuments.ts).
  lockDocuments: false,
  admin: {
    hidden: true,
  },
  indexes: [
    { fields: ['user', 'version'], unique: true },
    { fields: ['user', 'deck'], unique: true },
  ],
  access: {
    read: ownFavorites,
    create: ({ req: { user } }) => isStaffUser(user),
    update: () => false,
    delete: ownFavorites,
  },
  hooks: {
    beforeOperation: [
      ({ args, operation, overrideAccess, req }) => {
        if (
          operation === 'create' &&
          !overrideAccess &&
          args.data?.deckVersion != null &&
          !isStaffUser(req.user)
        ) {
          throw new APIError('Sign in to save a presentation favourite.', 401)
        }
        return args
      },
    ],
    beforeValidate: [stampFavoriteUser, requireReadableFavoriteVersion],
    afterChange: [countFavoriteAdded],
  },
  fields: [
    {
      name: 'user',
      type: 'relationship',
      relationTo: 'users',
      required: true,
      index: true,
    },
    {
      name: 'version',
      type: 'relationship',
      relationTo: 'lesson-bundle-versions',
      index: true,
    },
    {
      name: 'deckVersion',
      type: 'relationship',
      relationTo: deckSeries.versions,
      index: true,
    },
    {
      name: 'deck',
      type: 'relationship',
      relationTo: deckSeries.parent,
      index: true,
    },
  ],
}
