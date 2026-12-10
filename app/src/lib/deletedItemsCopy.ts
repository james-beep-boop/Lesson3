export const defaultDeletedItemsRetentionDays = 30

export function deletedItemsPeriod(days: number) {
  return `${days} ${days === 1 ? 'day' : 'days'}`
}

export function restoreAfterDelete(days: number) {
  return `You can restore it from Manage → Recently deleted for ${deletedItemsPeriod(days)}.`
}
