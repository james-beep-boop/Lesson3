/**
 * No plain download links to server files (issue 1109; also PRs 919 and 1033).
 *
 * Safari sends a link download without `Origin` or `Sec-Fetch-Site`, so with SERVER_URL set Payload
 * ignores the sign-in cookie and Safari saves the 401 as "download.json". Chromium sends the header,
 * so no browser test shows it. A server file is fetched with `downloadDirect` instead.
 *
 * An address is followed through the names it is built from (constants, helper functions, imports)
 * with TypeScript's own scopes. A component's props are not followed; instead `href` is checked
 * wherever it is written, on any component.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const src = resolve(import.meta.dirname, '../../src')

/** Each plain download link in `files` (path under `src` to text), as `path:line`. */
function plainDownloadLinks(files: Record<string, string>): string[] {
  const moduleFile = (name: string, from: string) => {
    const base = name.startsWith('@/')
      ? `/${name.slice(2)}`
      : name.startsWith('.')
        ? resolve('/', from, '..', name)
        : undefined
    return ['.ts', '.tsx', '/index.ts', '/index.tsx']
      .map((ending) => `${base}${ending}`)
      .find((path) => path.slice(1) in files)
  }
  const options = { noLib: true, jsx: ts.JsxEmit.Preserve, target: ts.ScriptTarget.Latest }
  const program = ts.createProgram(
    Object.keys(files).map((file) => `/${file}`),
    options,
    {
      ...ts.createCompilerHost(options),
      getCurrentDirectory: () => '/',
      fileExists: (path) => path.slice(1) in files,
      readFile: (path) => files[path.slice(1)],
      getSourceFile: (path, target) =>
        path.slice(1) in files
          ? ts.createSourceFile(path, files[path.slice(1)]!, target, true)
          : undefined,
      // Only the app's own files: packages are not read.
      resolveModuleNameLiterals: (names, from) =>
        names.map(({ text }) => {
          const path = moduleFile(text, from)
          return {
            resolvedModule: path && {
              resolvedFileName: path,
              extension: path.endsWith('x') ? ts.Extension.Tsx : ts.Extension.Ts,
            },
          } as ts.ResolvedModuleWithFailedLookupLocations
        }),
    },
  )
  const checker = program.getTypeChecker()

  /** Whether the value of `node` contains an address under the API. */
  const isServerAddress = (node: ts.Node | undefined, seen = new Set<ts.Node>()): boolean => {
    if (!node || seen.has(node)) return false
    seen.add(node)
    const follow = (next: ts.Node | undefined) => isServerAddress(next, seen)
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node))
      return /(^|\/)api(\/|$)/.test(node.text)
    // A component's `api` prop is the API's address (`apiBaseFrom`).
    if (ts.isIdentifier(node)) {
      if (/^api(Base|Url)?$/i.test(node.text)) return true
      let symbol = ts.isShorthandPropertyAssignment(node.parent)
        ? checker.getShorthandAssignmentValueSymbol(node.parent)
        : checker.getSymbolAtLocation(node)
      if (symbol && symbol.flags & ts.SymbolFlags.Alias) symbol = checker.getAliasedSymbol(symbol)
      return (symbol?.declarations ?? []).some((declaration) => {
        if (ts.isFunctionDeclaration(declaration)) return follow(declaration)
        // `const { href } = file`: the whole value it is taken from.
        let from: ts.Node = declaration
        while (ts.isBindingElement(from)) from = from.parent.parent
        if (ts.isVariableDeclaration(from)) {
          const list = from.parent
          const assigned = assignments.get(symbol!) ?? []
          return (
            follow(from.initializer) ||
            (ts.isForOfStatement(list.parent) && follow(list.parent.expression)) ||
            assigned.some(follow)
          )
        }
        // `files.map((file) => …)`: what `map` is called on.
        if (ts.isParameter(from) && ts.isCallExpression(from.parent.parent))
          return follow(from.parent.parent.expression)
        return false
      })
    }
    if (ts.isPropertyAccessExpression(node)) return follow(node.expression)
    if (ts.isPropertyAssignment(node)) return follow(node.initializer)
    if (ts.isFunctionLike(node)) {
      const { body } = node as ts.FunctionLikeDeclaration
      if (!body || !ts.isBlock(body)) return follow(body)
      const returns = (inner: ts.Node): boolean =>
        ts.isReturnStatement(inner)
          ? follow(inner.expression)
          : !ts.isFunctionLike(inner) && !!ts.forEachChild(inner, returns)
      return returns(body)
    }
    return !!ts.forEachChild(node, follow)
  }

  // `let href; href = '/api/…'`
  const assignments = new Map<ts.Symbol, ts.Node[]>()
  const links: string[] = []
  const collect = (node: ts.Node) => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isIdentifier(node.left)
    ) {
      const symbol = checker.getSymbolAtLocation(node.left)
      if (symbol) assignments.set(symbol, [...(assignments.get(symbol) ?? []), node.right])
    }
    ts.forEachChild(node, collect)
  }
  const visit = (node: ts.Node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const isLink = ['a', 'Link'].includes(node.tagName.getText())
      const plain = node.attributes.properties.some((attribute) => {
        // Written out one by one, a link's attributes can be checked here; spread, they cannot.
        if (ts.isJsxSpreadAttribute(attribute)) return isLink
        const name = attribute.name.getText()
        return (
          (isLink && name === 'download') ||
          (name === 'href' && isServerAddress(attribute.initializer))
        )
      })
      if (plain) {
        const file = node.getSourceFile()
        const { line } = file.getLineAndCharacterOfPosition(node.getStart())
        links.push(`${file.fileName.slice(1)}:${line + 1}`)
      }
    }
    ts.forEachChild(node, visit)
  }
  const sources = program.getSourceFiles()
  sources.forEach(collect)
  sources.filter(({ fileName }) => fileName.endsWith('.tsx')).forEach(visit)
  return links
}

