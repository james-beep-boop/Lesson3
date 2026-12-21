// @vitest-environment jsdom
import React from 'react'
import { describe, it, expect, vi } from 'vitest'
import { renderToString } from 'react-dom/server'
import { render, screen } from '@testing-library/react'

const UPDATED = '2026-07-05T23:00:00.000Z'
const CREATED = '2026-07-01T09:30:00.000Z'

vi.mock('@payloadcms/ui', () => ({
  useDocumentInfo: () => ({
    savedDocumentData: { releaseFingerprint: 'test', aresReleaseDate: '2026-11-14' },
  }),
  useFormFields: (selector: (args: [Record<string, { value: unknown }>]) => unknown) =>
    selector([{ updatedAt: { value: UPDATED }, createdAt: { value: CREATED } }]),
}))

import VersionTimestamps from '@/components/VersionTimestamps'

describe('VersionTimestamps shows Kenya time before and after hydration', () => {
  it('uses the Kenya date even for a timestamp recorded on the previous UTC day', () => {
    const html = renderToString(<VersionTimestamps />)
    expect(html).toContain('ARES release 14 Nov 2026')
    expect(html).toContain('6 Jul 2026, 02:00')
    expect(html).toContain('1 Jul 2026, 12:30')

    render(<VersionTimestamps />)
    expect(screen.getByText('6 Jul 2026, 02:00')).toBeTruthy()
    expect(screen.getByText('1 Jul 2026, 12:30')).toBeTruthy()
  })
})
