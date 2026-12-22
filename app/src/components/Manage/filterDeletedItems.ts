import type { DeletedItem } from '../../lib/deletedItems'

export function filterDeletedItems(items: DeletedItem[], query: string) {
  const term = query.trim().toLowerCase()
  return term ? items.filter(({ title }) => title.toLowerCase().includes(term)) : items
}
