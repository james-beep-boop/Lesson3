export type CatalogueView = 'subjects' | 'all' | 'favorites'

export const catalogueViewCookieName = (userId: number) => `lesson3-catalogue-view-${userId}`

export function parseCatalogueView(value?: string): CatalogueView | undefined {
  if (value === 'subjects' || value === 'all' || value === 'favorites') return value
}
