// @vitest-environment happy-dom
/**
 * The screen wake lock held while an upload is sent and imported (#791). `ares.local` is plain
 * http, where the API is missing, and a browser may refuse it. Neither is an error.
 */
import { afterEach, expect, it, vi } from 'vitest'

import { holdScreenOn } from '@/lib/screenWakeLock'

function stubWakeLock(wakeLock: unknown) {
  Object.defineProperty(navigator, 'wakeLock', { value: wakeLock, configurable: true })
}

afterEach(() => {
  delete (navigator as { wakeLock?: unknown }).wakeLock
})

const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

it('does nothing, and throws nothing, where the browser has no wake lock', async () => {
  stubWakeLock(undefined)
  const letScreenSleep = holdScreenOn()
  await settle()
  expect(() => letScreenSleep()).not.toThrow()
})

it('treats a refused or throwing request as no wake lock', async () => {
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    stubWakeLock({ request: vi.fn().mockRejectedValue(new DOMException('No', 'NotAllowedError')) })
    holdScreenOn()()
    stubWakeLock({
      request: () => {
        throw new TypeError('Not in a secure context')
      },
    })
    holdScreenOn()()
    await settle()
    expect(unhandled).not.toHaveBeenCalled()
  } finally {
    process.off('unhandledRejection', unhandled)
  }
})

it('asks for the screen lock and releases it when the upload ends', async () => {
  const release = vi.fn().mockResolvedValue(undefined)
  const request = vi.fn().mockResolvedValue({ release })
  stubWakeLock({ request })
  const letScreenSleep = holdScreenOn()
  expect(request).toHaveBeenCalledWith('screen')
  await settle()
  expect(release).not.toHaveBeenCalled()
  letScreenSleep()
  letScreenSleep()
  expect(release).toHaveBeenCalledTimes(1)
})

// The browser drops the lock when the page is hidden; coming back mid-upload asks again.
it('asks again when the page comes back while the upload is still running', async () => {
  const sentinels: { released: boolean; release: () => Promise<void> }[] = []
  const request = vi.fn(async () => {
    const sentinel = {
      released: false,
      release: vi.fn(async () => void (sentinel.released = true)),
    }
    sentinels.push(sentinel)
    return sentinel
  })
  stubWakeLock({ request })
  const visibility = vi.spyOn(document, 'visibilityState', 'get')
  try {
    const letScreenSleep = holdScreenOn()
    await settle()
    // Visible again while the first lock is still held: nothing to ask for.
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(request).toHaveBeenCalledTimes(1)

    // Hidden: the browser releases the lock. Visible again: a new one is asked for, once.
    sentinels[0].released = true
    visibility.mockReturnValue('hidden')
    document.dispatchEvent(new Event('visibilitychange'))
    expect(request).toHaveBeenCalledTimes(1)
    visibility.mockReturnValue('visible')
    document.dispatchEvent(new Event('visibilitychange'))
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(request).toHaveBeenCalledTimes(2)

    letScreenSleep()
    expect(sentinels[1].release).toHaveBeenCalledTimes(1)
    // After the upload, coming back to the page asks for nothing.
    document.dispatchEvent(new Event('visibilitychange'))
    await settle()
    expect(request).toHaveBeenCalledTimes(2)
  } finally {
    visibility.mockRestore()
  }
})

it('releases a lock granted after the upload already ended', async () => {
  let grant!: (sentinel: unknown) => void
  const release = vi.fn().mockResolvedValue(undefined)
  stubWakeLock({ request: () => new Promise((resolve) => (grant = resolve)) })
  const letScreenSleep = holdScreenOn()
  letScreenSleep()
  grant({ release })
  await settle()
  expect(release).toHaveBeenCalledTimes(1)
})
