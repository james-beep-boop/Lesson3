import React from 'react'

import type { Text } from '../../lib/backupStatus'
import { TimedText } from './LocalTime'

/**
 * The status table shared by Manage → Installation status and Manage → Backups (issue 1146): Item ·
 * Status. The status is a coloured dot and its text; the explanation is folded under "More".
 *
 * ⚑ SERVER-RENDERED, NO CLIENT JS. Plain markup and one `<details>` per row, so it works before
 * hydration and ships nothing to the browser. It is not `ListTable`, which sorts and ticks and is a
 * client component; this table has neither.
 *
 * ⚑ `data-status` HOLDS A TONE, NOT A PANEL STATE. Each panel maps its own states to one of these four
 * tones in one place (`SystemFactsPanel`, `BackupStatusPanel`), so the colours are decided here once.
 * The Backups panel's states were once kept under `data-state` so they could not be confused with the
 * facts' `data-status` (DECISIONS 2026-10-21); a tone cannot be confused with a state, so that is no
 * longer needed.
 */
export type StatusTone = 'danger' | 'warning' | 'ok' | 'muted'

export interface StatusRow {
  key: string
  item: string
  tone: StatusTone
  /** The status text beside the dot. Timestamps in it show in the viewer's local time. */
  value: string | Text
  /** Under "More", first: what this is, in plain words. */
  description?: string
  /** Under "More", second: the server setting that controls it, as "Server setting: NAME". */
  setting?: string
  /** Under "More", last: the state-specific note. Timestamps show in local time. */
  detail?: string | Text
  /** A button for this row, under the status text. */
  action?: React.ReactNode
}

/** Problems first: danger, then warning. Everything else keeps its order. */
const RANK: Record<StatusTone, number> = { danger: 0, warning: 1, ok: 2, muted: 2 }

export function StatusTable({
  label,
  rows,
  problemsFirst = false,
}: {
  /** Names the table for screen readers. */
  label: string
  rows: StatusRow[]
  /** Sorts danger, then warning, then the rest. The sort is stable, so the rest keep their order. */
  problemsFirst?: boolean
}) {
  const shown = problemsFirst ? [...rows].sort((a, b) => RANK[a.tone] - RANK[b.tone]) : rows
  return (
    <table className="status-table" aria-label={label}>
      <thead>
        <tr>
          <th scope="col">Item</th>
          <th scope="col">Status</th>
        </tr>
      </thead>
      <tbody>
        {shown.map((row) => (
          <tr key={row.key} data-row={row.key}>
            <th scope="row" className="status-table__item">
              {row.item}
            </th>
            <td className="status-table__status">
              <span className="status-table__value" data-status={row.tone}>
                <span>
                  <TimedText text={row.value} />
                </span>
              </span>
              {row.action}
              {(row.description || row.setting || row.detail) && (
                <details className="status-table__more">
                  <summary>More</summary>
                  {row.description && (
                    <p className="status-table__description">{row.description}</p>
                  )}
                  {row.setting && (
                    <p className="status-table__setting">Server setting: {row.setting}</p>
                  )}
                  {row.detail && (
                    <p className="status-table__detail">
                      <TimedText text={row.detail} />
                    </p>
                  )}
                </details>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  )
}
