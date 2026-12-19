/**
 * Manage panels that read their rows when first opened (issue 958). On big-school data Manage took
 * 3.2 s for a Site Administrator, almost all of it reading rows for panels that were closed.
 *
 * | Route                                                          | Rows for                                  |
 * |----------------------------------------------------------------|-------------------------------------------|
 * | GET /api/manage/version-cleanup?series=plans|presentations      | Delete individual versions                |
 * | GET /api/manage/removed-documents?collection=decks|supporting-files | Documents without a lesson           |
 *
 * | Case                                  | Status |
 * |---------------------------------------|--------|
 * | not signed in                         | 401    |
 * | not a Site or Subject Administrator   | 403    |
 * | unknown series or collection          | 404    |
 *
 * Payload has no read for these: each is a projection over several collections (the same code the
 * Manage page uses when it arrives with the panel open). Read-only, with the caller's own scope:
 * `listCleanupCandidates` reads with the caller's access and `deletableVersionsWhere`;
 * `readRemovedDocuments` limits a Subject Administrator to their subject-grades.
 */
import { APIError, type Endpoint, type PayloadRequest } from 'payload'

import { staffUser } from '../access'
import type { RemovedDocument } from '../components/Manage/RemovedDocuments'
import type { User } from '../payload-types'
import { hasCleanupQueue, listCleanupCandidates } from '../lib/cleanupCandidates'
import { readRemovedDocuments } from '../lib/readRemovedDocuments'
import { deckSeries, planSeries } from '../lib/versionSeries'
import { json } from './respond'

const privateResponse = { 'Cache-Control': 'private, no-store' }

const seriesByName = { plans: planSeries, presentations: deckSeries } as const
const removedCollections: readonly RemovedDocument['collection'][] = ['decks', 'supporting-files']

/** 401 for no one signed in, then 403 for anyone without a cleanup queue. */
function administrator(req: PayloadRequest): User {
  const user = staffUser(req.user)
  if (!user) throw new APIError('Unauthorized', 401)
  if (!hasCleanupQueue(user)) throw new APIError('Forbidden', 403)
  return user
}

const queryValue = (req: PayloadRequest, name: string) => {
  const value = req.query?.[name]
  return typeof value === 'string' ? value : null
}

export const managePanelEndpoints: Endpoint[] = [
  {
    path: '/manage/version-cleanup',
    method: 'get',
    handler: async (req) => {
      const user = administrator(req)
      const name = queryValue(req, 'series')
      const series = name === 'plans' || name === 'presentations' ? seriesByName[name] : null
      if (!series) throw new APIError('Not found', 404)
      return json({ rows: await listCleanupCandidates(req, user, series) }, 200, privateResponse)
    },
  },
  {
    path: '/manage/removed-documents',
    method: 'get',
    handler: async (req) => {
      const user = administrator(req)
      const collection = removedCollections.find((name) => name === queryValue(req, 'collection'))
      if (!collection) throw new APIError('Not found', 404)
      return json(
        { rows: await readRemovedDocuments(req.payload, user, collection) },
        200,
        privateResponse,
      )
    },
  },
]
