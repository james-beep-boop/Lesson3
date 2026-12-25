'use client'

import dynamic from 'next/dynamic'
import { useEffect, useState } from 'react'

import { DownloadError, downloadDirect } from '@/components/exportClient'
import SignInLink from '@/components/SignInLink'
import { API_BASE } from '@/lib/apiBase'
import { plural } from '@/lib/plural'
import { PRODUCT_FILE_PREFIX } from '@/lib/productName'
import type { UsageBlock, UsageReport } from '@/lib/usageReport'
import { REPORT_PERIODS, type ReportPeriod } from '@/lib/usageReportPeriods'
import {
  unusedLessonLabel,
  unusedPlansFor,
  usageBlockGroups,
  usageTableCount,
  usageTableGroups,
} from '@/lib/usageReportTable'
import { usePanelOpen } from './Accordion'
import styles from './usagePanel.module.css'

const periods = {
  week: { label: 'Week', name: 'this week', download: 'week' },
  term: { label: 'Term', name: 'this term', download: 'term' },
  year: { label: 'Year', name: 'this year', download: 'year' },
  all: { label: 'All time', name: 'since counting began', download: 'all-time' },
} satisfies Record<ReportPeriod, { label: string; name: string; download: string }>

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
      {usageTableGroups(block).map(({ title, rows }) => (
        <tbody key={title ?? 'unique-users'}>
          {title && (
            <tr>
              <th scope="rowgroup" colSpan={columns.length + 1}>
                {title}
              </th>
            </tr>
          )}
          {rows.map(([action, label]) => (
            <tr key={action}>
              <th scope="row">{label}</th>
              {block.counts.map((counts, i) => (
                <td key={columns[i]!.label}>
                  {displayCount(usageTableCount(counts, action, period))}
                </td>
              ))}
            </tr>
          ))}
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
        {total === 0
          ? 'There are no lessons to count.'
          : unused === 0
            ? `For every lesson, a lesson plan or lesson file was downloaded or emailed ${periods[period].name}.`
            : `For ${unused} of ${plural(total, 'lesson')}, no lesson plan or lesson file was downloaded or emailed ${periods[period].name}. ` +
              `${opened || 'None'} of those lessons ${opened === 1 ? 'was' : 'were'} opened on the lesson page.`}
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
                    {plan.lessons.map((lesson, index) => (
                      <li key={index}>
                        {unusedLessonLabel(lesson)}
                        {lesson.opened && ' (opened on the lesson page)'}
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
  const unique = usageTableCount(block.counts[0], 'unique-users', period)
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
          {unique == null ? `${dash} unique users` : plural(unique, 'unique user')}
        </span>
      </summary>
      {open && (
        <>
          <UsageTable block={block} columns={report.columns} period={period} />
          <NotUsed block={block} plans={unusedPlansFor(report, block)} period={period} />
        </>
      )}
    </details>
  )
}

function UsageSections({ report, period }: { report: UsageReport; period: ReportPeriod }) {
  const section = (block: UsageBlock) => (
    <UsageSection key={block.id ?? 'school'} block={block} report={report} period={period} />
  )
  const { primary, otherSubjects } = usageBlockGroups(report)
  return (
    <>
      {primary.map(section)}
      {otherSubjects.length > 0 &&
        (report.siteAdmin ? (
          <>
            <h4 className={styles.subjectsHeading}>Subjects and grades</h4>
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
  const api = API_BASE
  const [period, setPeriod] = useState<ReportPeriod>('week')
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ period: ReportPeriod; report: UsageReport }>()
  const [finished, setFinished] = useState<{
    period: ReportPeriod
    attempt: number
    success: boolean
  }>()
  const [download, setDownload] = useState<'idle' | 'preparing' | 'signed-out' | 'failed'>('idle')
  const loading = finished?.period !== period || finished.attempt !== attempt

  useEffect(() => {
    const controller = new AbortController()
    const load = async () => {
      try {
        const response = await fetch(`${api}/usage-report?period=${period}`, {
          credentials: 'same-origin',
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

  async function downloadCounts() {
    setDownload('preparing')
    try {
      await downloadDirect(
        `${api}/usage-counts.csv?period=${period}`,
        `${PRODUCT_FILE_PREFIX}-usage-${period}.csv`,
        { contentType: 'text/csv' },
      )
      setDownload('idle')
    } catch (error) {
      const signedOut = error instanceof DownloadError && error.status === 401
      setDownload(signedOut ? 'signed-out' : 'failed')
    }
  }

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
          <button type="button" className="btn" onClick={() => setAttempt(attempt + 1)}>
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
                  : 'A dash means no counts are available.'}
              </p>
              <UsageSections report={result.report} period={result.period} />
              <UsageCharts report={result.report} period={result.period} />
            </>
          )}
          <div className={styles.download}>
            <button
              type="button"
              className="btn btn--primary btn--wrap"
              disabled={loading || !finished?.success || download === 'preparing'}
              onClick={() => void downloadCounts()}
            >
              {download === 'preparing'
                ? 'Preparing…'
                : `Download ${periods[period].download} counts (.csv)`}
            </button>
            {download === 'signed-out' && (
              <p role="alert">
                Your sign-in has ended. <SignInLink>Sign in again</SignInLink>, then try once more.
              </p>
            )}
            {download === 'failed' && (
              <p role="alert">The numbers could not be downloaded. Try again.</p>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

export function UsagePanel() {
  return usePanelOpen('usage') ? <OpenUsagePanel /> : null
}
