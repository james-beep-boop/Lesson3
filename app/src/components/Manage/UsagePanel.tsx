'use client'

import { useConfig } from '@payloadcms/ui'
import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'

import { apiBaseFrom } from '@/lib/apiBase'
import type { UsageAction } from '@/lib/usageCounts'
import type { UsageBlock, UsageReport } from '@/lib/usageReport'
import { REPORT_PERIODS, type ReportPeriod } from '@/lib/usageReportPeriods'
import { usePanelOpen } from './Accordion'
import styles from './usagePanel.module.css'

const periods = {
  week: { label: 'Week', name: 'this week' },
  term: { label: 'Term', name: 'this term' },
  year: { label: 'Year', name: 'this year' },
  all: { label: 'All time', name: 'since counting began' },
} satisfies Record<ReportPeriod, { label: string; name: string }>

const groups = [
  {
    title: 'Opened',
    rows: [
      ['plan-opened', 'Lesson plans opened'],
      ['lesson-opened', 'Lessons opened'],
      ['presentation-viewed', 'Presentations viewed'],
    ],
  },
  {
    title: 'Downloaded or emailed',
    rows: [
      ['download-word', 'Word'],
      ['download-pdf', 'PDF'],
      ['download-presentation', 'Presentation'],
      ['download-quick-check', 'Quick Checks'],
      ['download-answer-key', 'Answer keys'],
      ['download-other', 'Other files'],
      ['emailed', 'Emailed'],
    ],
  },
  {
    title: 'Other',
    rows: [
      ['edit-saved', 'Edits saved'],
      ['forum-post', 'Forum posts'],
      ['favourite-added', 'Favourites added'],
      ['sign-in', 'Sign-ins'],
    ],
  },
] as const

// Chart.js loads only once the Usage panel shows a report, so no other page grows (issue 880).
const UsageCharts = dynamic(() => import('./UsageCharts'), {
  ssr: false,
  loading: () => <p>Loading charts…</p>,
})

const dash = '–'
const displayCount = (count: number | null) => count ?? dash

