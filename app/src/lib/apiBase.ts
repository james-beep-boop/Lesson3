/** Payload's REST API on this same site. Frontend code (Manage included) has no admin client config. */
export const API_BASE = '/api'

/**
 * REST API base URL from the admin client config (`useConfig().config`) — one home for the
 * `serverURL + routes.api` join the editor's client components need. Structurally typed so it
 * takes the client OR server config shape without importing Payload types into client bundles.
 */
export const apiBaseFrom = (config: { serverURL?: string; routes?: { api?: string } }): string =>
  `${config.serverURL || ''}${config.routes?.api || '/api'}`
