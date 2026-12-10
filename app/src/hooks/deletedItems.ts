import {
  APIError,
  type CollectionAfterOperationHook,
  type CollectionBeforeDeleteHook,
} from 'payload'

import { deleteHoldStarted, holdDeletedItem, type DeletedKind } from '../lib/deletedItems'

export const holdBeforeDelete =
  (kind: DeletedKind, ...dependents: CollectionBeforeDeleteHook[]): CollectionBeforeDeleteHook =>
  (args) =>
    holdDeletedItem(
      args.req,
      kind,
      Number(args.id),
      dependents.length
        ? async (req) => {
            for (const dependent of dependents)
              await dependent({ ...args, req, context: req.context })
          }
        : undefined,
    )

// Payload can report expected refusals before the hold (such as Official or locked versions)
// alongside successful deletes. Once the hold starts, any error may have left partial writes.
export const requireCompleteDelete: CollectionAfterOperationHook = ({
  collection,
  operation,
  result,
  req,
}) => {
  if (operation !== 'delete') return result
  const failed = result.errors.find(
    ({ id, isPublic }) =>
      !isPublic ||
      (typeof id !== 'number' && typeof id !== 'string') ||
      deleteHoldStarted(req, collection.slug, id),
  )
  if (failed)
    throw new APIError(
      failed.isPublic ? failed.message : 'Could not delete the selected items.',
      409,
    )
  return result
}
