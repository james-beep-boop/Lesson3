'use client'

/**
 * The shared list table (issue 1143): sortable columns, a tick box per row, and a bar under the table
 * with one action for the ticked rows. On a phone there is no header row: each row shows its tick box,
 * its title, then the other columns on a second line (`.list-table`, app-manage.scss).
 */
import { useState, type ReactNode } from 'react'

import { GridCheck } from './TeachingGrid'

export type ListColumn<Row> = {
  /** The heading, and the key for sorting. */
  label: string
  render: (row: Row) => ReactNode
  /** Makes the column sortable. */
  sortBy?: (row: Row) => string | number
}

type Sort = { label: string; descending: boolean }

type Selection<Row> = {
  /** Progress while an action runs. Nothing can be ticked. */
  busy?: string | null
} & (
  | { actionLabel: (count: number) => string; onAction: (rows: Row[]) => void }
  | { ticked: ReadonlySet<string>; onChange: (ticked: ReadonlySet<string>) => void }
)

export function ListTable<Row>({
  label,
  rows,
  columns,
  rowId,
  rowName = rowId,
  muted = false,
  initialSort,
  selection,
  rowActions,
}: {
  /** Names the table for screen readers. */
  label: string
  rows: Row[]
  /** The first column is the title. */
  columns: ListColumn<Row>[]
  rowId: (row: Row) => string
  /** Tells one row's tick box from another's. */
  rowName?: (row: Row) => string
  muted?: boolean
  initialSort?: Sort
  /** Own the selection in this table or take it from a parent sharing it across tables. */
  selection?: Selection<Row>
  /** Buttons at the end of each row. */
  rowActions?: (row: Row) => ReactNode
}) {
  const [localTicked, setLocalTicked] = useState<ReadonlySet<string>>(new Set())
  const [sort, setSort] = useState(initialSort)
  const controlled = selection && 'ticked' in selection ? selection : undefined
  const ticked = controlled?.ticked ?? localTicked

  const sortBy = columns.find((column) => column.label === sort?.label)?.sortBy
  const sorted = sortBy
    ? [...rows].sort((a, b) => {
        const [x, y] = [sortBy(a), sortBy(b)]
        const order =
          typeof x === 'number' && typeof y === 'number'
            ? x - y
            : String(x).localeCompare(String(y), 'en', { numeric: true })
        return sort?.descending ? -order : order
      })
    : rows
  // Only rows on screen count: a ticked row can leave the table.
  const selected = sorted.filter((row) => ticked.has(rowId(row)))
  const busy = Boolean(selection?.busy)

  function tick(changed: Row[], checked: boolean) {
    const next = new Set(ticked)
    for (const row of changed) {
      if (checked) next.add(rowId(row))
      else next.delete(rowId(row))
    }
    if (controlled) controlled.onChange(next)
    else setLocalTicked(next)
  }

  return (
    <>
      <div className="list-table__scroll">
        <table className="list-table" aria-label={label}>
          <thead>
            <tr>
              {selection && (
                <th scope="col" className="list-table__tick">
                  <GridCheck
                    label={`Select all: ${label}`}
                    checked={sorted.length > 0 && selected.length === sorted.length}
                    mixed={selected.length > 0 && selected.length < sorted.length}
                    disabled={busy || sorted.length === 0}
                    onChange={(checked) => tick(sorted, checked)}
                  />
                </th>
              )}
              {columns.map((column) => {
                const active = sort?.label === column.label
                return (
                  <th
                    key={column.label}
                    scope="col"
                    aria-sort={active ? (sort.descending ? 'descending' : 'ascending') : undefined}
                  >
                    {column.sortBy ? (
                      <button
                        type="button"
                        className="list-table__sort"
                        onClick={() =>
                          setSort({ label: column.label, descending: active && !sort.descending })
                        }
                      >
                        {column.label}
                        <span aria-hidden="true">
                          {active ? (sort.descending ? ' ▼' : ' ▲') : ''}
                        </span>
                      </button>
                    ) : (
                      column.label
                    )}
                  </th>
                )
              })}
              {rowActions && (
                <th scope="col">
                  <span className="visually-hidden">Actions</span>
                </th>
              )}
            </tr>
          </thead>
          <tbody className={muted ? 'list-table__muted' : undefined}>
            {sorted.map((row) => {
              const id = rowId(row)
              return (
                <tr key={id}>
                  {selection && (
                    <td className="list-table__tick">
                      <GridCheck
                        label={`Select ${rowName(row)}`}
                        checked={ticked.has(id)}
                        disabled={busy}
                        onChange={(checked) => tick([row], checked)}
                      />
                    </td>
                  )}
                  {columns.map((column, index) =>
                    index === 0 ? (
                      <th key={column.label} scope="row" className="list-table__title">
                        {column.render(row)}
                      </th>
                    ) : (
                      <td key={column.label} className="list-table__detail">
                        {column.render(row)}
                      </td>
                    ),
                  )}
                  {rowActions && (
                    <td className="list-table__actions">
                      <div>{rowActions(row)}</div>
                    </td>
                  )}
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
      {selection && 'onAction' in selection && selected.length > 0 && (
        <SelectionBar
          summary={`${selected.length} selected`}
          busy={selection.busy}
          actionLabel={selection.actionLabel(selected.length)}
          onClear={() => setLocalTicked(new Set())}
          onAction={() => selection.onAction(selected)}
        />
      )}
    </>
  )
}

/**
 * The bar under a list while rows are ticked: a summary, Clear, and one action. Shared by `ListTable`
 * and the Manage delete panel (issue 1144), whose tree is not a table but selects the same way.
 * `busy` replaces the action's label and locks both buttons while an action runs.
 */
export function SelectionBar({
  summary,
  busy,
  actionLabel,
  danger = false,
  disabled = false,
  onClear,
  onAction,
}: {
  summary: string
  /** Progress text while an action runs; it replaces `actionLabel`. */
  busy?: string | null
  actionLabel: string
  /** A destructive action gets the danger colour. */
  danger?: boolean
  disabled?: boolean
  onClear: () => void
  onAction: () => void
}) {
  const locked = Boolean(busy)
  return (
    <div className="list-table__bar">
      <span role="status" className="list-table__count">
        {summary}
      </span>
      <button type="button" className="btn btn--quiet" disabled={locked} onClick={onClear}>
        Clear
      </button>
      <button
        type="button"
        className={danger ? 'btn btn--danger' : 'btn btn--primary'}
        disabled={locked || disabled}
        onClick={onAction}
      >
        {busy || actionLabel}
      </button>
    </div>
  )
}
