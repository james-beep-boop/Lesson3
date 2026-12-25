/**
 * The startup page and the content preview cannot load a stylesheet, so they read their colours from
 * `app-tokens.scss` (`lib/appToken.ts`, issue 1244). A changed token must change both pages: these
 * tests serve them from a copy of the token file with other colours.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import type { PayloadRequest } from 'payload'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import nextConfig from '../../next.config'
import { payloadStartupResponse } from '@/app/siteUnavailable'
import { renderPreviewResponse } from '@/endpoints/previewShared'
import { appToken } from '@/lib/appToken'
import type { LessonBundleVersion } from '@/payload-types'

vi.mock('payload', () => ({
  APIError: Error,
  getPayload: async () => {
    throw new Error('database down')
  },
}))
vi.mock('@payload-config', () => ({ default: {} }))
vi.mock('@/generator/previewBundle', () => ({
  renderBundlePreview: async () => [{ label: 'Lesson 1', html: '<p>Text</p>' }],
}))
vi.mock('@/generator/htmlSectionsCache', () => ({ renderVersionSectionsCached: vi.fn() }))
vi.mock('@/ingest/validateGeneratable', () => ({ validateGeneratable: () => [] }))

const SHEET = 'src/app/app-tokens.scss'
const startupPage = async () => (await payloadStartupResponse())!.text()
const previewPage = async () =>
  (
    await renderPreviewResponse(
      {} as PayloadRequest,
      { id: 1, title: 'Cells' } as LessonBundleVersion,
      true,
    )
  ).text()

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => vi.restoreAllMocks())

describe('the pages that cannot load a stylesheet', () => {
  it('use the colours in app-tokens.scss', async () => {
    const startup = await startupPage()
    expect(startup).toContain(`background: ${appToken('header-bg')};`)
    expect(startup).toContain(`border-bottom: 4px solid ${appToken('green')};`)
    // Both page titles are navy with the short gold line under them.
    for (const page of [startup, await previewPage()]) {
      expect(page).toMatch(new RegExp(`h1 \\{[^}]*color: ${appToken('navy')};`))
      const line = /h1::after \{([^}]*)\}/.exec(page)?.[1]
      expect(line).toContain('width: 3rem; height: 4px;')
      expect(line).toContain(`background: ${appToken('gold')};`)
    }

    const accent = appToken('accent')
    const preview = await previewPage()
    expect(preview).toContain(`border-left: 4px solid ${accent};`)
    expect(preview).toMatch(new RegExp(`\\.doc-nav a \\{[^}]*color: ${accent};`))
    expect(preview).toContain(`background: color-mix(in srgb, ${accent} 10%, transparent);`)
  })

  it('follow a colour changed there and nowhere else', async () => {
    const changed = {
      accent: '#010203',
      green: '#040506',
      navy: '#070809',
      gold: '#101112',
      'header-bg': 'linear-gradient(90deg, #0a0b0c 0%, #0d0e0f 100%)',
    }
    const old = Object.keys(changed).map(appToken)
    let sheet = readFileSync(SHEET, 'utf8')
    for (const [name, value] of Object.entries(changed)) {
      sheet = sheet.replace(new RegExp(`(--app-${name}: )[^;]+`), `$1${value}`)
    }
    const root = mkdtempSync(join(tmpdir(), 'app-tokens-'))
    try {
      mkdirSync(join(root, 'src/app'), { recursive: true })
      writeFileSync(join(root, SHEET), sheet)
      vi.spyOn(process, 'cwd').mockReturnValue(root)
      const pages = (await startupPage()) + (await previewPage())
      for (const value of Object.values(changed)) expect(pages).toContain(value)
      for (const value of old) expect(pages).not.toContain(value)
    } finally {
      rmSync(root, { recursive: true })
    }
  })

  it('fail with the name of a token that is missing', () => {
    expect(() => appToken('no-such-colour')).toThrow('--app-no-such-colour')
  })

  it('find the file in the production image', () => {
    expect(nextConfig.outputFileTracingIncludes?.['/*']).toContain(`./${SHEET}`)
  })
})
