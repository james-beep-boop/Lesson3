import {
  APIError,
  type CollectionAfterOperationHook,
  type CollectionBeforeDeleteHook,
} from 'payload'

import { holdDeletedItem, type DeletedKind } from '../lib/deletedItems'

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

// Payload's bulk delete collects per-document errors and normally commits the remaining writes.
// A failed cascade can already have taken a snapshot and deleted children. Roll back the entire
// batch in that case, including any holds, even when called from another delete or upload.
export const requireCompleteDelete: CollectionAfterOperationHook = ({ operation, result }) => {
  if (operation === 'delete' && result.errors.length) {
    const first = result.errors[0]
    throw new APIError(first.isPublic ? first.message : 'Could not delete the selected items.', 409)
  }
  return result
}
