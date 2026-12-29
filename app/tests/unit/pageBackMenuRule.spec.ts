import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const route = (path: string) => read(`../../src/app/(frontend)/${path}`)

describe('page-level Back follows the menu-page rule', () => {
  it('keeps menu pages free of PageBackLink', () => {
    const menuPages = [
      route('page.tsx'),
      route('discuss/page.tsx'),
      route('discuss/most-discussed/page.tsx'),
      route('discuss/most-edited/page.tsx'),
      route('manage/page.tsx'),
      route('guide/page.tsx'),
      route('messages/page.tsx'),
      route('what-i-teach/page.tsx'),
    ]

    for (const source of menuPages) expect(source).not.toContain('PageBackLink')
  })

  it('puts Back in the Setup and Most edited versions headers', () => {
    // The summary (step 5) has its own Go to Manage button instead, so the link is in the steps before it.
    expect(route('setup/SetupSteps.tsx')).toContain(
      '<PageBackLink href="/manage" label="Back to Manage" />',
    )
    expect(route('discuss/most-edited/versions/page.tsx')).toContain(
      'actions={<PageBackLink href={MOST_EDITED_PATH} label="Back to Most edited" />}',
    )
  })
})
