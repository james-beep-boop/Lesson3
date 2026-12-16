'use client'

import { useEffect, useId, useState, type FormEvent } from 'react'

import type {
  BackupProgress,
  OffsiteJobRequest,
  OffsiteJobResult,
  OffsiteTransfer,
} from '../../lib/backupJobProtocol'
import type { OffsiteBackupStatus } from '../../lib/offsiteBackupStatus'
import { sizeLabel } from '../../lib/publishedVersions'
import { usePanelOpen } from './Accordion'

const label = 'Also back up to kenyalessons.org (off-site)'
const messages: Record<OffsiteJobResult, string> = {
  'offsite-done': 'The off-site copy is ready.',
  'offsite-offline': 'Choose Online school to use off-site backups.',
  'offsite-school': 'Check the school name and ARES school code in Manage.',
  'offsite-setup': 'Set up backups on this server first so you have a recovery key.',
  'offsite-code': 'The one-time code did not match or expired. Ask ARES for a new code.',
  'offsite-conflict': 'This server is already registered at Kenya Lessons. Ask ARES for help.',
  'offsite-config':
    'The server could not save or open the off-site login. Ask your technician for help.',
  'offsite-connection': 'Couldn’t reach kenyalessons.org. Try again when the connection returns.',
  'offsite-quota': 'Kenya Lessons has no room for this copy. Ask ARES for help.',
  'offsite-failed': 'The off-site copy did not finish. Ask your technician to check it.',
  refused: 'The server could not start this backup.',
  busy: 'A backup job is already running.',
  unavailable: 'Could not confirm the off-site backup. Try again in a moment.',
}

type Recent = {
  offsite?: OffsiteBackupStatus
  active?: { offsiteId?: string; progress?: BackupProgress; transfer?: OffsiteTransfer }
  offsiteReply?: { id: string; result: OffsiteJobResult }
}

const day = 86_400_000
function lastCopy(at: string) {
  const date = Date.parse(at)
  const now = new Date()
  const days = Math.floor((now.getTime() - date) / day)
  if (days <= 0) return date >= now.setHours(0, 0, 0, 0) ? 'today' : 'yesterday'
  return `${days} ${days === 1 ? 'day' : 'days'} ago`
}

function transferText({ bytes, sent, bytesPerSecond }: OffsiteTransfer) {
  const minutes =
    bytesPerSecond > 0 ? Math.max(1, Math.ceil((bytes - sent) / bytesPerSecond / 60)) : 0
  return minutes > 0
    ? `${sizeLabel(bytes)}, about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'} left on this connection`
    : sizeLabel(bytes)
}

export function ManageOffsiteBackup() {
  const open = usePanelOpen('system.backups')
  return <OffsiteBackup open={open} />
}

export function OffsiteBackup({ open = true }: { open?: boolean }) {
  const codeId = useId()
  const [showCode, setShowCode] = useState(false)
  const [sending, setSending] = useState(false)
  const [watched, setWatched] = useState<string>()
  const [recent, setRecent] = useState<Recent>()
  const [notice, setNotice] = useState('')
  const [refresh, setRefresh] = useState(0)
  const active = recent?.active?.offsiteId ? recent.active : undefined
  const transfer = active?.transfer
  const status = recent?.offsite
  const enabled = status?.enrolled === true
  const fastPoll = !!active || !!watched
  const busy = sending || fastPoll
  const reply = recent?.offsiteReply
  const finished = watched && reply?.id === watched ? messages[reply.result] : undefined

  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    let timer: number | undefined
    const read = async () => {
      let pollFast = fastPoll
      try {
        const response = await fetch('/api/backup-control/recent', {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(5000)]),
        })
        if (!response.ok) return
        const data: Recent = await response.json()
        if (controller.signal.aborted) return
        setRecent(data)
        pollFast = !!data.active?.offsiteId
        if (watched && !pollFast) {
          setNotice(data.offsiteReply?.id === watched ? messages[data.offsiteReply.result] : '')
          setWatched(undefined)
        }
      } catch {
        // The phone can reconnect while the server continues to copy.
      } finally {
        if (!controller.signal.aborted)
          timer = window.setTimeout(() => void read(), pollFast ? 1000 : 30_000)
      }
    }
    void read()
    return () => {
      controller.abort()
      window.clearTimeout(timer)
    }
  }, [fastPoll, open, refresh, watched])

  async function run(request: OffsiteJobRequest) {
    setSending(true)
    setNotice('')
    try {
      const response = await fetch('/api/backup-control/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(request),
      })
      if (response.status === 409) setNotice(messages.busy)
      else if (response.status === 403) setNotice(messages['offsite-offline'])
      else if (!response.ok) setNotice(messages.unavailable)
      else {
        const { id }: { id: string } = await response.json()
        setWatched(id)
        setShowCode(false)
      }
    } catch {
      setNotice(messages.unavailable)
    } finally {
      setSending(false)
      setRefresh((value) => value + 1)
    }
  }

  function enrol(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const code = String(data.get('code') ?? '').trim()
    event.currentTarget.reset()
    if (!/^[A-Za-z0-9_-]{43}$/.test(code) || code.length !== 43) {
      setNotice(messages['offsite-code'])
      return
    }
    void run({ job: 'offsite-enrol', code })
  }

  return (
    <div className="lp-manage__desc">
      {enabled ? (
        <>
          <p>
            <strong>Off-site backup</strong>
            {status.lastCopy
              ? ` · Last copy ${lastCopy(status.lastCopy)}.`
              : ' · Waiting for the first copy.'}
            {status.lastAttempt?.outcome === 'notConnected' && (
              <> Couldn’t reach kenyalessons.org {lastCopy(status.lastAttempt.at)}.</>
            )}
            {status.lastAttempt?.outcome === 'failure' && <> The last copy did not finish.</>}
          </p>
          <button
            className="btn lp-btn"
            type="button"
            disabled={busy}
            onClick={() => void run({ job: 'offsite-copy' })}
          >
            Back up off-site now
          </button>
        </>
      ) : showCode ? (
        <form onSubmit={enrol}>
          <p>Ask ARES for a one-time code for this server’s Installation ID.</p>
          <label htmlFor={codeId}>One-time code from ARES</label>
          <input
            id={codeId}
            name="code"
            type="password"
            autoComplete="off"
            required
            maxLength={50}
            style={{ display: 'block', width: '100%', maxWidth: '26rem', boxSizing: 'border-box' }}
          />
          <p>The first copy is large. Later copies usually send less.</p>
          <button className="btn lp-btn" type="submit" disabled={busy}>
            Start off-site backup
          </button>
        </form>
      ) : (
        <button
          className="btn lp-btn"
          type="button"
          disabled={busy}
          onClick={() => setShowCode(true)}
          style={{ maxWidth: '100%', whiteSpace: 'normal' }}
        >
          {label}
        </button>
      )}
      {transfer && (
        <p>
          <progress aria-label="Off-site upload" value={transfer.sent} max={transfer.bytes} />{' '}
          {transferText(transfer)}
        </p>
      )}
      {(busy || finished || notice) && (
        <p role="status">
          {busy
            ? active?.progress === 'backup'
              ? 'Making the off-site copy…'
              : 'Connecting to Kenya Lessons…'
            : (finished ?? notice)}
        </p>
      )}
    </div>
  )
}
