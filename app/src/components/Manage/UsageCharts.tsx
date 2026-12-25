'use client'

import {
  BarElement,
  CategoryScale,
  Chart as ChartJS,
  Legend,
  LinearScale,
  LineElement,
  PointElement,
  Tooltip,
  type ChartDataset,
  type ChartOptions,
  type Scale,
} from 'chart.js'
import { useState } from 'react'
import { Bar, Line } from 'react-chartjs-2'

import { plural } from '@/lib/plural'
import type { UsageBlock, UsageReport } from '@/lib/usageReport'
import type { ReportPeriod } from '@/lib/usageReportPeriods'
import {
  blockKey,
  chartBlocks,
  describeBars,
  describeWeekly,
  mostUsedLessons,
  openedNotUsed,
  shorten,
  weeklyChart,
  weekOf,
  type BarChart,
  type BarUnit,
  type WeeklyLine,
} from './usageChartData'
import styles from './usagePanel.module.css'

// Only the parts drawn below (issue 880). Line and Bar register their own controllers.
ChartJS.register(CategoryScale, LinearScale, LineElement, PointElement, BarElement, Legend, Tooltip)

// Okabe-Ito colours: told apart with every common kind of colour blindness.
const colours = {
  opened: '#0072B2',
  downloads: '#D55E00',
  unique: '#009E73',
  emailed: '#56B4E9',
}
const text = '#1a1a1a'
const grid = '#e2e2e2'
// A phone-width chart cuts lesson names shorter; the tooltip and the screen-reader text keep them whole.
const phoneWidth = 480

function shortTick(this: Scale, value: string | number) {
  const label = this.getLabelForValue(Number(value))
  return shorten(label, this.chart.width < phoneWidth ? 22 : 48)
}

const countScale = {
  beginAtZero: true,
  ticks: { color: text, precision: 0 },
  grid: { color: grid },
}

function WeeklyLines({
  report,
  period,
  block,
}: {
  report: UsageReport
  period: ReportPeriod
  block: UsageBlock
}) {
  const chart = weeklyChart(report, block, period)
  if (!chart) return <p>No counts are available for this period.</p>
  // The line each dataset belongs to, so its tooltip names that line's own week.
  const datasetLines: WeeklyLine[] = []
  const datasets: ChartDataset<'line', (number | null)[]>[] = chart.lines.flatMap(
    (weeklyLine, i) => {
      const { column, series } = weeklyLine
      const style = {
        borderDash: i === 0 ? [] : [6, 4],
        pointStyle: i === 0 ? 'circle' : 'triangle',
        pointRadius: 3,
        borderWidth: 2,
        spanGaps: false,
      } as const
      const line = (name: string, data: (number | null)[], colour: string) => {
        datasetLines.push(weeklyLine)
        return {
          ...style,
          label: `${name}, ${column}`,
          data,
          borderColor: colour,
          backgroundColor: colour,
        }
      }
      return [
        line('Lessons opened', series.opened, colours.opened),
        line('Downloads', series.downloads, colours.downloads),
        ...(chart.unique ? [line('Unique users so far', series.unique, colours.unique)] : []),
      ]
    },
  )
  const options: ChartOptions<'line'> = {
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { position: 'bottom', labels: { color: text, usePointStyle: true, boxHeight: 8 } },
      tooltip: {
        callbacks: {
          label: ({ datasetIndex, dataIndex, dataset, formattedValue }) => {
            const week = weekOf(datasetLines[datasetIndex]!, dataIndex)
            return `${dataset.label}${week ? ` (${week})` : ''}: ${formattedValue}`
          },
        },
      },
    },
    scales: {
      x: { offset: true, ticks: { color: text, maxRotation: 0 }, grid: { color: grid } },
      y: countScale,
    },
  }
  return (
    <div className={styles.chartLine}>
      <Line
        data={{ labels: chart.labels, datasets }}
        options={options}
        role="img"
        aria-label={describeWeekly(chart)}
      />
    </div>
  )
}

function Bars({
  title,
  chart,
  units,
  colours: barColours,
  empty,
}: {
  title: string
  chart: BarChart
  units: BarUnit[]
  colours: string[]
  empty: string
}) {
  if (!chart.rows.length) return <p>{empty}</p>
  const options: ChartOptions<'bar'> = {
    indexAxis: 'y',
    maintainAspectRatio: false,
    plugins: {
      legend: {
        display: units.length > 1,
        position: 'bottom',
        labels: { color: text },
      },
      tooltip: { callbacks: { title: (items) => items[0]?.label ?? '' } },
    },
    scales: {
      x: { ...countScale, stacked: true },
      y: { stacked: true, ticks: { color: text, autoSkip: false, callback: shortTick } },
    },
  }
  return (
    <>
      {chart.total > chart.rows.length && (
        <p className={styles.chartNote}>
          The {chart.rows.length} highest of {plural(chart.total, 'lesson')}.
        </p>
      )}
      <div className={styles.chartBars} style={{ height: `${chart.rows.length * 2 + 4}rem` }}>
        <Bar
          data={{
            labels: chart.rows.map(({ label }) => label),
            datasets: units.map(([, unit], i) => ({
              label: unit[0]!.toUpperCase() + unit.slice(1),
              data: chart.rows.map(({ values }) => values[i]!),
              backgroundColor: barColours[i],
            })),
          }}
          options={options}
          role="img"
          aria-label={describeBars(title, chart, units)}
        />
      </div>
    </>
  )
}

/** The Usage panel's charts (issue 880). Loaded only when the panel opens (`next/dynamic`). */
export default function UsageCharts({
  report,
  period,
}: {
  report: UsageReport
  period: ReportPeriod
}) {
  const blocks = chartBlocks(report)
  const [chosen, setChosen] = useState(blockKey(blocks[0]!))
  const block = blocks.find((entry) => blockKey(entry) === chosen) ?? blocks[0]!
  const downloadsTitle = 'Most downloaded or emailed files by lesson'
  return (
    <section className={styles.charts} aria-labelledby="usage-charts">
      <h4 id="usage-charts" className={styles.subjectsHeading}>
        Charts
      </h4>
      <label className={styles.chartChoice}>
        Show charts for{' '}
        <select
          className="lp-manage__select"
          value={blockKey(block)}
          onChange={(event) => setChosen(event.target.value)}
        >
          {blocks.map((entry) => (
            <option key={blockKey(entry)} value={blockKey(entry)}>
              {entry.title}
            </option>
          ))}
        </select>
      </label>
      <h5>Each week, this period and the one compared</h5>
      <p className={styles.chartNote}>
        This period is drawn with solid lines; the one compared with dashed lines.
      </p>
      <WeeklyLines report={report} period={period} block={block} />
      <h5>{downloadsTitle}</h5>
      <Bars
        title={downloadsTitle}
        chart={mostUsedLessons(report, block)}
        units={[
          ['download', 'downloads'],
          ['email', 'emails'],
        ]}
        colours={[colours.downloads, colours.emailed]}
        empty="No presentations or supporting files were downloaded or emailed for a lesson in this period."
      />
      <h5>Opened on the lesson page but not downloaded or emailed</h5>
      <Bars
        title="Lessons opened on the lesson page but not downloaded or emailed"
        chart={openedNotUsed(report, block)}
        units={[['time opened', 'times opened']]}
        colours={[colours.opened]}
        empty="No lesson was opened on the lesson page without being downloaded or emailed in this period."
      />
    </section>
  )
}
