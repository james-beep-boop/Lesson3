'use client'

import { useEffect, useEffectEvent, useState } from 'react'

import type { SetupProgress, SetupStatus } from '@/ingest/schoolSetup/status'

function inProgress(status: SetupProgress) {
  return !status.skipped && (status.state === 'importing' || status.state === 'preparing')
}

export function useSetupStatusPolling(
  status: SetupProgress | undefined,
  onStatus: (status: SetupStatus) => void,
  refresh = false,
) {
  const polling = !status || inProgress(status)
  const receive = useEffectEvent(onStatus)
  const [unavailable, setUnavailable] = useState(!status)

  useEffect(() => {
    if (!polling && !refresh) return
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
        // Keep the last known progress and try again if the work was still running.
      }
      if (controller.signal.aborted) return
      setUnavailable(!next)
      if (next) receive(next)
      if (next ? inProgress(next) : polling) timer = window.setTimeout(check, 3000)
    }

    if (refresh) void check()
    else timer = window.setTimeout(check, 3000)
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [polling, refresh])

  return unavailable
}
