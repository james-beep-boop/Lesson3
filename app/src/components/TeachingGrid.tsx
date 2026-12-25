'use client'

import { Fragment, type ReactNode } from 'react'
import { listGrades, type GridCell, type GridColumn, type GridRow } from '@/lib/teachingGrid'

export function GridCheck({
  label,
  checked,
  mixed = false,
  disabled,
  onChange,
}: {
  label: string
  checked: boolean
  mixed?: boolean
  disabled?: boolean
  onChange: (checked: boolean) => void
}) {
  return (
    <label className="teaching-grid__check">
      <input
        type="checkbox"
        aria-label={label}
        checked={checked}
        disabled={disabled}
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
          columns.filter(({ comingLater }) => !comingLater).map(({ grade }) => cells[grade]),
        )
      }
      renderCell={({ name, cells }, grade) => {
        const cell = cells[grade]
        return cell ? (
          <GridCheck
            label={`${name}, Grade ${grade}`}
            checked={selected.has(cell.id)}
            onChange={(checked) => toggle([cell.id], checked)}
          />
        ) : null
      }}
    />
  )
}

type RenderCell = (row: GridRow, grade: number) => ReactNode

export function TeachingGridTable({
  rows,
  columns,
  label,
  className = '',
  columnControl,
  rowControl,
  renderCell,
  renderReadOnlyCell,
  readOnly,
  renderSubject,
  renderRowAction,
  renderRowDetails,
}: {
  rows: GridRow[]
  columns: GridColumn[]
  label: string
  className?: string
  columnControl?: (grade: number) => ReactNode
  rowControl?: (row: GridRow) => ReactNode
  renderCell: RenderCell
  renderReadOnlyCell?: RenderCell
  readOnly?: boolean | 'phone'
  renderSubject?: (row: GridRow) => ReactNode
  renderRowAction?: (row: GridRow) => ReactNode
  renderRowDetails?: (row: GridRow) => ReactNode
}) {
  const phoneReadOnly = readOnly === 'phone'
  const desktopReadOnly = readOnly === true
  const actions = desktopReadOnly ? undefined : renderRowAction
  const desktopOnly = phoneReadOnly ? 'computer-only' : undefined
  const hiddenGrades = columns.filter(({ comingLater }) => comingLater).map(({ grade }) => grade)
  const phoneGradeCount = columns.length - hiddenGrades.length
  const headerRows = columns.length ? 2 : 1

  return (
    <div>
      <div className="teaching-grid__scroll">
        <table className={`teaching-grid ${className}`.trim()} aria-label={label}>
          <thead>
            <tr>
              <th scope="col" rowSpan={headerRows} className="teaching-grid__subject-heading">
                Subject
              </th>
              {columns.length > 0 && (
                <th
                  scope="col"
                  colSpan={columns.length}
                  className={hiddenGrades.length ? 'computer-only' : undefined}
                >
                  Grade
                </th>
              )}
              {hiddenGrades.length > 0 && phoneGradeCount > 0 && (
                <th scope="col" colSpan={phoneGradeCount} className="phone-only">
                  Grade
                </th>
              )}
              {actions && <td className={desktopOnly} rowSpan={headerRows} />}
            </tr>
            {columns.length > 0 && (
              <tr className={phoneGradeCount ? undefined : 'computer-only'}>
                {columns.map(({ grade, comingLater }) => (
                  <th
                    key={grade}
                    scope="col"
                    className={`teaching-grid__grade${comingLater ? ' teaching-grid__later' : ''}`}
                  >
                    {!readOnly && !comingLater && columnControl?.(grade)}
                    {grade}
                  </th>
                ))}
              </tr>
            )}
          </thead>
          <tbody>
            {rows.map((row) => {
              const subject = !desktopReadOnly && renderSubject?.(row)
              const details = !desktopReadOnly && renderRowDetails?.(row)
              return (
                <Fragment key={row.id}>
                  <tr>
                    <th scope="row">
                      <div className="teaching-grid__subject">
                        {!readOnly && rowControl?.(row)}
                        {subject && <div className={desktopOnly}>{subject}</div>}
                        {(!subject || phoneReadOnly) && (
                          <span className={subject ? 'phone-only' : undefined}>{row.name}</span>
                        )}
                      </div>
                    </th>
                    {columns.map(({ grade, comingLater }) => {
                      const cell = desktopReadOnly ? null : renderCell(row, grade)
                      const text = readOnly ? renderReadOnlyCell?.(row, grade) : null
                      return (
                        <td
                          key={grade}
                          className={
                            comingLater
                              ? 'teaching-grid__later'
                              : cell == null && text == null
                                ? 'teaching-grid__muted'
                                : undefined
                          }
                        >
                          {!desktopReadOnly && <span className={desktopOnly}>{cell ?? '–'}</span>}
                          {readOnly && (
                            <span className={phoneReadOnly ? 'phone-only' : undefined}>
                              {text ?? '–'}
                            </span>
                          )}
                        </td>
                      )
                    })}
                    {actions && <td className={desktopOnly}>{actions(row)}</td>}
                  </tr>
                  {details && (
                    <tr className={desktopOnly}>
                      <td colSpan={1 + columns.length + Number(Boolean(actions))}>{details}</td>
                    </tr>
                  )}
                </Fragment>
              )
            })}
          </tbody>
        </table>
      </div>
      {hiddenGrades.length > 0 && (
        <p className="teaching-grid__hidden-note phone-only">
          {listGrades(hiddenGrades)} {hiddenGrades.length === 1 ? 'is' : 'are'} hidden here until{' '}
          {hiddenGrades.length === 1 ? 'its' : 'their'} lesson plans arrive.
        </p>
      )}
    </div>
  )
}
