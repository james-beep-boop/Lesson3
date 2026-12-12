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
