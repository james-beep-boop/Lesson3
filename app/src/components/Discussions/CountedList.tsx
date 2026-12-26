import React from 'react'
import Link from 'next/link'
import type { Payload } from 'payload'

import type { User } from '@/payload-types'

/**
 * What the Most discussed and Most edited pages share: a filter form, order links and a table. Plain
 * server renders: the filters are a GET form and the rest are links, so the URL is the whole state.
 */
interface Choice {
  value: string | number
  label: string
}

/** The subject and grade filters' choices, as the reader. */
export async function readFilterChoices(
  payload: Payload,
  user: User,
): Promise<{ subjects: Choice[]; grades: number[] }> {
  const read = { overrideAccess: false, user, pagination: false } as const
  const [plans, subjects] = await Promise.all([
    // Only grades with a published plan: one with an Official version, as in the library.
    payload.find({
      collection: 'lesson-plans',
      where: { officialVersion: { exists: true } },
      depth: 1, // the subject-grade
      select: { subjectGrade: true },
      ...read,
    }),
    payload.find({
      collection: 'subjects',
      select: { name: true },
      sort: 'name',
      depth: 0,
      ...read,
    }),
  ])
  const grades = plans.docs.flatMap(({ subjectGrade: at }) =>
    typeof at === 'object' && at ? [at.grade] : [],
  )
  return {
    subjects: subjects.docs.map(({ id, name }) => ({ value: id, label: name })),
    grades: [...new Set(grades)].sort((a, b) => a - b),
  }
}

/** `view` without a grade that is not in the list (an old link): the list then shows "All grades". */
export const withListedGrade = <T extends { grade: number | null }>(
  view: T,
  grades: number[],
): T => ({ ...view, grade: view.grade != null && grades.includes(view.grade) ? view.grade : null })

interface Filter {
  name: string
  label: string
  value: string | number | null
  /** The choice that does not filter. */
  any?: string
  options: readonly Choice[]
}

/** The Subject and Grade filters, the same on both pages. */
export const subjectAndGrade = (
  view: { subject: number | null; grade: number | null },
  { subjects, grades }: { subjects: Choice[]; grades: number[] },
): Filter[] => [
  {
    name: 'subject',
    label: 'Subject',
    value: view.subject,
    any: 'All subjects',
    options: subjects,
  },
  {
    name: 'grade',
    label: 'Grade',
    value: view.grade,
    any: 'All grades',
    options: grades.map((grade) => ({ value: grade, label: `Grade ${grade}` })),
  },
]

export function Filters({ path, by, filters }: { path: string; by: string; filters: Filter[] }) {
  return (
    <form className="disc-filters" action={path} method="get">
      <input type="hidden" name="by" value={by} />
      {filters.map(({ name, label, value, any, options }) => (
        // Not `FormField`: it is a client component that takes a function, and a server page cannot
        // pass one.
        <div key={name} className="form-field">
          <label htmlFor={`disc-filter-${name}`}>{label}</label>
          {/* Keyed by its value: a followed link must reset what the browser shows as chosen. */}
          <select
            key={String(value)}
            id={`disc-filter-${name}`}
            name={name}
            defaultValue={value ?? ''}
          >
            {any && <option value="">{any}</option>}
            {options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      ))}
      <button type="submit" className="btn">
        Show
      </button>
    </form>
  )
}

export function OrderTabs<T extends string>({
  orders,
  current,
  href,
}: {
  orders: readonly { value: T; label: string }[]
  current: T
  href: (by: T) => string
}) {
  return (
    <nav className="disc-tabs" aria-label="Order by">
      {orders.map(({ value, label }) => (
        <Link key={value} href={href(value)} aria-current={value === current ? 'true' : undefined}>
          {label}
        </Link>
      ))}
    </nav>
  )
}

/** One row for each counted item: its name first, then the counts, in the order of `columns`. */
export function CountedTable({
  columns,
  rows,
}: {
  columns: readonly string[]
  rows: { key: string; cells: React.ReactNode[] }[]
}) {
  return (
    <div className="disc-table">
      <table className="guide-table">
        <thead>
          <tr>
            {columns.map((column) => (
              <th key={column} scope="col">
                {column}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map(({ key, cells }) => (
            <tr key={key}>
              {cells.map((cell, index) => (
                <td key={columns[index]}>{cell}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  )
}
