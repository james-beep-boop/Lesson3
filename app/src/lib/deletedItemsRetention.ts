import { defaultDeletedItemsRetentionDays } from './deletedItemsCopy'
import { positiveIntEnv } from './env'

export const deletedItemsRetentionDays = positiveIntEnv(
  'DELETED_ITEMS_RETENTION_DAYS',
  defaultDeletedItemsRetentionDays,
)
