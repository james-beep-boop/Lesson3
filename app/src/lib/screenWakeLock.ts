/**
 * Asks the browser to keep the screen on while an upload is sent and imported, so a phone does not
 * sleep half way through (#791). Returns the function that lets the screen sleep again.
 *
 * The Screen Wake Lock API needs a secure context, and `ares.local` is plain http, so it is often
 * missing. A missing API or a refused request is not an error: the upload carries on as before.
 * The request is not awaited, so asking never delays the upload.
 */
export function holdScreenOn(): () => void {
  const wakeLock =
    typeof navigator !== 'undefined' && 'wakeLock' in navigator ? navigator.wakeLock : undefined
  let done = false
  let lock: WakeLockSentinel | undefined
  const release = (sentinel: WakeLockSentinel) => void sentinel.release().catch(() => {})
  try {
    wakeLock?.request('screen').then(
      (sentinel) => {
        if (done) release(sentinel)
        else lock = sentinel
      },
      () => {},
    )
  } catch {
    // A browser that throws instead of rejecting is refusing too.
  }
  return () => {
    done = true
    if (lock) release(lock)
    lock = undefined
  }
}
