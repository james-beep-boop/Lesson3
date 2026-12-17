import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

/**
 * The dead-code check (#946): knip, configured in app/knip.json, finds no unused file, export,
 * exported type or package, and no package the code imports without listing it. CI's `gate` runs
 * `npm run knip` too; this keeps the same check in `test:unit`, so a coder sees it before CI.
 *
 * If this fails, the output names each finding. Use it, remove it, or (when it really is needed)
 * say why in app/knip.json next to a narrow entry. Don't add blanket ignores.
 */
describe('dead-code check', () => {
  it('knip reports nothing', { timeout: 120_000 }, () => {
    const knip = resolve(process.cwd(), 'node_modules/knip/bin/knip.js')
    const run = spawnSync(process.execPath, [knip, '--no-progress'], {
      cwd: process.cwd(),
      encoding: 'utf8',
    })
    expect(run.error).toBeUndefined()
    expect(`${run.stdout}${run.stderr}`.trim()).toBe('')
    expect(run.status).toBe(0)
  })
})
