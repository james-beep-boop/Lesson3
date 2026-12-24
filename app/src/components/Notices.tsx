'use client'

import { useSyncExternalStore } from 'react'

/**
 * Short messages after an action ("Document deleted."), shown at the bottom of the page. `toast` can be
 * called from any client code; the page renders one `<Notices />` to show them. A message goes away by
 * itself, and an error stays longer and can be closed.
 */
type Notice = { id: number; text: string; error: boolean }

const SUCCESS_MS = 5_000
const ERROR_MS = 12_000
const NONE: readonly Notice[] = []

let notices = NONE
let nextId = 1
const listeners = new Set<() => void>()

function change(next: readonly Notice[]) {
  notices = next
  listeners.forEach((listener) => listener())
}

const dismiss = (id: number) => change(notices.filter((notice) => notice.id !== id))

function show(text: string, error: boolean) {
  const id = nextId++
  change([...notices, { id, text, error }])
  setTimeout(() => dismiss(id), error ? ERROR_MS : SUCCESS_MS)
}

export const toast = {
  success: (text: string) => show(text, false),
  error: (text: string) => show(text, true),
}

function subscribe(listener: () => void) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function Notices() {
  const shown = useSyncExternalStore(
    subscribe,
    () => notices,
    () => NONE,
  )
  // Always on the page: a screen reader announces changes inside a live region it already knows.
  return (
    <div className="notices" aria-live="polite">
      {shown.map(({ id, text, error }) => (
        <div key={id} className={error ? 'notice notice--error' : 'notice'}>
          <span>{text}</span>
          <button type="button" className="btn btn--quiet btn--compact" onClick={() => dismiss(id)}>
            Close
          </button>
        </div>
      ))}
    </div>
  )
}
