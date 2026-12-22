import { useEffect, useSyncExternalStore } from 'react'

import { downloadDirect } from './exportClient'

type FileDownload = { preparing: boolean; error?: string }

// Kept outside the button, by file address: closing a menu or filtering a list removes the button
// while its file is still being fetched, and the button that comes back must still be busy.
const downloads = new Map<string, FileDownload>()
const listeners = new Set<() => void>()
const IDLE: FileDownload = { preparing: false }

function update(url: string, next?: FileDownload) {
  if (next) downloads.set(url, next)
  else downloads.delete(url)
  listeners.forEach((listener) => listener())
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => void listeners.delete(listener)
}

async function start(url: string, filename: string) {
  if (downloads.get(url)?.preparing) return
  update(url, { preparing: true })
  let error: string | undefined
  try {
    await downloadDirect(url, filename, {
      onState: (state, message) => {
        if (state === 'error') error = message
      },
    })
    update(url)
  } catch {
    update(url, { preparing: false, error: error ?? 'Try again.' })
  }
}

/** One file's download: "Preparing…" while it is fetched, then any error message. */
export function useFileDownload(url: string, filename: string) {
  const { preparing, error } = useSyncExternalStore(
    subscribe,
    () => downloads.get(url) ?? IDLE,
    () => IDLE,
  )
  // An error that was on screen goes when its button does.
  useEffect(
    () => () => {
      if (downloads.get(url)?.preparing === false) update(url)
    },
    [url],
  )
  return { preparing, error, download: () => void start(url, filename) }
}
