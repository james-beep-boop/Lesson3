'use client'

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
}: {
  rows: GridRow[]
  columns: GridColumn[]
  selected: ReadonlySet<number>
  toggle: (ids: number[], checked: boolean) => void
  bulk?: boolean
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
    <div className="teaching-grid__scroll">
      <table
        className="teaching-grid"
        style={columns.length > 3 ? { minWidth: 100 + 48 * columns.length } : undefined}
        aria-label={bulk ? 'Editing access requests' : 'What you teach'}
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
                {bulk &&
                  bulkCheck(
                    `Select all Grade ${grade} requests`,
                    rows.map((row) => row.cells[grade]),
                  )}
                Grade {grade}
                {comingLater && <small>Coming later</small>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ id, name, cells }) => (
            <tr key={id}>
              <th scope="row">
                <div className="teaching-grid__subject">
                  {bulk &&
                    bulkCheck(
                      `Select all ${name} requests`,
                      columns.map(({ grade }) => cells[grade]),
                    )}
                  <span>{name}</span>
                </div>
              </th>
              {columns.map(({ grade, comingLater }) => {
                const cell = cells[grade]
                const enabled = cell?.state === 'available' && !comingLater
                return (
                  <td className={enabled ? undefined : 'teaching-grid__muted'} key={grade}>
                    {enabled ? (
                      <GridCheck
                        label={`${name}, Grade ${grade}`}
                        checked={selected.has(cell.id)}
                        onChange={(checked) => toggle([cell.id], checked)}
                      />
                    ) : (
                      <span>
                        {cell?.state === 'pending'
                          ? 'Pending'
                          : cell?.state === 'granted'
                            ? 'Can edit'
                            : '—'}
                      </span>
                    )}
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
