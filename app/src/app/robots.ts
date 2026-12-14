import type { MetadataRoute } from 'next'

import { isSearchEngineIndexingAllowed } from '@/lib/searchEngineIndexing'

// Read SEARCH_ENGINE_INDEXING on each request, not once during `next build` (issue 873).
export const dynamic = 'force-dynamic'

/** `/robots.txt`: everything disallowed unless indexing is switched on. No sitemap yet. */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: isSearchEngineIndexingAllowed()
      ? { userAgent: '*', allow: '/' }
      : { userAgent: '*', disallow: '/' },
  }
}
