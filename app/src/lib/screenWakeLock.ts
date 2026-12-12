/**
 * Asks the browser to keep the screen on while an upload is sent and imported, so a phone does not
 * sleep half way through (#791). Returns the function that lets the screen sleep again.
 *
 * The Screen Wake Lock API needs a secure context, and `ares.local` is plain http, so it is often
 * missing. A missing API or a refused request is not an error: the upload carries on as before.
 * The request is not awaited, so asking never delays the upload.
 *
 * The browser drops the lock whenever the page is hidden (another app, a locked screen), so it is
 * asked for again each time the page comes back while the upload is still running.
 */
export function holdScreenOn(): () => void {
  const wakeLock =
    typeof navigator !== 'undefined' && 'wakeLock' in navigator ? navigator.wakeLock : undefined
  if (!wakeLock) return () => {}
  let done = false
  let lock: WakeLockSentinel | undefined
  let asking = false
  const release = (sentinel: WakeLockSentinel) => void sentinel.release().catch(() => {})
  const request = () => {
    if (done || asking || (lock && !lock.released)) return
    asking = true
    try {
      wakeLock.request('screen').then(
        (sentinel) => {
          asking = false
          if (done) release(sentinel)
          else lock = sentinel
        },
        () => {
          asking = false
        },
      )
    } catch {
      // A browser that throws instead of rejecting is refusing too.
      asking = false
    }
  }
  const onVisible = () => {
    if (document.visibilityState === 'visible') request()
  }
  request()
  document.addEventListener('visibilitychange', onVisible)
  return () => {
    done = true
    document.removeEventListener('visibilitychange', onVisible)
    if (lock && !lock.released) release(lock)
    lock = undefined
  }
}
