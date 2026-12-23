import React from 'react'

import type { FactStatus, SystemFact } from '../../lib/systemFacts'
import { StatusTable, type StatusTone } from './StatusTable'

/**
 * `unknown` means we asked and could not tell, and for the PDF engine that means exports are failing
 * right now, so it is the danger tone. `attention` is configured in a way that is wrong, or a limit
 * reached: something to fix, the warning tone. `off` is deliberately not set up, never a fault.
 */
const TONE: Record<FactStatus, StatusTone> = {
  unknown: 'danger',
  attention: 'warning',
  ok: 'ok',
  off: 'muted',
}

/**
 * Manage → System → Deployment: the read-only half, as a status table (issue 1146).
 *
 * ⚑ REPORTED, NOT CONTROLLED, AND IT MUST LOOK LIKE IT. Most rows are decided at boot; backup success
 * is host-recorded operational state. Each names the environment variable that controls the underlying
 * capability or destination. No control renders here — not a disabled one either, since a disabled
 * switch still invites the click.
 *
 * ⚑ NO CLIENT COMPONENT. There is nothing interactive, so this stays server-rendered: facts are
 * collected per request by `lib/systemFacts.ts` from environment, probes and the host's read-only backup
 * record. Shipping a client bundle to display these strings would be the wrong trade. The one
 * exception is a time in a detail (the Email row's last failure), shown in the viewer's local time by
 * the same small formatter the Backups panel uses.
 *
 * ⚑ PROBLEMS FIRST. A Site Administrator looking for what is wrong should not have to read past the
 * healthy rows. Danger, then warning, then the rest in today's order (`StatusTable`).
 *
 * ⚑ THE TECHNICIAN'S IDENTIFIERS FOLD AWAY. Installation ID and the other facts only a technician needs
 * are passed as `children` and shown under one collapsed "Technical details (for the technician)".
 *
 * Presentational only — it receives facts and renders them, so the probing (which does I/O and a
 * network call) is testable without React and this is testable without a database.
 */
export function SystemFactsPanel({
  facts,
  children,
}: {
  facts: SystemFact[]
  /** Technician-only facts, shown under "Technical details (for the technician)". */
  children?: React.ReactNode
}) {
  return (
    <>
      {/* ⚑ THE TABLE'S CLASSES ARE `status-table__*`, not borrowed from another panel. An earlier version
          shared `__who-email` with the Roles & Access panel and a page-wide test locator matched that
          panel's hidden email span instead. Keep this panel's hooks its own. */}
      <StatusTable
        label="Installation status"
        problemsFirst
        rows={facts.map((fact) => ({
          key: fact.key,
          item: fact.label,
          tone: TONE[fact.status],
          value: fact.value,
          // ⚑ PLAIN ENGLISH FIRST, then the machinery. The reading order is label → what it does →
          // which setting controls it → the state-specific note, because an administrator who does not
          // recognise the label needs the sentence before the variable name is of any use to them.
          description: fact.description,
          // ⚑ LABELLED "Server setting", because a bare `SMTP_HOST` under a sentence reads as noise to the
          // administrator and as a mystery to everyone else. It stays because it is the only thing that
          // tells whoever DOES edit the configuration where to go.
          setting: fact.envVar,
          detail: fact.detail,
        }))}
      />
      {children && (
        <details className="status-facts__technical">
          <summary>Technical details (for the technician)</summary>
          {children}
        </details>
      )}
    </>
  )
}
