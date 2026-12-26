import { inject } from 'vitest'

declare module 'vitest' {
  interface ProvidedContext {
    agentdHttpBaseUrl: string
    agentdHttpDatabaseUri: string
  }
}

const baseUrl = inject('agentdHttpBaseUrl')
const databaseUri = inject('agentdHttpDatabaseUri')
if (baseUrl && databaseUri) {
  process.env.E2E_BASE_URL = baseUrl
  process.env.DATABASE_URI = databaseUri
}
