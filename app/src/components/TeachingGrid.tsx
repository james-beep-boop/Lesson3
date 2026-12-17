'use client'

import type { ReactNode } from 'react'
import type { GridCell, GridColumn, GridRow } from '@/lib/teachingGrid'

function GridCheck({
  label,
  checked,
  mixed = false,
  onChange,
}: {
  label: string
  checked: boolean
  mixed?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="teaching-grid__check">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        ref={(input) => {
          if (input) input.indeterminate = mixed
        }}
        onChange={(event) => onChange(event.target.checked)}
      />
    </label>
  )
}

export function TeachingGrid({
  rows,
  columns,
  selected,
  toggle,
  bulk = false,
  label = bulk ? 'Editing access requests' : 'What you teach',
}: {
  rows: GridRow[]
  columns: GridColumn[]
  selected: ReadonlySet<number>
  toggle: (ids: number[], checked: boolean) => void
  bulk?: boolean
  label?: string
}) {
  function bulkCheck(label: string, cells: (GridCell | undefined)[]) {
    const ids = cells.flatMap((cell) => (cell ? [cell.id] : []))
    if (!ids.length) return null
    const count = ids.filter((id) => selected.has(id)).length
    return (
      <GridCheck
        label={label}
        checked={count === ids.length}
        mixed={count > 0 && count < ids.length}
        onChange={(checked) => toggle(ids, checked)}
      />
    )
  }

  return (
    <TeachingGridTable
      rows={rows}
      columns={columns}
      label={label}
      columnControl={(grade) =>
        bulk &&
        bulkCheck(
          `Select all Grade ${grade} requests`,
          rows.map((row) => row.cells[grade]),
        )
      }
      rowControl={({ name, cells }) =>
        bulk &&
        bulkCheck(
          `Select all ${name} requests`,
          columns.map(({ grade }) => cells[grade]),
        )
      }
      renderCell={(cell, grade, name) => (
        <GridCheck
          label={`${name}, Grade ${grade}`}
          checked={selected.has(cell.id)}
          onChange={(checked) => toggle([cell.id], checked)}
        />
      )}
    />
  )
}

export function TeachingGridTable({
  rows,
  columns,
  label,
  className = 'teaching-grid',
  columnControl,
  rowControl,
  renderCell,
}: {
  rows: GridRow[]
  columns: GridColumn[]
  label: string
  className?: string
  columnControl?: (grade: number) => ReactNode
  rowControl?: (row: GridRow) => ReactNode
  renderCell: (cell: GridCell, grade: number, subject: string) => ReactNode
}) {
  return (
    <div className="teaching-grid__scroll">
      <table
        className={className}
        style={columns.length > 3 ? { minWidth: 100 + 48 * columns.length } : undefined}
        aria-label={label}
      >
        <thead>
          <tr>
            <th scope="col">Subject</th>
            {columns.map(({ grade, comingLater }) => (
              <th
                key={grade}
                scope="col"
                className={comingLater ? 'teaching-grid__muted' : undefined}
              >
                {columnControl?.(grade)}
                Grade {grade}
                {comingLater && <small>Coming later</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.id}>
              <th scope="row">
                <div className="teaching-grid__subject">
                  {rowControl?.(row)}
                  <span>{row.name}</span>
                </div>
              </th>
              {columns.map(({ grade, comingLater }) => {
                const cell = row.cells[grade]
                const enabled = cell && !comingLater
                return (
                  <td className={enabled ? undefined : 'teaching-grid__muted'} key={grade}>
                    {enabled ? renderCell(cell, grade, row.name) : <span>—</span>}
                  </td>
                )
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
