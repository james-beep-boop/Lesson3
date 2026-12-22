import { afterEach, describe, expect, it, vi } from 'vitest'

import {
  downloadExport,
  downloadFile,
  downloadPreparedDocument,
  ensureExportReady,
  openGeneratedPdfInNewTab,
  openPreparedPdfInNewTab,
  saveBlob,
  type ExportState,
} from '@/components/exportClient'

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

  it.each([404, 409])(
    'prepares again when the joined job finishes without files (%i)',
    async (status) => {
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status/1', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(json({ state: 'error' }, status))
        .mockResolvedValueOnce(
          json({ state: 'preparing', statusUrl: '/status/2', retryAfterMs: 0 }, 202),
        )
        .mockResolvedValueOnce(json({ state: 'ready' }))
      vi.stubGlobal('fetch', fetchMock)

      await ensureExportReady('/export')

      expect(fetchMock.mock.calls.map(([url, init]) => [url, init?.method ?? 'GET'])).toEqual([
        ['/export', 'POST'],
        ['/status/1', 'GET'],
        ['/export', 'POST'],
        ['/status/2', 'GET'],
      ])
    },
  )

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
    ).rejects.toThrow('Your session has expired.')
    expect(updates.at(-1)).toEqual(['error', 'Your session has expired.'])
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
    ).rejects.toThrow('Could not reach the export service')
    expect(updates.map(([state]) => state)).toEqual(['preparing', 'downloading', 'error'])
    expect(updates.at(-1)?.[1]).toContain('check your connection')
  })

  it.each([
    [404, 'Lesson plan not found.'],
    [429, 'Too many requests.'],
    [507, 'These presentations are too large to download together.'],
    [503, 'Downloads are busy. Try again in a moment.'],
  ])('shows the presentations ZIP preparation error (%i)', async (status, message) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(json({ errors: [{ message }] }, status))
    vi.stubGlobal('fetch', fetchMock)
    const createElement = vi.fn()
    vi.stubGlobal('document', { createElement })
    const onState = vi.fn()

    await expect(
      downloadFile('/api/lesson-plan-presentations/1?as=pptx', { onState }),
    ).rejects.toThrow(message)
    expect(onState.mock.calls).toEqual([['preparing'], ['error', message]])
    expect(createElement).not.toHaveBeenCalled()
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  /** Record what is saved to disk: each clicked link's address and file name. */
  const stubSave = (objectUrl = 'blob:zip') => {
    const saved: { href: string; download: string }[] = []
    vi.stubGlobal('URL', { createObjectURL: () => objectUrl, revokeObjectURL: vi.fn() })
    vi.stubGlobal('setTimeout', vi.fn())
    vi.stubGlobal('document', {
      createElement: () => ({
        href: '',
        download: '',
        click() {
          saved.push({ href: this.href, download: this.download })
        },
        remove() {},
      }),
      body: { appendChild: () => {} },
    })
    return saved
  }

  const downloadedUrl = '/api/lesson-plan-presentations/1/downloaded?download=token'
  const stubBeacon = () => {
    const sendBeacon = vi.fn(() => true)
    vi.stubGlobal('navigator', { sendBeacon })
    return sendBeacon
  }

  it.each(['pdf', 'pptx'])(
    'prepares the %s ZIP with a POST, then fetches and saves it, and reports it once',
    async (as) => {
      const url = `/api/lesson-plan-presentations/1?as=${as}`
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce(json({ state: 'ready' }))
        .mockResolvedValueOnce(
          new Response('zip', {
            headers: {
              'content-disposition': `attachment; filename="Slides_${as}.zip"`,
              'x-downloaded-url': downloadedUrl,
            },
          }),
        )
      vi.stubGlobal('fetch', fetchMock)
      const saved = stubSave()
      const sendBeacon = stubBeacon()
      const states: ExportState[] = []

      await downloadFile(url, { onState: (state) => states.push(state) })

      expect(fetchMock.mock.calls).toEqual([
        [url, { method: 'POST', credentials: 'same-origin' }],
        [url, { credentials: 'same-origin' }],
      ])
      expect(saved).toEqual([{ href: 'blob:zip', download: `Slides_${as}.zip` }])
      expect(states).toEqual(['preparing', 'idle'])
      expect(sendBeacon).toHaveBeenCalledExactlyOnceWith(downloadedUrl)
    },
  )

  it('shows the message, and saves nothing, when the prepared ZIP cannot be fetched', async () => {
    const message = 'Sign in to download presentations.'
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(json({ state: 'ready' }))
        .mockResolvedValueOnce(json({ errors: [{ message }] }, 401)),
    )
    const saved = stubSave()
    const sendBeacon = stubBeacon()
    const onState = vi.fn()

    await expect(downloadFile('/zip', { onState })).rejects.toMatchObject({ message, status: 401 })
    expect(onState.mock.calls).toEqual([['preparing'], ['error', message]])
    expect(saved).toEqual([])
    expect(sendBeacon).not.toHaveBeenCalled()
  })

  it('leaves Preparing with an error when the ZIP stops part-way', async () => {
    const partial = new Response('partial', { headers: { 'x-downloaded-url': downloadedUrl } })
    vi.spyOn(partial, 'blob').mockRejectedValue(new TypeError('network error'))
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(json({ state: 'ready' }))
        .mockResolvedValueOnce(partial),
    )
    const saved = stubSave()
    const sendBeacon = stubBeacon()
    const onState = vi.fn()

    await expect(downloadFile('/zip', { onState })).rejects.toThrow('network error')
    expect(onState.mock.calls).toEqual([
      ['preparing'],
      ['error', 'The download was interrupted. Try again.'],
    ])
    expect(saved).toEqual([])
    expect(sendBeacon).not.toHaveBeenCalled()
  })

  it('refuses to start a link download of a server address', () => {
    const saved = stubSave('/api/lesson-plan-presentations/1?as=pdf')
    expect(() => saveBlob(new Blob(['zip']), 'Slides.zip')).toThrow('downloadDirect')
    expect(saved).toEqual([])
  })
})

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
