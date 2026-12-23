/**
 * `scripts/test-restore-db-stack.sh` passes values such as a school key to `node -e '<script>'` as arguments.
 * Node reads an argument that starts with `-` as an option, and one key in 64 does (issue 1187), so every such
 * call must put `--` before its arguments. Node drops the `--`, so the script still reads them from argv.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

import { expect, it } from 'vitest'

// In the deps container the repo root is LESSON3_REPO_ROOT, where in-deps.sh mounts this one script.
const REPO_DIR = process.env.LESSON3_REPO_ROOT ?? join(__dirname, '..', '..', '..')
const script = readFileSync(join(REPO_DIR, 'scripts', 'test-restore-db-stack.sh'), 'utf8')

// The text after each single-quoted script, up to the `2>&1` that ends the call.
const tails = [...script.matchAll(/node -e '[^']*'([\s\S]*?)2>&1/g)].map((match) => match[1])
// The shell words that follow the script; a line continuation (`\`) is not a word.
const firstWord = (tail: string) =>
  tail
    .replace(/\\\s*\n/g, ' ')
    .trim()
    .split(/\s+/)[0]

it('finds the node -e calls that pass arguments', () => {
  // Guards against a pattern change that would match nothing and pass vacuously. Update when a call is added.
  expect(tails).toHaveLength(4)
})

it('puts -- before the arguments of every node -e call', () => {
  for (const tail of tails) expect(firstWord(tail), tail).toBe('--')
})
