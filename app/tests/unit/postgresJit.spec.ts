/**
 * Postgres runs with jit=off on every server (issue 1325). With JIT on, a full-grade import took
 * about an hour on Mark's image test; with it off, 7 minutes. `docker-compose.yml` is the Rock's file
 * and `deploy/online/compose.template.yaml` is the release bundle that school servers run, so both
 * must keep the setting. Both files are mounted for this spec by `scripts/in-deps.sh`.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { describe, expect, it } from 'vitest'

const REPO_DIR = process.env.LESSON3_REPO_ROOT ?? join(__dirname, '..', '..', '..')

/** The `postgres:` service block of a compose file, up to the next top-level service. */
function postgresService(path: string): string {
  const source = readFileSync(join(REPO_DIR, path), 'utf8')
  const match = source.match(/^ {2}postgres:\n((?: {4}.*\n|\s*\n)+)/m)
  if (!match?.[1]) throw new Error(`No postgres service found in ${path}.`)
  return match[1]
}

describe('Postgres query compiling', () => {
  for (const path of ['docker-compose.yml', 'deploy/online/compose.template.yaml']) {
    it(`is turned off in ${path}`, () => {
      expect(postgresService(path)).toMatch(/^ {4}command: \['postgres', '-c', 'jit=off'\]$/m)
    })
  }
})
