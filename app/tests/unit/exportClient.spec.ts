import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downloadExport,
  downloadPreparedDocument,
  downloadVersionJson,
  ensureExportReady,
  openGeneratedPdfInNewTab,
  openPreparedPdfInNewTab,
  type ExportState,
} from '@/components/exportClient'
import { NO_PERMISSION_MESSAGE, SERVER_ERROR_MESSAGE, SESSION_ENDED_MESSAGE } from '@/lib/wireError'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('export client handshake', () => {
  it('reports Preparing while a cold export polls to ready', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        json(
          {
            state: 'preparing',
            statusUrl: '/api/lesson-bundle-versions/1/export/status?jobId=2&as=pdf',
            retryAfterMs: 0,
          },
          202,
        ),
      )
      .mockResolvedValueOnce(json({ state: 'ready' }))
    vi.stubGlobal('fetch', fetchMock)
    const states: ExportState[] = []

    await ensureExportReady('/api/lesson-bundle-versions/1/export?as=pdf', {
      onState: (state) => states.push(state),
    })

    expect(states).toEqual(['preparing'])
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it.each([
    [
      true,
      'The site is busy preparing documents for newly added lessons. Try again in a few minutes.',
    ],
    [undefined, 'Export is taking longer than expected — please try again.'],
  ])('uses the latest backlog state (%s) to explain a timeout', async (backlog, timeout) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(json({ state: 'preparing', backlog: true }))
        .mockResolvedValueOnce(json({ state: 'preparing', backlog })),
    )
    const onState = vi.fn()

    await expect(ensureExportReady('/export', { onState, maxPolls: 2 })).rejects.toThrow(timeout)
    expect(onState.mock.calls).toEqual([
      ['preparing'],
      ['preparing', 'The site is still preparing documents for new lessons.'],
      ...(backlog ? [] : [['preparing', undefined]]),
      ['error', timeout],
    ])
  })

  it('surfaces a status HTTP failure instead of polling until timeout', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(json({ errors: [{ message: 'Your session has expired.' }] }, 401)),
    )
    const updates: Array<[ExportState, string | undefined]> = []

    await expect(
      ensureExportReady('/export', {
        onState: (state, message) => updates.push([state, message]),
      }),
    ).rejects.toThrow(SESSION_ENDED_MESSAGE)
    // Every 401 says the plain sign-in sentence, whatever the endpoint wrote.
    expect(updates.at(-1)).toEqual(['error', SESSION_ENDED_MESSAGE])
  })

  // Headers arrived, then the body could not be read: broken off, or not JSON (a proxy's HTML page).
  const unreadable = {
    'broken off': (status: number) =>
      new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('network error'))
          },
        }),
        { status },
      ),
    'not JSON': (status: number) => new Response('<html>Gateway</html>', { status }),
  }

  it.each(
    Object.entries(unreadable).flatMap(([kind, make]) => [
      [kind, 200, make],
      [kind, 202, make],
    ]),
  )(
    'an unreadable prepare body (%s, %i) is a visible server error',
    async (_kind, status, make) => {
      const fetchMock = vi.fn().mockResolvedValueOnce(make(status))
      vi.stubGlobal('fetch', fetchMock)
      const updates: Array<[ExportState, string | undefined]> = []

      await expect(
        ensureExportReady('/export', {
          onState: (state, message) => updates.push([state, message]),
        }),
      ).rejects.toThrow(SERVER_ERROR_MESSAGE)
      expect(updates).toEqual([
        ['preparing', undefined],
        ['error', SERVER_ERROR_MESSAGE],
      ])
      expect(fetchMock).toHaveBeenCalledTimes(1)
    },
  )

  // Issue #632 changes words only: an unreadable status reply is still treated as "not ready yet".
  it.each(Object.entries(unreadable))(
    'an unreadable status body (%s) keeps polling, and the next ready reply succeeds',
    async (_kind, make) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(make(200))
        .mockResolvedValueOnce(json({ state: 'ready' }))
      vi.stubGlobal('fetch', fetchMock)
      const states: ExportState[] = []

      await ensureExportReady('/export', { onState: (state) => states.push(state) })
      expect(states).toEqual(['preparing'])
      expect(fetchMock).toHaveBeenCalledTimes(3)
    },
  )

  it.each([
    [409, 'Export expired — please retry.', 'Export expired — please retry.'],
    [404, 'Export job not found.', 'Export job not found.'],
    [502, 'Export failed — please try again.', SERVER_ERROR_MESSAGE],
  ])('a %i export-job error reply says "%s" as "%s"', async (status, message, expected) => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(json({ state: 'error', message }, status)),
    )
    const updates: Array<[ExportState, string | undefined]> = []
    await expect(
      ensureExportReady('/export', {
        onState: (state, msg) => updates.push([state, msg]),
      }),
    ).rejects.toThrow(expected)
    expect(updates.at(-1)).toEqual(['error', expected])
  })

  it('an unreadable failed status reply is a server error', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(unreadable['not JSON'](502)),
    )
    await expect(ensureExportReady('/export')).rejects.toThrow(SERVER_ERROR_MESSAGE)
  })

  it('moves a ZIP download to a visible error when the final GET loses the network', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(json({ state: 'ready' }))
        .mockRejectedValueOnce(new TypeError()),
    )
    const updates: Array<[ExportState, string | undefined]> = []

    await expect(
      downloadExport('/export', {
        onState: (state, message) => updates.push([state, message]),
      }),
    ).rejects.toThrow("Can't reach the server")
    expect(updates.map(([state]) => state)).toEqual(['preparing', 'downloading', 'error'])
    expect(updates.at(-1)?.[1]).toContain('Check your connection')
  })

  // ShareMenu re-enables Download all and shows the alert from `onState` alone.
  it.each([
    ['downloadExport', () => downloadExport('/export', { onState: record })],
    [
      'downloadPreparedDocument',
      () => downloadPreparedDocument('/export', '/doc', { onState: record }),
    ],
  ])(
    '%s rejects with the server sentence when the file body breaks off mid-transfer',
    async (_name, run) => {
      updates.length = 0
      const brokenOff = new Response(
        new ReadableStream({
          start(controller) {
            controller.error(new TypeError('network error'))
          },
        }),
        { status: 200 },
      )
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(json({ state: 'ready' }))
          .mockResolvedValueOnce(brokenOff),
      )

      await expect(run()).rejects.toThrow(SERVER_ERROR_MESSAGE)
      // Text only (#632): the buttons' state after a broken-off transfer is unchanged.
      expect(updates.map(([state]) => state)).toEqual(['preparing', 'downloading'])
    },
  )

  // A body that never finishes: rejecting must not wait for it.
  const stalled = (status: number) => new Response(new ReadableStream({ start() {} }), { status })

  it.each([
    [401, SESSION_ENDED_MESSAGE],
    [403, NO_PERMISSION_MESSAGE],
    [404, "Couldn't download the JSON file. Please try again."],
    [500, SERVER_ERROR_MESSAGE],
    [503, SERVER_ERROR_MESSAGE],
  ])(
    'Download as JSON rejects on a %i as soon as the headers arrive, saying "%s"',
    async (status, expected) => {
      vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(stalled(status)))
      await expect(downloadVersionJson(7, 'plan.json')).rejects.toThrow(expected)
    },
  )
})

