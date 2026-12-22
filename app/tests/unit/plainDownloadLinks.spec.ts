/**
 * No plain download links to server files (issue 1109; also PRs 919 and 1033).
 *
 * Safari sends a link download without `Origin` or `Sec-Fetch-Site`, so with SERVER_URL set Payload
 * ignores the sign-in cookie and Safari saves the 401 as "download.json". Chromium sends the header,
 * so no browser test shows it. A server file is fetched with `downloadDirect` instead.
 */
import { readdirSync, readFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import ts from 'typescript'
import { describe, expect, it } from 'vitest'

const src = resolve(import.meta.dirname, '../../src')

/** The line of each link in `text` with a `download` attribute or an address under the API. */
function plainDownloadLinks(text: string): number[] {
  const source = ts.createSourceFile('x.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const lines: number[] = []
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) &&
      ['a', 'Link'].includes(node.tagName.getText(source)) &&
      node.attributes.properties.some((attribute) => {
        if (!ts.isJsxAttribute(attribute)) return false
        const name = attribute.name.getText(source)
        const value = attribute.initializer?.getText(source) ?? ''
        // `${api}/…` is how admin components write an API address (`apiBaseFrom`).
        return name === 'download' || (name === 'href' && /\/api\/|\$\{api\w*\}/.test(value))
      })
    )
      lines.push(source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1)
    ts.forEachChild(node, visit)
  }
  visit(source)
  return lines
}

describe('plain download links', () => {
  it.each([
    '<a href={url} download>File</a>',
    '<a href={url} download={name}>File</a>',
    '<a href="/api/supporting-files/file/1.pdf">File</a>',
    '<a href={`/api/supporting-files/file/${name}`}>File</a>',
    '<a href={`${api}/supporting-files/file/${name}`}>File</a>',
    '<Link href="/api/usage-counts.csv">File</Link>',
  ])('finds %s', (link) => {
    expect(plainDownloadLinks(`const x = (\n  ${link}\n)`)).toEqual([2])
  })

  it('allows page links and download buttons', () => {
    expect(
      plainDownloadLinks('const x = <><a href="/lessons/1">L</a><Item download={save} /></>'),
    ).toEqual([])
  })

  it('has none in the app: use downloadDirect (components/exportClient.ts)', () => {
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((file) =>
      file.endsWith('.tsx'),
    )
    expect(files.length).toBeGreaterThan(50)
    expect(
      files.flatMap((file) =>
        plainDownloadLinks(readFileSync(join(src, file), 'utf8')).map((line) => `${file}:${line}`),
      ),
    ).toEqual([])
  })
})
