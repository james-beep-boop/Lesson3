'use client'

import React, { useId, useState } from 'react'

import { CURATION_APPROVAL_LABEL, CURATION_DECISION_MAX_LENGTH } from '../lib/curationApproval'
import { CLASSROOM_APP_NAME } from '../lib/productName'
import type { VersionSeries } from '../lib/versionSeries'
import { caughtErrorMessage, responseErrorMessage } from '../lib/wireError'
import Modal from './Modal'

const MARK_OFFICIAL_FAILED = "Couldn't mark this version Official. Please try again."
const CURATION_FAILED = "Couldn't save the curation approval. Please try again."

export function useMakeOfficial({
  series,
  versionId,
  canApprove = false,
  imported = false,
  approved = false,
  showClassroomNotice = false,
  onDone,
}: {
  series: VersionSeries
  versionId: number | string
  canApprove?: boolean
  imported?: boolean
  approved?: boolean
  showClassroomNotice?: boolean
  onDone: (promoted: boolean) => void
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'promote' | 'add' | null>(null)
  const [ticked, setTicked] = useState(false)
  const [decision, setDecision] = useState('')
  const helpId = useId()
  const offerTick = canApprove && !imported && !approved
  const classroomNotice = showClassroomNotice && !imported && !approved

  async function submit(promoting: boolean, approval?: boolean) {
    const fallback = promoting ? MARK_OFFICIAL_FAILED : CURATION_FAILED
    setBusy(true)
    setError(null)
    try {
      const action = promoting ? 'make-official' : 'curation-approval'
      const res = await fetch(`/api/${series.versions}/${versionId}/${action}`, {
        method: 'POST',
        credentials: 'same-origin',
        ...(approval === undefined
          ? {}
          : {
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({ approvedByCuration: approval, decision }),
            }),
      })
      if (!res.ok) throw new Error(await responseErrorMessage(res, fallback))
      setDialog(null)
      onDone(promoting)
    } catch (e) {
      setError(caughtErrorMessage(e, fallback))
    } finally {
      setBusy(false)
    }
  }

  function open(mode: 'promote' | 'add') {
    setTicked(false)
    setDecision('')
    setError(null)
    setDialog(mode)
  }

  async function makeOfficial() {
    if (offerTick || classroomNotice) {
      open('promote')
    } else if (window.confirm('Make this the Official version?')) {
      await submit(true)
    }
  }

  async function changeApproval() {
    if (!canApprove) return
    if (!approved) {
      open('add')
    } else if (window.confirm('Remove the curation approval from this version?')) {
      await submit(false, false)
    }
  }

  const promoting = dialog === 'promote'
  const addingApproval = dialog === 'add' || (offerTick && ticked)
  const confirmation = dialog && (
    <Modal
      title={promoting ? 'Make this the Official version?' : 'Add curation approval'}
      onClose={() => !busy && setDialog(null)}
    >
      {promoting && offerTick && (
        <label>
          <input
            type="checkbox"
            checked={ticked}
            onChange={(event) => setTicked(event.target.checked)}
            aria-describedby={helpId}
            disabled={busy}
          />{' '}
          {CURATION_APPROVAL_LABEL}
        </label>
      )}
      {(!promoting || offerTick) && (
        <p className="modal__body" id={helpId}>
          {promoting ? 'Tick this only if' : 'Add this mark only if'} SeaVuria&apos;s curation
          committee has approved this version. {CLASSROOM_APP_NAME} can then show it.
        </p>
      )}
      {promoting && classroomNotice && (
        <p className="modal__body">
          {CLASSROOM_APP_NAME} shows this version only after a Site administrator marks it as
          approved by the curation committee.
        </p>
      )}
      {addingApproval && (
        <label className="modal__field">
          Decision date or number
          <input
            type="text"
            maxLength={CURATION_DECISION_MAX_LENGTH}
            value={decision}
            onChange={(event) => setDecision(event.target.value)}
            disabled={busy}
          />
        </label>
      )}
      {error && (
        <p className="modal__error" role="alert">
          {error}
        </p>
      )}
      <div className="modal__actions">
        <button type="button" className="btn" disabled={busy} onClick={() => setDialog(null)}>
          Cancel
        </button>
        <button
          type="button"
          className="btn btn--primary"
          disabled={busy}
          onClick={() => void submit(promoting, addingApproval ? true : undefined)}
        >
          {promoting ? 'Make Official' : 'Add curation approval'}
        </button>
      </div>
    </Modal>
  )

  return { busy, error: dialog ? null : error, makeOfficial, changeApproval, confirmation }
}