function UsageTable({
  block,
  columns,
  period,
}: {
  block: UsageBlock
  columns: UsageReport['columns']
  period: ReportPeriod
}) {
  function row(action: UsageAction | 'unique-users', label: string) {
    return (
      <tr key={action}>
        <th scope="row">{label}</th>
        {block.counts.map((counts, i) => (
          <td key={columns[i]!.label}>
            {displayCount(
              counts && !(period === 'all' && action === 'unique-users')
                ? (counts[action] ?? 0)
                : null,
            )}
          </td>
        ))}
      </tr>
    )
  }

  return (
    <table className={styles.table} aria-label={`${block.title} usage`}>
      <colgroup>
        <col className={styles.metric} />
        {columns.map(({ label }) => (
          <col key={label} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <td />
          {columns.map(({ label, coverage }) => (
            <th key={label} scope="col">
              {label}
              <span>{coverage}</span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>{row('unique-users', 'Unique users')}</tbody>
      {groups.map(({ title, rows }) => (
        <tbody key={title}>
          <tr>
            <th scope="rowgroup" colSpan={columns.length + 1}>
              {title}
            </th>
          </tr>
          {rows.map(([action, label]) =>
            action !== 'sign-in' || block.id == null ? row(action, label) : null,
          )}
        </tbody>
      ))}
    </table>
  )
}

function NotUsed({
  block,
  plans,
  period,
}: {
  block: UsageBlock
  plans: UsageReport['unusedPlans']
  period: ReportPeriod
}) {
  const [show, setShow] = useState(false)
  if (!block.notUsed) return <p>No lesson use was counted for this period.</p>
  const { total, unused, opened } = block.notUsed
  return (
    <div className={styles.notUsed}>
      <p>
        Not used {periods[period].name}: {unused} of {total} lessons.
        {unused > 0 && <> Of those, {opened} were opened but never downloaded or emailed.</>}
      </p>
      {unused > 0 && (
        <details onToggle={(event) => setShow(event.currentTarget.open)}>
          <summary className={styles.listToggle}>
            {show ? 'Hide the list' : 'Show the list'}
          </summary>
          {show && (
            <ul className={styles.unusedPlans}>
              {plans.map((plan) => (
                <li key={plan.id}>
                  <a href={`/lessons/${plan.id}`}>{plan.title}</a>
                  <ul>
                    {plan.lessons.map(({ number, title, opened }, index) => (
                      <li key={index}>
                        Lesson {number}: {title}
                        {opened && ' (opened only)'}
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </ul>
          )}
        </details>
      )}
    </div>
  )
}

function UsageSection({
  block,
  report,
  period,
}: {
  block: UsageBlock
  report: UsageReport
  period: ReportPeriod
}) {
  const [open, setOpen] = useState(block.id == null ? report.siteAdmin : block.yours)
  const counts = block.counts[0]
  const unique = counts && period !== 'all' ? (counts['unique-users'] ?? 0) : null
  return (
    <details
      className={styles.block}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <strong>{block.title}</strong>
        {block.yours && <span className={styles.yours}>Yours</span>}
        <span className={styles.summaryCount}>
          {' · '}
          {displayCount(unique)} unique users
        </span>
      </summary>
      {open && (
        <>
          <UsageTable block={block} columns={report.columns} period={period} />
          <NotUsed
            block={block}
            plans={
              block.id == null
                ? report.unusedPlans
                : report.unusedPlans.filter((plan) => plan.subjectGrade === block.id)
            }
            period={period}
          />
        </>
      )}
    </details>
  )
}

function UsageSections({ report, period }: { report: UsageReport; period: ReportPeriod }) {
  const section = (block: UsageBlock) => (
    <UsageSection key={block.id ?? 'school'} block={block} report={report} period={period} />
  )
  const otherSubjects = report.subjects.filter((block) => !block.yours)
  return (
    <>
      {report.subjects.filter((block) => block.yours).map(section)}
      {section(report.school)}
      {otherSubjects.length > 0 &&
        (report.siteAdmin ? (
          <>
            <h3 className={styles.subjectsHeading}>Subjects and grades</h3>
            {otherSubjects.map(section)}
          </>
        ) : (
          <details className={styles.otherSubjects}>
            <summary>Other subjects and grades</summary>
            {otherSubjects.map(section)}
          </details>
        ))}
    </>
  )
}

function OpenUsagePanel() {
  const { config } = useConfig()
  const api = apiBaseFrom(config)
  const [period, setPeriod] = useState<ReportPeriod>('term')
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ period: ReportPeriod; report: UsageReport }>()
  const [finished, setFinished] = useState<{
    period: ReportPeriod
    attempt: number
    success: boolean
  }>()
  const loading = finished?.period !== period || finished.attempt !== attempt

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      try {
        const response = await fetch(`${api}/usage-report?period=${period}`, {
          signal: controller.signal,
        })
        if (!response.ok) throw new Error()
        const report = (await response.json()) as UsageReport
        if (controller.signal.aborted) return
        setResult({ period, report })
        setFinished({ period, attempt, success: true })
      } catch {
        if (!controller.signal.aborted) setFinished({ period, attempt, success: false })
      }
    }
    void load()
    return () => controller.abort()
  }, [api, period, attempt])

  return (
    <div className={styles.usage}>
      <div className={styles.periodBar}>
        <div className={styles.switch} role="group" aria-label="Usage period">
          {REPORT_PERIODS.map((choice) => (
            <button
              key={choice}
              type="button"
              aria-pressed={period === choice}
              onClick={() => setPeriod(choice)}
            >
              {periods[choice].label}
            </button>
          ))}
        </div>
        <div className={styles.periodText} role="status">
          {loading ? 'Loading usage…' : result?.report.description}
        </div>
      </div>
      {!loading && finished?.success === false && (
        <p role="alert">
          Usage could not load.{' '}
          <button type="button" className="btn lp-btn" onClick={() => setAttempt(attempt + 1)}>
            Try again
          </button>
        </p>
      )}
      {result && (
        <div aria-busy={loading}>
          {result.report.columns.length > 0 && (
            <>
              <p className={styles.note}>
                {result.period === 'all'
                  ? 'Unique users are available by week, term or year.'
                  : 'Unique users are counted each night. A dash means no counts are available.'}
              </p>
              <UsageSections report={result.report} period={result.period} />
              <UsageCharts report={result.report} period={result.period} />
            </>
          )}
          <div className={styles.download}>
            <a className="btn btn--primary lp-btn" href={`${api}/usage-counts.csv`} download>
              Download weekly counts (.csv)
            </a>
          </div>
        </div>
      )}
    </div>
  )
}

export function UsagePanel() {
  return usePanelOpen('usage') ? <OpenUsagePanel /> : null
}
