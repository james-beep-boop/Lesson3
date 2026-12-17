/**
 * The product name is typed out once, in `src/lib/productName.ts`. Everything else imports
 * `PRODUCT_NAME`, so a rename is a one-line change. This scans app source with the TypeScript AST,
 * so comments do not count, and fails on any string or JSX text that still contains the name.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, extname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import { PRODUCT_NAME } from '@/lib/productName'

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = resolve(here, '../../src')
const constantModule = resolve(srcRoot, 'lib/productName.ts')
/**
 * docs/OPS.md Part 1 copied into the app by `npm run generate:technician-guide` (issue 867). The name
 * there is the manual's own text: a rename changes OPS.md and regenerates this file.
 */
const technicianGuide = resolve(srcRoot, 'app/(frontend)/guide/technician/content.generated.ts')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return ['.ts', '.tsx'].includes(extname(entry.name)) ? [path] : []
  })
}

/** Line numbers (1-based) of every string or JSX text literal that contains the product name. */
function linesTypingOutName(file: string): number[] {
  const text = readFileSync(file, 'utf8')
  // Parse only possible matches. Escapes can spell the name without the literal appearing in source.
  if (!text.includes(PRODUCT_NAME) && !text.includes('\\')) return []
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    false,
    file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  )
  const lines: number[] = []
  const visit = (node: ts.Node) => {
    if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node) ||
        ts.isJsxText(node)) &&
      node.text.includes(PRODUCT_NAME)
    ) {
      lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    }
    node.forEachChild(visit)
  }
  visit(source)
  return lines
}

describe('product name lives in one place', () => {
  const files = sourceFiles(srcRoot)

  it('scans the app source (guards against an empty scan passing)', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(linesTypingOutName(constantModule)).toEqual([expect.any(Number)])
  })

  it('does not type the name out anywhere except lib/productName.ts', () => {
    const offenders = files
      .filter((file) => file !== constantModule && file !== technicianGuide)
      .flatMap((file) =>
        linesTypingOutName(file).map((line) => `${relative(srcRoot, file)}:${line}`),
      )
    expect(
      offenders,
      `The product name is typed out in app/src. Import PRODUCT_NAME from '@/lib/productName' instead of typing "${PRODUCT_NAME}".`,
    ).toEqual([])
  })
})
