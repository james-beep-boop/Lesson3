import React from 'react'

/**
 * The guide's role labels (issue 742). Four kinds, and these exact words: the three account types,
 * with editing access shown as what it is — something a Teacher holds for a subject and grade, never a
 * fourth type (CLAUDE.md). The order here is the order they appear in.
 */
export const ROLE_CHIPS = {
  all: 'Everyone',
  edit: 'Editing access',
  sga: 'Subject-grade admin',
  site: 'Site admin',
} as const

export type RoleChipKind = keyof typeof ROLE_CHIPS

const ORDER = Object.keys(ROLE_CHIPS) as RoleChipKind[]

export function RoleChip({ kind }: { kind: RoleChipKind }) {
  return <span className={`guide-chip guide-chip--${kind}`}>{ROLE_CHIPS[kind]}</span>
}

/**
 * A task's labels. `inline` is the copy beside a section heading, shown on wide screens only and
 * hidden from assistive technology so the heading's button keeps its short name; the same section's
 * tasks each carry their own, readable labels.
 */
export default function RoleChips({
  who,
  inline = false,
}: {
  who: readonly RoleChipKind[]
  inline?: boolean
}) {
  const kinds = ORDER.filter((kind) => who.includes(kind))
  if (!kinds.length) return null
  return inline ? (
    <span className="guide-chips-inline" aria-hidden="true">
      {kinds.map((kind) => (
        <RoleChip key={kind} kind={kind} />
      ))}
    </span>
  ) : (
    <p className="guide-who">
      <span className="visually-hidden">Who: </span>
      {kinds.map((kind) => (
        <RoleChip key={kind} kind={kind} />
      ))}
    </p>
  )
}
