'use client'

import { useEffect, useEffectEvent, useRef } from 'react'

/**
 * One poller for `/api/backup-control/recent`, shared by the open backup panels (Backups and
 * Off-site backup). A panel passes how often it wants an answer (`every`; undefined means only the
 * read when it opens) and its own handler for each answer. The poller reads at the fastest interval
 * any panel asks for, makes one request per interval however many panels are open, and stops when
 * none is.
 */

/** One answer from the endpoint. `status` is undefined when no answer came (a lost connection). */
type RecentReply = { ok: true; status: number; data: unknown } | { ok: false; status?: number }

type Panel = { every?: number; onReply: (reply: RecentReply) => void }

const url = '/api/backup-control/recent'
const panels = new Set<Panel>()
let timer: ReturnType<typeof setTimeout> | undefined
let reading: Promise<void> | undefined
let again = false

function schedule() {
  clearTimeout(timer)
  timer = undefined
  let every: number | undefined
  for (const panel of panels) {
    if (panel.every !== undefined) every = Math.min(every ?? panel.every, panel.every)
  }
  if (every !== undefined) timer = setTimeout(poll, every)
}

async function read() {
  if (panels.size === 0) return
  const controller = new AbortController()
  const deadline = setTimeout(() => controller.abort(), 5000)
  let reply: RecentReply
  try {
    const response = await fetch(url, { signal: controller.signal })
    reply = response.ok
      ? { ok: true, status: response.status, data: await response.json() }
      : { ok: false, status: response.status }
  } catch {
    reply = { ok: false }
  } finally {
    clearTimeout(deadline)
  }
  for (const panel of [...panels]) panel.onReply(reply)
}

/** Reads now. A read already running is followed by one more, so a change made during it shows. */
function poll() {
  // The read now replaces the one that was due, so the timer must not fire a second read.
  clearTimeout(timer)
  timer = undefined
  if (reading) {
    again = true
    return
  }
  reading = read().finally(() => {
    reading = undefined
    if (again) {
      again = false
      poll()
    } else schedule()
  })
}

/** Reads now, after a press that changed the server (a job started or finished). */
export function refreshRecentBackups() {
  poll()
}

/**
 * Subscribes a panel while `enabled`, and reads at once when it subscribes. A change of `every`
 * only moves the next read, so a panel that starts asking for faster reads does not read twice.
 * `onReply` is the panel's own status handling, run on every answer.
 */
export function useRecentBackups(
  enabled: boolean,
  every: number | undefined,
  onReply: (reply: RecentReply) => void,
) {
  const reply = useEffectEvent(onReply)
  const current = useRef<Panel>(undefined)
  const wanted = useRef(every)
  useEffect(() => {
    if (!enabled) return
    const panel: Panel = { every: wanted.current, onReply: (answer) => reply(answer) }
    current.current = panel
    panels.add(panel)
    // A read already running also answers this panel, so only start one when none is.
    if (!reading) poll()
    return () => {
      panels.delete(panel)
      current.current = undefined
      if (!reading) schedule()
    }
  }, [enabled])
  useEffect(() => {
    wanted.current = every
    if (!current.current) return
    current.current.every = every
    if (!reading) schedule()
  }, [every])
}
