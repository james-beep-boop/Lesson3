/**
 * Every int `beforeAll` that boots Payload names its own timeout (2026-12-10, PR #707).
 *
 * `vitest.config.mts` keeps vitest's default 10 s hook timeout. Booting Payload in CI (dev `push`
 * mode pulls and compares the whole schema) already takes about 9 s: `api.int.spec.ts`, which only
 * boots and runs one find, took 9139 ms. `setupRoleFixture` adds a namespace purge and a dozen
 * writes on top, so any hook relying on the default sits on the edge. With the Payload 3.95.0 round,
 * `assignmentProvenance` and `bestEffortEnqueue` tipped over and failed CI with "Hook timed out in
 * 10000ms" while their 40-odd siblings, which already pass `60_000`, passed.
 *
 * This check finds a `beforeAll` whose callback calls `setupRoleFixture` or `getPayload` and has no
 * timeout argument.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync } from 'fs'
import { join } from 'path'
import ts from 'typescript'

const INT_DIR = join(__dirname, '..', 'int')
const BOOTS = /\b(setupRoleFixture|getPayload)\s*\(/

/** `file:line` of each `beforeAll(cb)` in `source` whose `cb` boots Payload without a timeout. */
function bootHooksWithoutTimeout(file: string, source: string): string[] {
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === 'beforeAll' &&
      node.arguments.length === 1 &&
      BOOTS.test(node.arguments[0].getText(sf))
    ) {
      found.push(`${file}:${sf.getLineAndCharacterOfPosition(node.getStart(sf)).line + 1}`)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  return found
}

describe('int boot hooks', () => {
  it('detects a booting beforeAll without a timeout, and accepts one with', () => {
    expect(
      bootHooksWithoutTimeout('a.ts', 'beforeAll(async () => { fx = await setupRoleFixture() })'),
    ).toEqual(['a.ts:1'])
    expect(
      bootHooksWithoutTimeout(
        'b.ts',
        'describe("x", () => {\n  beforeAll(async () => {\n    payload = await getPayload({ config })\n  })\n})',
      ),
    ).toEqual(['b.ts:2'])
    expect(
      bootHooksWithoutTimeout(
        'c.ts',
        'beforeAll(async () => { fx = await setupRoleFixture() }, 60_000)',
      ),
    ).toEqual([])
    expect(bootHooksWithoutTimeout('d.ts', 'beforeAll(async () => { seq = 0 })')).toEqual([])
  })

  it('every int spec gives its Payload-booting beforeAll an explicit timeout', () => {
    const files = readdirSync(INT_DIR).filter((f) => f.endsWith('.int.spec.ts'))
    expect(files.length).toBeGreaterThan(0)
    const missing = files.flatMap((f) =>
      bootHooksWithoutTimeout(f, readFileSync(join(INT_DIR, f), 'utf8')),
    )
    expect(missing).toEqual([])
  })
})
