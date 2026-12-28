import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

// REPO_ROOT is read once, at import, so each case imports the helper fresh with its own value.
const savedRepoRoot = process.env.LESSON3_REPO_ROOT

afterEach(() => {
  if (savedRepoRoot === undefined) delete process.env.LESSON3_REPO_ROOT
  else process.env.LESSON3_REPO_ROOT = savedRepoRoot
  vi.resetModules()
})

async function repoRootWith(value: string | undefined): Promise<string> {
  if (value === undefined) delete process.env.LESSON3_REPO_ROOT
  else process.env.LESSON3_REPO_ROOT = value
  vi.resetModules()
  const { REPO_ROOT } = await import('../helpers/repoRoot')
  return REPO_ROOT
}

describe('REPO_ROOT, the one way a unit spec reaches a repo file outside app/', () => {
  it('is LESSON3_REPO_ROOT when that is set (the deps container and .agentd/coder-check.sh)', async () => {
    expect(await repoRootWith('/mounted/repo')).toBe('/mounted/repo')
  })

  it('is the folder above app/ (the checkout root) when LESSON3_REPO_ROOT is unset', async () => {
    // Asserted as a location, not by the files found there: the coder check's unit run has its own
    // folder above app/, holding only the mounted files.
    expect(await repoRootWith(undefined)).toBe(join(__dirname, '..', '..', '..'))
  })
})

describe('no unit spec reads LESSON3_REPO_ROOT itself', () => {
  it('reads repo files only through REPO_ROOT', () => {
    // A direct read of the variable is how a spec would bypass the helper, so this is the one rule the
    // coder check cannot see on its own. This file is excluded: it sets the variable to test the helper.
    const direct = /process\.env(\.|\[['"]?)LESSON3_REPO_ROOT/
    const offenders = readdirSync(__dirname).filter(
      (name) =>
        /\.spec\.tsx?$/.test(name) &&
        name !== 'repoRoot.spec.ts' &&
        direct.test(readFileSync(join(__dirname, name), 'utf8')),
    )
    expect(offenders).toEqual([])
  })
})
