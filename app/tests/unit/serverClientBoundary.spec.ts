/**
 * A server module must not call or read a non-component export of a `'use client'` module (issue 654
 * review R6). Next.js turns every export of a client module into a client reference on the server, so
 * calling one there throws, and the page fails to render. The lesson page did this with
 * `presentationMenuKey`, then exported from `PresentationMenu.tsx`; it now lives in a plain module.
 *
 * Checked statically for every server module under `src/app`: what it imports from a client module
 * must be a type, the default export, or a PascalCase name (a component, rendered as JSX, which is
 * how a server module is meant to use a client module).
 */
import { describe, expect, it } from 'vitest'
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const src = resolve(dirname(fileURLToPath(import.meta.url)), '../../src')

const isClient = (code: string) => /^\s*(\/\/[^\n]*\n\s*)*['"]use client['"]/.test(code)

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) return walk(path)
    return /\.tsx?$/.test(name) ? [path] : []
  })
}

function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('@/')
    ? join(src, spec.slice(2))
    : spec.startsWith('.')
      ? resolve(dirname(from), spec)
      : null
  if (!base) return null
  for (const candidate of [
    base,
    `${base}.tsx`,
    `${base}.ts`,
    join(base, 'index.tsx'),
    join(base, 'index.ts'),
  ]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) return candidate
  }
  return null
}

/** The value names (not types) a module imports from each path, `default` for the default export. */
function valueImports(code: string): { spec: string; names: string[] }[] {
  const out: { spec: string; names: string[] }[] = []
  for (const m of code.matchAll(/^import\s+(?!type\s)([\s\S]*?)\s+from\s+['"]([^'"]+)['"]/gm)) {
    const clause = m[1]
    const names: string[] = []
    const braces = clause.match(/\{([\s\S]*)\}/)
    const outside = clause.replace(/\{[\s\S]*\}/, '').trim()
    for (const part of outside.split(',').map((s) => s.trim())) {
      if (!part) continue
      names.push(part.startsWith('*') ? '*' : 'default')
    }
    for (const part of braces?.[1].split(',') ?? []) {
      const name = part.trim()
      if (!name || name.startsWith('type ')) continue
      names.push(name.split(/\s+as\s+/)[0].trim())
    }
    out.push({ spec: m[2], names })
  }
  return out
}

const allowed = (name: string) => name === 'default' || /^[A-Z][a-z0-9]/.test(name)

describe('server modules and client exports', () => {
  it('reads the imports this check relies on', () => {
    expect(
      valueImports(
        "import A, {\n  B,\n  cKey,\n  type D,\n} from './x'\nimport type { E } from './y'\nimport * as F from './z'",
      ),
    ).toEqual([
      { spec: './x', names: ['default', 'B', 'cKey'] },
      { spec: './z', names: ['*'] },
    ])
    expect(allowed('PresentationList')).toBe(true)
    expect(allowed('presentationMenuKey')).toBe(false)
    expect(allowed('FORMAT_LABEL')).toBe(false)
  })

  it('the lesson page takes presentationMenuKey from a plain module', () => {
    const helper = join(src, 'app/(frontend)/lessons/[id]/presentationMenuKey.ts')
    expect(isClient(readFileSync(helper, 'utf8'))).toBe(false)
    const page = readFileSync(join(src, 'app/(frontend)/lessons/[id]/page.tsx'), 'utf8')
    expect(valueImports(page)).toContainEqual({
      spec: './presentationMenuKey',
      names: ['presentationMenuKey'],
    })
  })

  it('no server module under src/app imports a non-component export of a client module', () => {
    const offences: string[] = []
    for (const file of walk(join(src, 'app'))) {
      const code = readFileSync(file, 'utf8')
      if (isClient(code)) continue
      for (const { spec, names } of valueImports(code)) {
        const target = resolveImport(file, spec)
        if (!target || !isClient(readFileSync(target, 'utf8'))) continue
        for (const name of names.filter((n) => !allowed(n))) {
          offences.push(`${file.slice(src.length + 1)}: ${name} from ${spec}`)
        }
      }
    }
    expect(offences).toEqual([])
  })
})
