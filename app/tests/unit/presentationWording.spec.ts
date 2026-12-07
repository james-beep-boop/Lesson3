import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import ts from 'typescript'
import { expect, it } from 'vitest'

const app = new URL('../../', import.meta.url)
// Match guideParity.spec.ts: the deps container mounts the guide outside /app.
const repo = process.env.LESSON3_REPO_ROOT ?? fileURLToPath(new URL('../', app))
const oldName = /\b(?:lesson decks?|decks?)\b|\bSlides\b/i
const internal =
  /\/(?:api\/)?decks\b|\b(?:lesson-deck|deck-(?:versions|art|spec|render|version))\b|\bdeck\.[a-z_]+/g

function sourceFiles(dir: string): string[] {
  return readdirSync(new URL(dir, app), { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) return sourceFiles(path)
    return /\.tsx?$/.test(entry.name) ? [path] : []
  })
}

it('uses presentation wording in the interface and Guide', () => {
  const files = [
    ...sourceFiles('src/app/(frontend)'),
    ...sourceFiles('src/components'),
    'src/collections/Decks.ts',
    'src/collections/DeckVersions.ts',
    'src/endpoints/downloadDeck.ts',
    'src/endpoints/uploadDecks.ts',
    'src/ingest/aresUpload/decks.ts',
    ...sourceFiles('src/lib/editRecovery'),
  ]
  const matches: string[] = []
  for (const path of files) {
    const source = ts.createSourceFile(
      path,
      readFileSync(new URL(path, app), 'utf8'),
      ts.ScriptTarget.Latest,
      true,
    )
    function visit(node: ts.Node) {
      if (
        ts.isStringLiteralLike(node) ||
        ts.isJsxText(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)
      ) {
        const text = node.text.trim()
        // Keep stored kinds, field keys, routes and the downloaded filenames. A slide
        // inside a presentation is still a slide, including in the slide editing fields. The
        // slide list's first entry is "Deck-wide", the name the owner's plan gives it (issue 655).
        const words = text
          .replace(internal, '')
          .replace(
            /Slides\.\s*$|^doc-strip-label$|^deck\.?$|^decks$|^(?:spec\.)?slides$|^Deck-wide$/g,
            '',
          )
          .replace(/changes to slide order|slide order, timing|slide titles?/gi, '')
        if (oldName.test(words)) {
          const { line } = source.getLineAndCharacterOfPosition(node.getStart(source))
          matches.push(`${path}:${line + 1} ${text}`)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(source)
  }
  const guide = readFileSync(join(repo, 'USER_GUIDE.md'), 'utf8')
  expect(guide).toContain('ARES Lesson Plans')
  expect(matches).toEqual([])
  expect(guide).not.toMatch(oldName)
})
