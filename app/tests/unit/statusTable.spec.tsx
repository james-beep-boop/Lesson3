import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import postcss from 'postcss'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import * as sass from 'sass'
import { describe, expect, it } from 'vitest'

import { StatusTable, type StatusRow } from '@/components/Manage/StatusTable'

/**
 * The shared status table (issue 1146): Item · Status, with the explanation folded under "More".
 *
 * ⚑ THE PROPERTIES ARE ORDER AND FOLDING, NOT MARKUP. Problems must be read first, and the setting
 * name must sit inside "More" — so an administrator scanning the table sees what is wrong without
 * opening anything, and the technician still finds the variable name one click away.
 */

const row = (key: string, tone: StatusRow['tone'], extra: Partial<StatusRow> = {}): StatusRow => ({
  key,
  item: `Item ${key}`,
  tone,
  value: `Value ${key}`,
  ...extra,
})

/** The row keys in the order they were rendered. */
const renderedOrder = (html: string) => [...html.matchAll(/data-row="([^"]+)"/g)].map((m) => m[1])

describe('StatusTable ordering', () => {
  const rows = [
    row('a', 'ok'),
    row('b', 'muted'),
    row('c', 'danger'),
    row('d', 'warning'),
    row('e', 'ok'),
    row('f', 'danger'),
  ]

  it('puts danger first, then warning, then the rest in their original order', () => {
    const html = renderToStaticMarkup(<StatusTable label="Test" rows={rows} problemsFirst />)
    expect(renderedOrder(html)).toEqual(['c', 'f', 'd', 'a', 'b', 'e'])
  })

  it('keeps the rows as given when problems-first is not asked for', () => {
    const html = renderToStaticMarkup(<StatusTable label="Test" rows={rows} />)
    expect(renderedOrder(html)).toEqual(['a', 'b', 'c', 'd', 'e', 'f'])
  })
})

describe('StatusTable explanation', () => {
  it('folds the description, the setting name and the detail under More, in that order', () => {
    const html = renderToStaticMarkup(
      <StatusTable
        label="Test"
        rows={[
          row('smtp', 'warning', {
            description: 'Sends account emails.',
            setting: 'SMTP_HOST',
            detail: 'Email last failed.',
          }),
        ]}
      />,
    )
    const more = /<details class="status-table__more">([\s\S]*?)<\/details>/.exec(html)?.[1]
    expect(more, 'the explanation must be inside a <details> labelled More').toBeDefined()
    expect(html).toContain('<summary>More</summary>')
    expect(more).toContain('Server setting: SMTP_HOST')
    // Plain English first, then the machinery: the description must come before the setting name.
    expect(more!.indexOf('Sends account emails.')).toBeLessThan(more!.indexOf('SMTP_HOST'))
    expect(more!.indexOf('SMTP_HOST')).toBeLessThan(more!.indexOf('Email last failed.'))
  })

  it('renders no More box for a row with nothing to explain', () => {
    const html = renderToStaticMarkup(<StatusTable label="Test" rows={[row('plain', 'ok')]} />)
    expect(html).not.toContain('<details')
  })

  it('shows a timestamp in a More detail in local time, not as raw text', () => {
    const html = renderToStaticMarkup(
      <StatusTable
        label="Test"
        rows={[
          row('t', 'danger', { detail: ['Email last failed ', { at: '2026-10-27T10:00:00Z' }] }),
        ]}
      />,
    )
    // React serialises the attribute as `dateTime`, so match it without caring about its case.
    expect(html).toMatch(/<time[^>]*2026-10-27T10:00:00Z[^>]*>[^<]*<\/time>/i)
  })
})

describe('StatusTable markup', () => {
  it('colours the status from its tone, and is plain server markup with no client code', () => {
    const html = renderToStaticMarkup(
      <StatusTable label="Test" rows={[row('x', 'danger'), row('y', 'warning')]} />,
    )
    expect(html).toContain('data-status="danger"')
    expect(html).toContain('data-status="warning"')
    expect(html).toContain('aria-label="Test"')
    const source = readFileSync(
      new URL('../../src/components/Manage/StatusTable.tsx', import.meta.url),
      'utf8',
    )
    expect(source, 'the table must render on the server, with no client bundle').not.toMatch(
      /['"]use client['"]/,
    )
  })
})

/**
 * Issue 1381: at 1100px the status column was squeezed to a few words wide and split them ("Succeede d").
 * `overflow-wrap: anywhere` lowers a cell's minimum width to one character, which lets a table squeeze
 * its columns that far; `break-word` keeps the minimum at the longest word. Pinned on the compiled CSS.
 */
describe('StatusTable wrapping', () => {
  it('wraps its cells with overflow-wrap: break-word, never anywhere', () => {
    const app = resolve(dirname(fileURLToPath(import.meta.url)), '../../src/app')
    const css = postcss.parse(sass.compile(resolve(app, 'app-manage.scss')).css)
    const values: string[] = []
    css.walkRules((rule) => {
      const cells = rule.selectors.some((selector) =>
        ['.status-table th', '.status-table td'].includes(selector.replace(/\s+/g, ' ').trim()),
      )
      if (!cells) return
      rule.walkDecls('overflow-wrap', (decl) => {
        values.push(decl.value)
      })
    })
    expect(values, 'the status table cells must wrap at spaces first').toEqual(['break-word'])
  })
})