const updates: Array<[ExportState, string | undefined]> = []
const record = (state: ExportState, message?: string) => updates.push([state, message])

/**
 * The two "open a PDF in a new tab" twins. These exist because the divergence between them has
 * already recurred once: #133 fixed the unchecked post-`await` `window.open` retry in
 * `openGeneratedPdfInNewTab` but left the identical bug in `openPreparedPdfInNewTab` — the
 * teacher-facing per-document path — where a popup-blocked preview resolved as SUCCESS having opened
 * nothing. Both now share `deliverToTab`; this pins the property so a future edit to either twin
 * cannot silently reintroduce silent success. (2026-07-21 review, finding #2.)
 */
describe('open-in-new-tab twins: a blocked popup must surface an error, never resolve silently', () => {
  /**
   * A placeholder tab, stubbed only as far as `showPreparingNotice` actually reaches.
   *
   * ⚑ IT MODELS `head`/`createElement`, not a `body.textContent` string, because the holding page is
   * now a real document — and it is a real document specifically so it can carry a VIEWPORT META.
   * `window.open('')` yields `about:blank` with none, so iOS lays it out at its ~980px fallback and
   * scales down, rendering the notice at roughly 6px. Reported from an iPhone, 2026-08-29.
   */
  type FakeEl = {
    /** Recorded so a case can tell which element was appended. */
    tag?: string
    name?: string
    content?: string
    textContent?: string
    setAttribute: (k: string, v: string) => void
  }
  type FakeTab = {
    location: { replace: ReturnType<typeof vi.fn> }
    document: {
      title: string
      head: { appendChild: (el: FakeEl) => void; children: FakeEl[] }
      body: { appendChild: (el: FakeEl) => void; children: FakeEl[] }
      createElement: (tag: string) => FakeEl
    }
    close: ReturnType<typeof vi.fn>
  }
  const makeTab = (): FakeTab => {
    const head: FakeEl[] = []
    const body: FakeEl[] = []
    return {
      location: { replace: vi.fn() },
      document: {
        title: '',
        head: {
          appendChild: (el: FakeEl) => {
            head.push(el)
          },
          children: head,
        },
        body: {
          appendChild: (el: FakeEl) => {
            body.push(el)
          },
          children: body,
        },
        createElement: (tag: string): FakeEl => ({ tag, setAttribute: () => {} }),
      },
      close: vi.fn(),
    }
  }

  /** Stub the browser globals both twins touch. `open` is scripted per call: the FIRST call is the
   *  synchronous placeholder open, any later call is the post-await retry. */
  const stubBrowser = (opens: Array<FakeTab | null>) => {
    const open = vi.fn(() => opens.shift() ?? null)
    const revoke = vi.fn()
    vi.stubGlobal('window', { open, setTimeout: vi.fn(), clearTimeout: vi.fn() })
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:pdf'), revokeObjectURL: revoke })
    return { open, revoke }
  }

  const ready = () => vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ state: 'ready' })))
  const readyBlob = () =>
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(new Blob(['%PDF']), { status: 200 })),
    )

  describe('openPreparedPdfInNewTab (teacher per-document + editor "Formatted PDF")', () => {
    /**
     * ⚑ THE HOLDING PAGE CARRIES A VIEWPORT META. `window.open('')` gives `about:blank`, which has
     * none — so iOS Safari lays the notice out at its ~980px fallback width and scales the result to
     * the screen, rendering 16px text at roughly 6px. Reported from an iPhone as "too small to see"
     * (2026-08-29); it was never a font-size problem, and no desktop browser reproduces it because
     * none does the fallback-width scaling. Asserted here because the symptom is invisible to every
     * environment this suite runs in.
     */
    it('gives the placeholder tab a viewport meta, so iOS does not scale it down', async () => {
      const tab = makeTab()
      stubBrowser([tab])
      ready()

      await openPreparedPdfInNewTab('/export', '/doc.pdf')

      const meta = tab.document.head.children.find((el) => el.tag === 'meta')
      expect(meta, 'a viewport meta must be appended to the placeholder head').toBeTruthy()
      expect(meta?.name).toBe('viewport')
      expect(meta?.content).toContain('width=device-width')
    })

    it('replaces the placeholder tab so Back cannot reveal its blank page', async () => {
      const tab = makeTab()
      stubBrowser([tab])
      ready()
      await openPreparedPdfInNewTab('/export', '/doc.pdf')
      expect(tab.location.replace).toHaveBeenCalledWith('/doc.pdf')
    })

    it('explains the wait in the PDF tab until the document is ready', async () => {
      const tab = makeTab()
      stubBrowser([tab])
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(
            json({ state: 'preparing', statusUrl: '/status', retryAfterMs: 0 }, 202),
          )
          .mockResolvedValueOnce(json({ state: 'preparing', backlog: true }))
          .mockImplementationOnce(() => {
            expect(tab.document.body.children[0]?.textContent).toContain(
              'preparing documents for new lessons',
            )
            return json({ state: 'ready' })
          }),
      )

      await openPreparedPdfInNewTab('/export', '/doc.pdf')

      expect(tab.location.replace).toHaveBeenCalledWith('/doc.pdf')
    })

    it('opens a fresh tab when the placeholder was blocked but the retry is allowed', async () => {
      const retry = makeTab()
      const { open } = stubBrowser([null, retry]) // placeholder blocked, retry allowed
      ready()
      await expect(openPreparedPdfInNewTab('/export', '/doc.pdf')).resolves.toBeUndefined()
      expect(open).toHaveBeenLastCalledWith('/doc.pdf', '_blank')
    })

    it('throws an actionable error when BOTH opens are blocked (never resolves silently)', async () => {
      stubBrowser([null, null])
      ready()
      await expect(openPreparedPdfInNewTab('/export', '/doc.pdf')).rejects.toThrow(
        /blocked the preview/i,
      )
    })
  })

  describe('openGeneratedPdfInNewTab (unsaved working-copy twin)', () => {
    it('replaces the placeholder tab with the blob so Back cannot reveal its blank page', async () => {
      const tab = makeTab()
      stubBrowser([tab])
      readyBlob()
      await openGeneratedPdfInNewTab('/generate', new FormData())
      expect(tab.location.replace).toHaveBeenCalledWith('blob:pdf')
    })

    it('opens a fresh tab with the blob when the placeholder was blocked but the retry is allowed', async () => {
      // The generated twin builds a blob URL (its prepared sibling navigates a static docUrl), so its
      // retry-success path is a distinct code path and can regress independently.
      const retry = makeTab()
      const { open } = stubBrowser([null, retry]) // placeholder blocked, retry allowed
      readyBlob()
      await expect(openGeneratedPdfInNewTab('/generate', new FormData())).resolves.toBeUndefined()
      expect(open).toHaveBeenLastCalledWith('blob:pdf', '_blank')
    })

    it('throws AND revokes the blob when both opens are blocked (no silent success, no leak)', async () => {
      const { revoke } = stubBrowser([null, null])
      readyBlob()
      await expect(openGeneratedPdfInNewTab('/generate', new FormData())).rejects.toThrow(
        /blocked the preview/i,
      )
      expect(revoke).toHaveBeenCalledWith('blob:pdf') // the blob nothing will load is not left dangling
    })
  })
})

