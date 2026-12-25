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

export function ListTable<Row>({
  label,
  rows,
  columns,
  rowId,
  rowName,
  disabledReason,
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
  rowName: (row: Row) => string
  /** Why this row cannot be ticked, shown under its title. */
  disabledReason?: (row: Row) => string | undefined
  initialSort?: Sort
  /** Tick boxes, and the action for the ticked rows. */
  selection?: {
    actionLabel: (count: number) => string
    onAction: (rows: Row[]) => void
    /** Progress while an action runs. It replaces the button's label, and nothing can be ticked. */
    busy?: string | null
  }
  /** Buttons at the end of each row. */
  rowActions?: (row: Row) => ReactNode
}) {
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set())
  const [sort, setSort] = useState(initialSort)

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
  const available = sorted.filter((row) => !disabledReason?.(row))
  // Only rows on screen count: a ticked row can leave the table, or become disabled.
  const selected = available.filter((row) => ticked.has(rowId(row)))
  const busy = Boolean(selection?.busy)

  function tick(changed: Row[], checked: boolean) {
    const next = new Set(ticked)
    for (const row of changed) {
      if (checked) next.add(rowId(row))
      else next.delete(rowId(row))
    }
    setTicked(next)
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
                    checked={available.length > 0 && selected.length === available.length}
                    mixed={selected.length > 0 && selected.length < available.length}
                    disabled={busy || available.length === 0}
                    onChange={(checked) => tick(available, checked)}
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
          <tbody>
            {sorted.map((row) => {
              const id = rowId(row)
              const reason = disabledReason?.(row)
              return (
                <tr key={id} className={reason ? 'list-table__row--disabled' : undefined}>
                  {selection && (
                    <td className="list-table__tick">
                      <GridCheck
                        label={`Select ${rowName(row)}`}
                        checked={!reason && ticked.has(id)}
                        disabled={busy || Boolean(reason)}
                        onChange={(checked) => tick([row], checked)}
                      />
                    </td>
                  )}
                  {columns.map((column, index) =>
                    index === 0 ? (
                      <th key={column.label} scope="row" className="list-table__title">
                        {column.render(row)}
                        {reason && <div className="list-table__reason">{reason}</div>}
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
      {selection && selected.length > 0 && (
        <SelectionBar
          summary={`${selected.length} selected`}
          busy={selection.busy}
          actionLabel={selection.actionLabel(selected.length)}
          onClear={() => setTicked(new Set())}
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
  onClear,
  onAction,
}: {
  summary: string
  /** Progress text while an action runs; it replaces `actionLabel`. */
  busy?: string | null
  actionLabel: string
  /** A destructive action gets the danger colour. */
  danger?: boolean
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
        disabled={locked}
        onClick={onAction}
      >
        {busy || actionLabel}
      </button>
    </div>
  )
}
