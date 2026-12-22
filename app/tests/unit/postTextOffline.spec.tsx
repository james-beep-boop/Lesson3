/**
 * Links in discussion posts and messages. On an Offline school (issue 897) an outside link says it needs
 * the internet.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { PostText } from '../../src/components/Discussions/PostText'
import LinkedText from '../../src/components/LinkedText'

const text =
  'Watch https://www.youtube.com/watch?v=abc then read http://ares.local:8069/module and http://school.lan/lessons/1'

it('labels only the outside link on an Offline school', () => {
  const html = renderToStaticMarkup(<PostText text={text} offlineAddresses={['school.lan:3000']} />)
  expect(html.match(/needs internet/g)).toHaveLength(1)
  expect(html).toContain(
    '<a href="https://www.youtube.com/watch?v=abc" target="_blank" rel="noopener noreferrer">https://www.youtube.com/watch?v=abc</a> <span class="needs-internet">needs internet</span>',
  )
})

it('adds no label on an Online school', () => {
  expect(renderToStaticMarkup(<PostText text={text} />)).not.toContain('needs internet')
})

describe('messages use the same links', () => {
  const message = (body: string, offlineAddresses?: string[]) =>
    renderToStaticMarkup(<LinkedText text={body} offlineAddresses={offlineAddresses} lessonPaths />)

  it('links a full web address in a new tab, and labels it on an Offline school', () => {
    const link =
      '<a href="https://example.org/a" target="_blank" rel="noopener noreferrer">https://example.org/a</a>'
    expect(message('See https://example.org/a.')).toBe(`See ${link}.`)
    expect(message('See https://example.org/a.', ['school.lan:3000'])).toBe(
      `See ${link} <span class="needs-internet">needs internet</span>.`,
    )
  })

  it('keeps the bare lesson shortcut, and links a full lesson address only once', () => {
    expect(message('Open /lessons/12 today')).toBe(
      'Open <a href="/lessons/12">/lessons/12</a> today',
    )
    expect(message('http://school.lan/lessons/12')).toBe(
      '<a href="http://school.lan/lessons/12" target="_blank" rel="noopener noreferrer">http://school.lan/lessons/12</a>',
    )
  })

  it.each(['javascript:alert(1)', 'ftp://example.org/a', '<b>bold</b>'])(
    'leaves %s as plain text',
    (body) => {
      expect(message(body)).not.toMatch(/<(a|b)\b/)
    },
  )

  it('the Messages page renders its bodies with it', () => {
    const page = readFileSync(
      resolve(import.meta.dirname, '../../src/app/(frontend)/messages/page.tsx'),
      'utf8',
    )
    expect(page).toContain(
      '<LinkedText text={m.body} offlineAddresses={offlineAddresses} lessonPaths />',
    )
  })
})