/**
 * ⚑ THE PROPERTY IS "STARTS NO NAVIGATION", not "downloads the file". The Word button used to point
 * a bare anchor at the `attachment` URL and let the CURRENT page navigate there, relying on the
 * browser to abort once it saw the disposition. Desktop browsers abort; iOS Safari commits, so the
 * app page stopped being the current history entry and a phone reader pressing Back left the app
 * entirely (reported 2026-08-29). Asserting the delivery mechanism is the only way to pin that from
 * a suite that cannot run iOS — a test of "did the file arrive" passes under either implementation.
 */
describe('a prepared document reaches disk without navigating the page', () => {
  it('delivers through an anchor with a download attribute, never a location change', async () => {
    const clicked: { download: string; href: string }[] = []
    const anchor = { download: '', href: '', remove: () => {}, click: () => {} }
    anchor.click = () => {
      clicked.push({ download: anchor.download, href: anchor.href })
    }

    // Any write to `location` is a navigation — the exact thing this delivery must not start.
    const navigated: string[] = []
    vi.stubGlobal('document', {
      createElement: () => anchor,
      body: { appendChild: () => {} },
    })
    vi.stubGlobal('location', {
      assign: (u: string) => navigated.push(u),
      replace: (u: string) => navigated.push(u),
      set href(u: string) {
        navigated.push(u)
      },
      get href(): string {
        return ''
      },
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:docx', revokeObjectURL: vi.fn() })
    vi.stubGlobal('setTimeout', vi.fn())
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string) =>
        String(url).includes('/export/doc')
          ? new Response('DOCX', {
              status: 200,
              headers: { 'content-disposition': 'attachment; filename="Cell Structure.docx"' },
            })
          : json({ state: 'ready' }),
      ),
    )

    await downloadPreparedDocument('/api/v/1/export?as=docx', '/api/v/1/export/doc?doc=lp&as=docx')

    expect(clicked, 'the document must be delivered by an anchor click').toHaveLength(1)
    expect(clicked[0]?.href, 'delivery must use a blob URL, not the document URL').toBe('blob:docx')
    expect(
      clicked[0]?.download,
      "the download attribute is what stops iOS committing a navigation; it must carry the server's filename",
    ).toBe('Cell Structure.docx')
    expect(navigated, 'nothing may navigate the current page').toEqual([])
  })
})
