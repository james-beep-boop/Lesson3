import React from 'react'

import type { SystemFact } from '../../lib/systemFacts'
import { TimedText } from './LocalTime'

/**
 * Manage → System → Deployment: the read-only half.
 *
 * ⚑ REPORTED, NOT CONTROLLED, AND IT MUST LOOK LIKE IT. Most rows are decided at boot; backup success
 * is host-recorded operational state. Each names the environment variable that controls the underlying
 * capability or destination. No control renders here — not a disabled one either, since a disabled
 * switch still invites the click.
 *
 * ⚑ NO CLIENT COMPONENT. There is nothing interactive, so this stays a server-rendered list: facts are
 * collected per request by `lib/systemFacts.ts` from environment, probes and the host's read-only backup
 * record. Shipping a client bundle to display these strings would be the wrong trade. The one
 * exception is a time in a detail (the Email row's last failure), shown in the viewer's local time by
 * the same small formatter the Backups panel uses.
 *
 * Presentational only — it receives facts and renders them, so the probing (which does I/O and a
 * network call) is testable without React and this is testable without a database.
 */
export function SystemFactsPanel({ facts }: { facts: SystemFact[] }) {
  return (
    <ul className="lp-manage__list">
      {facts.map((fact) => (
        <li key={fact.key} className="lp-manage__row lp-manage__row--tight lp-manage__row--fact">
          <span className="lp-manage__who">
            {fact.label}
            {/* The env var travels with the value, because "email: not configured" without
                "SMTP_HOST" is a dead end for whoever has to fix it.

                ⚑ ITS OWN CLASS, not the borrowed `__who-email`. Two reasons, and the second cost a red
                gate: an env var is not a person's address, so the stylesheet's own description of
                `__who-email` ("the secondary identifier under a NAME") did not describe this; and
                sharing the class made a page-wide test locator resolve to the Roles & Access panel's
                email span — hidden inside a collapsed box — instead of this one. */}
            {/* ⚑ PLAIN ENGLISH FIRST, then the machinery. The reading order is label → what it does
                → which setting controls it → the state-specific note, because an administrator who
                does not recognise the label needs the sentence before the variable name is of any
                use to them. */}
            {fact.description && (
              <span className="lp-manage__fact-description">{fact.description}</span>
            )}
            {/* ⚑ LABELLED "Server setting", because a bare `SMTP_HOST` under a sentence reads as
                noise to the administrator and as a mystery to everyone else. It stays on screen
                because it is the only thing that tells whoever DOES edit the configuration where to
                go — the intro now introduces it rather than leaving it unexplained. */}
            {fact.envVar && (
              <span className="lp-manage__fact-env">Server setting: {fact.envVar}</span>
            )}
            {fact.detail && (
              <span className="lp-manage__fact-detail">
                <TimedText text={fact.detail} />
              </span>
            )}
          </span>
          {/* `data-status` rather than three class names: the three states are one axis, and the
              stylesheet can then key off it without this component knowing the colours. */}
          <span className="lp-manage__fact-value" data-status={fact.status}>
            {fact.value}
          </span>
        </li>
      ))}
    </ul>
  )
}
