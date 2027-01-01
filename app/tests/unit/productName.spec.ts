/**
 * The names people see are typed out once, in `src/lib/productName.ts`. Everything else imports
 * them, so a rename is a one-line change. This scans app source with the TypeScript AST, so comments
 * do not count, and fails on any string or JSX text that still contains one of the names.
 */
import { readFileSync, readdirSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

import {
  CLASSROOM_APP_NAME,
  PRODUCT_FILE_PREFIX,
  PRODUCT_NAME,
  SUITE_NAME,
} from '@/lib/productName'

/** The prefix too: a file name or link that types the hyphenated name breaks at the next rename. */
const NAMES = { PRODUCT_NAME, CLASSROOM_APP_NAME, SUITE_NAME, PRODUCT_FILE_PREFIX }
const NAME_ENTRIES = Object.entries(NAMES)
const NAME_FIRST_WORDS = Object.values(NAMES).map((name) => name.split(' ', 1)[0])
/** Everything the app can import words from: TypeScript, JavaScript (`allowJs`) and JSON. */
const SOURCE = /\.(?:[cm]?[jt]s|[jt]sx|json)$/

const here = dirname(fileURLToPath(import.meta.url))
const srcRoot = resolve(here, '../../src')
const constantModule = resolve(srcRoot, 'lib/productName.ts')
/**
 * docs/OPS.md Part 1 copied into the app by `npm run generate:technician-guide` (issue 867). The names
 * there are the manual's own text: a rename changes OPS.md and regenerates this file.
 */
const technicianGuide = resolve(srcRoot, 'app/(frontend)/guide/technician/content.generated.ts')

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return SOURCE.test(entry.name) ? [path] : []
  })
}

/** `CONSTANT line` (1-based) for every string or JSX text literal that contains one of the names. */
function typedNames(fileName: string, text: string): string[] {
  // Large JSON snapshots rarely contain names. Without escapes, the first word of any
  // matching name must appear verbatim, even if the whitespace between words varies.
  if (
    fileName.endsWith('.json') &&
    !text.includes('\\') &&
    !NAME_FIRST_WORDS.some((word) => text.includes(word))
  ) {
    return []
  }
  // TypeScript picks the syntax (JSX, plain script, JSON) from the file name's extension.
  const source = ts.createSourceFile(fileName, text, ts.ScriptTarget.Latest, true)
  const found: string[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
    ) {
      // A name can be wrapped over two lines of JSX text, and still shows as one.
      const words = node.text.replace(/\s+/g, ' ')
      for (const [constant, name] of NAME_ENTRIES) {
        if (!words.includes(name)) continue
        const line = source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1
        found.push(`${constant} ${line}`)
      }
    }
    node.forEachChild(visit)
  }
  visit(source)
  return found
}

const typedIn = (file: string) => {
  const text = readFileSync(file, 'utf8')
  // Most files (including large vendored JSON fixtures) cannot contain a name. Avoid building a
  // TypeScript AST for those files while keeping the AST check for every possible match.
  if (!Object.values(NAMES).some((name) => text.includes(name))) return []
  return typedNames(file, text)
}

describe('the names live in one place', () => {
  const files = sourceFiles(srcRoot)

  it('scans the app source (guards against an empty scan passing)', () => {
    expect(files.length).toBeGreaterThan(100)
    expect(typedIn(constantModule).map((found) => found.split(' ')[0])).toEqual([
      'PRODUCT_NAME',
      'CLASSROOM_APP_NAME',
      'SUITE_NAME',
    ])
  })

  it.each(Object.entries(NAMES))(
    'finds %s in every kind of text, but not in comments',
    (c, name) => {
      const wrapped = name.replace(' ', '\n      ')
      expect(
        typedNames(
          'sample.tsx',
          [
            `// ${name}`,
            `const a = 'Open ${name}'`,
            `const b = \`${name} for \${a} and ${name}\``,
            `const d = <p title="${name}">Open <b>x</b> ${wrapped} now{/* ${name} */}</p>`,
          ].join('\n'),
        ),
      ).toEqual([`${c} 2`, `${c} 3`, `${c} 3`, `${c} 4`, `${c} 4`])
    },
  )

  it.each(['ts', 'mts', 'cts', 'js', 'mjs', 'cjs', 'tsx', 'jsx', 'json'])(
    'finds the names in .%s files',
    (extension) => {
      const file = `label.${extension}`
      expect(file).toMatch(SOURCE)
      const text = (name: string) =>
        extension === 'json' ? `{ "label": "Open ${name}" }` : `export const a = 'Open ${name}'`
      for (const [constant, name] of Object.entries(NAMES)) {
        expect(typedNames(file, text(name))).toEqual([`${constant} 1`])
      }
    },
  )

  it.each(NAME_ENTRIES)(
    'finds %s in JSON when an escape hides its first word',
    (constant, name) => {
      const firstCharacter = name.charCodeAt(0).toString(16).padStart(4, '0')
      const json = `{ "label": "\\u${firstCharacter}${name.slice(1)}" }`
      expect(typedNames('label.json', json)).toEqual([`${constant} 1`])
    },
  )

  it('scans the JavaScript and JSON under app/src, not only the TypeScript', () => {
    for (const extension of ['.ts', '.tsx', '.js', '.json']) {
      expect(
        files.some((file) => file.endsWith(extension)),
        extension,
      ).toBe(true)
    }
  })

  it('does not type a name out anywhere except lib/productName.ts', () => {
    const offenders = files
      .filter((file) => file !== constantModule && file !== technicianGuide)
      .flatMap((file) => typedIn(file).map((found) => `${relative(srcRoot, file)}: ${found}`))
    expect(
      offenders,
      "A name is typed out in app/src. Import the constant listed here from '@/lib/productName' instead.",
    ).toEqual([])
    // It parses every file under app/src, which takes over 4 seconds on the CI runner.
  }, 30_000)

  it('uses the suite name in the headers, on auth pages, in emails and in the Guide', () => {
    const users = files.filter(
      (file) => file !== constantModule && /\bSUITE_NAME\b/.test(readFileSync(file, 'utf8')),
    )
    expect(users.map((file) => relative(srcRoot, file)).sort()).toEqual([
      'app/(frontend)/first-sign-in/page.tsx',
      'app/(frontend)/forgot-password/page.tsx',
      'app/(frontend)/guide/page.tsx',
      'app/(frontend)/login/page.tsx',
      'app/(password-change)/layout.tsx',
      'app/siteUnavailable.ts',
      'components/AuthPageFrame.tsx',
      'components/Brand/Wordmark.tsx',
      'components/Guide/steps/classroomNavigator.ts',
      'payload.config.ts',
    ])
    expect(readFileSync(resolve(srcRoot, 'payload.config.ts'), 'utf8')).toContain(
      'defaultFromName: process.env.EMAIL_FROM_NAME || SUITE_NAME,',
    )
  })
})
