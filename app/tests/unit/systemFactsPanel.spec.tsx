import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { SystemFactsPanel } from '@/components/Manage/SystemFactsPanel'
import type { SystemFact } from '@/lib/systemFacts'

/**
 * Manage → Installation status as a status table (issue 1146).
 *
 * ⚑ REPORTED, NOT CONTROLLED: the box renders no control, so a click can never invite a change that
 * the server would silently ignore (D1). ⚑ PROBLEMS FIRST, and the technician's identifiers fold away
 * at the bottom.
 */

const fact = (key: string, status: SystemFact['status'], extra: Partial<SystemFact> = {}) =>
  ({
    key,
    label: `Label ${key}`,
    value: `Value ${key}`,
    status,
    description: `What ${key} does, in plain words.`,
    envVar: `ENV_${key.toUpperCase()}`,
    ...extra,
  }) as SystemFact

const renderedOrder = (html: string) => [...html.matchAll(/data-row="([^"]+)"/g)].map((m) => m[1])

describe('Installation status tones and order', () => {
  const facts = [
    fact('quiet', 'off'),
    fact('fine', 'ok'),
    fact('warn', 'attention'),
    fact('broken', 'unknown'),
  ]

  it('shows what is not working first, then what needs watching, then the rest', () => {
    const html = renderToStaticMarkup(<SystemFactsPanel facts={facts} />)
    expect(renderedOrder(html)).toEqual(['broken', 'warn', 'quiet', 'fine'])
  })

  it('maps unknown to danger, attention to warning, ok to ok, and off to muted', () => {
    const html = renderToStaticMarkup(<SystemFactsPanel facts={facts} />)
    const tone = (key: string) =>
      new RegExp(`data-row="${key}".*?data-status="(\\w+)"`).exec(html)?.[1]
    expect({
      broken: tone('broken'),
      warn: tone('warn'),
      fine: tone('fine'),
      quiet: tone('quiet'),
    }).toEqual({ broken: 'danger', warn: 'warning', fine: 'ok', quiet: 'muted' })
  })

  it('renders no control, not even a disabled one', () => {
    const html = renderToStaticMarkup(<SystemFactsPanel facts={facts} />)
    expect(html).not.toMatch(/<(button|input|select|textarea)\b/)
  })

  it('keeps a date and the words around it in one status text span', () => {
    const value = 'Last checked 27 Nov 2026, 16:05 (Kenya time). The check passed.'
    const html = renderToStaticMarkup(
      <SystemFactsPanel facts={[fact('checked', 'ok', { value })]} />,
    )
    expect(html).toMatch(
      /class="status-table__value"[^>]*><span>Last checked 27 Nov 2026, 16:05 \(Kenya time\)\. The check passed\.<\/span>/,
    )
  })
})

describe('Technical details', () => {
  it('folds the technician-only facts under one collapsed box at the bottom', () => {
    const html = renderToStaticMarkup(
      <SystemFactsPanel facts={[fact('one', 'ok')]}>
        <p>Installation ID: abc</p>
      </SystemFactsPanel>,
    )
    expect(html).toContain('<summary>Technical details (for the technician)</summary>')
    expect(html).not.toMatch(/<details class="status-facts__technical" open/)
    // At the bottom: the table comes before the technical box.
    expect(html.indexOf('status-table')).toBeLessThan(html.indexOf('status-facts__technical'))
    expect(html.indexOf('status-facts__technical')).toBeLessThan(html.indexOf('Installation ID'))
  })

  it('omits the box when there is nothing technical to show', () => {
    const html = renderToStaticMarkup(<SystemFactsPanel facts={[fact('one', 'ok')]} />)
    expect(html).not.toContain('Technical details')
  })
})

describe('Plain-English reading order', () => {
  it('puts what it does before the setting name, inside More', () => {
    const html = renderToStaticMarkup(<SystemFactsPanel facts={[fact('mail', 'ok')]} />)
    const more = /<details class="status-table__more">([\s\S]*?)<\/details>/.exec(html)?.[1] ?? ''
    expect(more.indexOf('What mail does')).toBeLessThan(more.indexOf('Server setting: ENV_MAIL'))
  })
})
