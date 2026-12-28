import Link from 'next/link'
import React from 'react'

import type { BackupStatement, BackupStatus } from '../../lib/backupStatus'
import { TechnicianGuideLink } from '../Guide/TechnicianGuideLink'
import { MoveOldBackups } from './MoveOldBackups'
import { StatusTable, type StatusTone } from './StatusTable'

/**
 * ⚑ THE FOUR STATES BECOME FOUR TONES IN ONE PLACE. `unknown` is "the records cannot say yet", which is
 * not a fault, so it is muted rather than danger: the Installation status panel makes the opposite
 * call for its own `unknown`, and that is why the mapping is per panel, not shared.
 */
const TONE: Record<BackupStatement['state'], StatusTone> = {
  ok: 'ok',
  attention: 'warning',
  failed: 'danger',
  unknown: 'muted',
}

/**
 * Manage → Backups (design A5). Factual statements, each with its own state, then what a
 * restore means, then the details an operator needs. Server-rendered; the only client code is the
 * local-time formatter and Move old backups aside.
 *
 * ⚑ REPORTED, NOT CONTROLLED (DECISIONS 2026-10-04): no button here starts a backup or a restore. The one
 * button, where the server allows browser backup jobs (`canMoveOld`), clears a refused place (#1384).
 */
export function BackupStatusPanel({
  status,
  canMoveOld = false,
}: {
  status: BackupStatus
  canMoveOld?: boolean
}) {
  return (
    <>
      <StatusTable
        label="Backup statements"
        rows={status.statements.map((s) => ({
          key: s.key,
          item: s.label,
          tone: TONE[s.state],
          value: s.value,
          detail: s.detail,
          action: canMoveOld && s.moveOld && <MoveOldBackups place={s.moveOld} />,
        }))}
      />
      <div className="lp-manage__desc lp-manage__restore-note">
        <p>
          <strong>If you ever need to restore</strong>
        </p>
        <p>
          ⚠ Restoring replaces this server’s data with the backup’s. Work saved after the backup is
          lost. The current data is kept aside until someone removes it.
        </p>
        <p>
          Recovery is done on the server by the person recorded above, with the private key — never
          from this page. Instructions:{' '}
          <Link href="/guide?open=manage&at=manage.backups">Guide → Backups and recovery</Link>, and
          for the technician, <TechnicianGuideLink section="recover-lost-data" />.
        </p>
      </div>
      <details className="lp-manage__technical">
        <summary>Technical details (for the server operator)</summary>
        <dl>
          {status.technical.map((row) => (
            <React.Fragment key={row.label}>
              <dt>{row.label}</dt>
              <dd>{row.value}</dd>
            </React.Fragment>
          ))}
        </dl>
      </details>
    </>
  )
}
