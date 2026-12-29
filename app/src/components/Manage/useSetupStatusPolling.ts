'use client'

import { useEffect, useEffectEvent, useState } from 'react'

import type { SetupProgress, SetupStatus } from '@/ingest/schoolSetup/status'
import { SETUP_RECHECK_MS } from '@/lib/setupProgress'

function pollDelay(status: SetupProgress | undefined) {
  if (status?.skipped) return
  if (!status || status.state === 'importing' || status.state === 'preparing') return 3000
  if (
    (status.state === 'partlyReady' || status.state === 'preparationFailed') &&
    (status.notPreparedCount ?? 0) > 0
  )
    return SETUP_RECHECK_MS
}

export function useSetupStatusPolling(
  status: SetupProgress | undefined,
  onStatus: (status: SetupStatus) => void,
  refresh = false,
) {
  const delay = pollDelay(status)
  const receive = useEffectEvent(onStatus)
  const [unavailable, setUnavailable] = useState(!status)

  useEffect(() => {
    if (delay === undefined && !refresh) return
    const controller = new AbortController()
    let timer: number | undefined

    async function check() {
      let next: SetupStatus | undefined
      try {
        const response = await fetch('/api/setup', {
          cache: 'no-store',
          signal: controller.signal,
        })
        if (response.ok) next = (await response.json()) as SetupStatus
      } catch {
        // Keep the last known progress and the same delay after a failed request.
      }
      if (controller.signal.aborted) return
      setUnavailable(!next)
      if (next) receive(next)
      const nextDelay = next ? pollDelay(next) : delay
      if (nextDelay !== undefined) timer = window.setTimeout(check, nextDelay)
    }

    if (refresh) void check()
    else timer = window.setTimeout(check, delay)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [delay, refresh])

  return unavailable
}
