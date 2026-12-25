import { readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The value of `--app-<name>` in `app-tokens.scss`, for the pages that cannot load a stylesheet: the
 * startup page and the content preview put it in their inline styles, so a new colour is typed once.
 *
 * The file is read when a page is made. `next.config.ts` ships it in the production image, and
 * `process.cwd()` is the app root there too (see `generator/attributionEnvironment.ts`).
 */
export function appToken(name: string): string {
  const sheet = readFileSync(join(process.cwd(), 'src/app/app-tokens.scss'), 'utf8')
  const value = new RegExp(`^\\s*--app-${name}:\\s*([^;]+);`, 'm').exec(sheet)?.[1]
  if (!value) throw new Error(`--app-${name} is not in app-tokens.scss`)
  return value
}