describe('plain download links', () => {
  it.each([
    ['a download attribute', '<a href={url} download>File</a>'],
    ['a download name', '<a href={url} download={name}>File</a>'],
    ['a written address', '<a href="/api/supporting-files/file/1.pdf">File</a>'],
    ['a full address', '<a href="https://school.example/api/decks/1/download">File</a>'],
    ['a built address', '<a href={`/api/supporting-files/file/${name}`}>File</a>'],
    ['the api prop', '<a href={`${api}/supporting-files/file/${name}`}>File</a>'],
    ['a Next link', '<Link href="/api/usage-counts.csv">File</Link>'],
    ['our own link component', '<NewTabLink href="/api/usage-counts.csv">File</NewTabLink>'],
    ['a constant', '<a href={href}>File</a>', "const href = '/api/supporting-files/file/1.pdf'"],
    [
      'a constant made from another',
      '<a href={href}>File</a>',
      "const base = '/api/decks'; const href = `${base}/1/download`",
    ],
    ['a choice', '<a href={ready ? href : undefined}>File</a>', "const href = '/api/decks/1'"],
    ['a later assignment', '<a href={href}>File</a>', "let href = ''; href = '/api/decks/1'"],
    ['an object', '<a href={file.href}>File</a>', "const file = { href: '/api/decks/1' }"],
    [
      'a taken-apart object',
      '<a href={href}>File</a>',
      "const { href } = { href: '/api/decks/1' }",
    ],
    [
      'a list',
      '<>{files.map((file) => <a href={file.href}>File</a>)}</>',
      "const files = [{ href: '/api/decks/1' }]",
    ],
    [
      'a helper function',
      '<a href={fileHref(1)}>File</a>',
      'function fileHref(id) { return `/api/decks/${id}/download` }',
    ],
    [
      'an imported helper',
      '<a href={fileHref(1)}>File</a>',
      "import { fileHref } from '@/lib/fileHref'",
    ],
    [
      'spread attributes',
      '<a {...props}>File</a>',
      "const props = { href: '/api/1', download: '' }",
    ],
    ['attributes from a parent', '<a className="btn" {...rest}>File</a>'],
    ['a spread Next link', '<Link {...props}>File</Link>'],
  ])('finds %s', (_, link, before = '') => {
    expect(
      plainDownloadLinks({
        'components/File.tsx': `${before}\nexport const x = (\n  ${link}\n)`,
        'lib/fileHref.ts': 'export const fileHref = (id) => `/api/decks/${id}/download`',
      }),
    ).toEqual(['components/File.tsx:3'])
  })

  it('allows page links, download buttons, and an API address used for something else', () => {
    expect(
      plainDownloadLinks({
        'components/File.tsx': `
          const url = '/api/decks/1/download'
          function Page({ url }) {
            const href = '/lessons/1'
            return <><a href={href}>L</a><a href={url}>P</a><Item {...rest} download={save} /></>
          }
          const button = <button onClick={() => downloadDirect(url, 'x.pdf')}>File</button>`,
      }),
    ).toEqual([])
  })

  it('has none in the app: use downloadDirect (components/exportClient.ts)', () => {
    const paths = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter(
      (path) => /\.tsx?$/.test(path) && !path.includes('vendor'),
    )
    expect(paths.filter((path) => path.endsWith('.tsx')).length).toBeGreaterThan(50)
    expect(
      plainDownloadLinks(
        Object.fromEntries(paths.map((path) => [path, readFileSync(join(src, path), 'utf8')])),
      ),
    ).toEqual([])
  })
})
