// @vitest-environment jsdom
/**
 * The import notice's date uses the same two-pass rendering as `LocalTime`: the server pass prints the
 * UTC day (deterministic, so hydration matches), and the mounted client swaps in the reader's own day.
 */
import React from 'react'
import { renderToString } from 'react-dom/server'
import { cleanup, render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import OfficialUpdateNotice from '../../src/components/OfficialUpdateNotice'
import { formatDay } from '../../src/lib/formatDate'

const notice = {
  uploaderName: 'Ann',
  changedAt: '2026-12-03T23:30:00Z',
  previousSemver: '2.0.0',
}

afterEach(cleanup)

describe('OfficialUpdateNotice', () => {
  it('server-renders the UTC day, then shows the reader’s own day', () => {
    const html = renderToString(<OfficialUpdateNotice {...notice} />)
    expect(html).toContain('03 Dec 2026')
    const { getByRole } = render(<OfficialUpdateNotice {...notice} />)
    const note = getByRole('note')
    expect(note.querySelectorAll('br')).toHaveLength(1)
    expect(note.textContent).toBe(
      `Updated by Ann (from ARES) on ${formatDay(notice.changedAt)}.The earlier v2.0.0 remains in Versions & details.`,
    )
  })

  it('uses one line when the uploader and earlier version are unavailable', () => {
    const { getByRole } = render(
      <OfficialUpdateNotice {...notice} uploaderName={null} previousSemver={null} />,
    )
    expect(getByRole('note').textContent).toBe(
      `Updated from ARES on ${formatDay(notice.changedAt)}.`,
    )
    expect(getByRole('note').querySelector('br')).toBeNull()
  })
})
