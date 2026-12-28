import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * The repository root, for a unit spec that reads a file outside `app/` (`scripts/`, `docs/`,
 * `USER_GUIDE.md`, `docker-compose.yml`). Read such a file only as `join(REPO_ROOT, 'path/in/repo')`,
 * never through `process.cwd()` or an `import.meta.url` path that climbs out of `app/`.
 *
 * In the deps container this is `/repo`, which holds only the files in DEV_DEPS_RO_FILES
 * (scripts/lib/dev-env.sh). `.agentd/coder-check.sh` gives its unit run the same layout, so a read
 * that works here works in CI. Unset (a plain run on a checkout), it is the checkout root.
 */
export const REPO_ROOT =
  process.env.LESSON3_REPO_ROOT ?? join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..')
