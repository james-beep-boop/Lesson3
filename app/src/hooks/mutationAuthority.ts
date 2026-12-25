import type { CollectionBeforeOperationHook } from 'payload'

import { staffUser } from '../access/staffUser'
import { refreshCaller } from '../endpoints/respond'
import { findReadableVersion } from '../lib/readBundle'
import { relId } from '../lib/relId'
import { lockRows, takeAdvisoryLock } from '../lib/txDb'
import { deckSeries } from '../lib/versionSeries'

/**
 * Native user/plan PATCH and user/plan/version DELETE must wait BEFORE Payload reads the target and
 * evaluates collection/field access. Otherwise they can pass those checks and then wait on an
 * invariant's lock while the caller's authority is revoked. The shared administrator lock also
 * prevents normal account/assignment revocations during later waits in these native operations.
 * Trusted Local API operations keep their own authorization contract.
 *
 * Installed Payload starts the transaction before beforeOperation, then runs access and reads the
 * document afterwards. The shared administrator lock also serializes bulk writes (no args.id).
 *
 * A login from another auth collection (issue 834) skips this exactly as a signed-out request does:
 * it takes no locks and the collection access that runs next refuses it with the signed-out answer.
 * Only `overrideAccess` means "trusted"; a non-staff caller never has it here, so skipping is not a
 * bypass.
 */
export const refreshMutationAuthority: CollectionBeforeOperationHook = async ({
  args,
  collection,
  operation,
  overrideAccess,
  req,
}) => {
  const caller = staffUser(req.user)
  if (overrideAccess || !caller || (operation !== 'update' && operation !== 'delete')) return args
  // Authenticated in-place version updates are unconditionally refused by immutability already.
  if (
    (collection.slug === 'lesson-bundle-versions' || collection.slug === deckSeries.versions) &&
    operation !== 'delete'
  ) {
    return args
  }
  await takeAdvisoryLock(req, 'adminCount')
  const id = 'id' in args ? relId(args.id) : null
  if (id !== null) {
    if (collection.slug === 'users') await lockRows(req, 'users', [id])
    else if (collection.slug === 'lesson-plans') await lockRows(req, 'lesson_plans', [id])
    else if (collection.slug === 'lesson-bundle-versions') {
      const version = await findReadableVersion(req.payload, {
        id,
        user: caller,
        req,
        select: { lessonPlan: true },
      })
      const planId = relId(version?.lessonPlan)
      if (planId !== null) await lockRows(req, 'lesson_plans', [planId])
    } else if (collection.slug === deckSeries.parent) {
      await lockRows(req, deckSeries.table, [id])
    } else if (collection.slug === deckSeries.versions) {
      const version = await req.payload.findByID({
        collection: deckSeries.versions,
        id,
        depth: 0,
        select: { deck: true },
        overrideAccess: true,
        disableErrors: true,
        req,
      })
      const deckId = relId(version?.deck)
      if (deckId !== null) await lockRows(req, deckSeries.table, [deckId])
    }
  }
  await refreshCaller(req)
  return args
}
