import { memo, useCallback, useMemo, type ReactNode } from 'react'

import { filesPhrase, reviewGroups, skippedPhrase } from '@/ingest/aresUpload/reviewGroups'
import {
  shortFileName,
  type UploadChoices,
  type UploadReport,
  type UploadRow,
} from '@/ingest/aresUpload/types'
import { PRODUCT_NAME } from '@/lib/productName'
import { splitTechnicalDetails } from '@/lib/technicalDetails'
import {
  foldedGroups,
  idFilesLine,
  labels,
  needsNothing,
  notImportedEither,
  notImportedPast,
  places,
  skippedReason,
  theirs,
  unreadableHeading,
  unreadableNames,
  waitingHeading,
} from './reportWording'

type DestinationChoice = UploadChoices['destinations'][string]

const ReportRow = memo(function ReportRow({
  row,
  choice,
  checked,
  plan,
  planOptions,
  planUpdate,
  imported,
  followers,
  fileName,
  onReplace,
  onDestination,
}: {
  row: UploadRow
  choice: DestinationChoice | undefined
  checked: boolean
  plan: UploadReport['plans'][number] | undefined
  planOptions: ReactNode
  planUpdate: UploadChoices['planUpdate']
  imported: ReadonlySet<string> | undefined
  followers: UploadRow[] | undefined
  fileName: (id: string) => string
  onReplace: (id: string, checked: boolean) => void
  onDestination: (id: string, choice: DestinationChoice) => void
}) {
  const skipped =
    imported && !imported.has(row.id) && (row.status === 'new' || row.status === 'replace')
  const rowDetail = (!imported && planUpdate && row.planUpdate?.details[planUpdate]) || row.detail
  const detail: { plain: string; technical?: string } | undefined = skipped
    ? { plain: skippedReason(row, imported, fileName) }
    : rowDetail
      ? splitTechnicalDetails(rowDetail)
      : undefined
  return (
    <li className={row.status === 'replace' && !imported ? 'ares-upload__replace' : undefined}>
      <strong>{row.sentence}</strong>{' '}
      <span className="ares-upload__status">
        {imported?.has(row.id)
          ? 'Added'
          : skipped
            ? 'Not added'
            : row.olderRelease
              ? row.individual
                ? 'From an older release'
                : 'Older release, skipped'
              : labels[row.status]}
      </span>
      <span className="ares-upload__file" title={row.file}>
        {shortFileName(row.file)}
      </span>
      {row.format && <p>This lesson plan uses an older format ({row.format}). It still works.</p>}
      {row.placedBy && row.placedBy !== 'id' && (
        <p>Placed by its {row.placedBy}, not by an ARES ID.</p>
      )}
      {detail?.plain && <p>{detail.plain}</p>}
      {detail?.technical && (
        <details>
          <summary>Show details</summary>
          <p>{detail.technical}</p>
        </details>
      )}
      {row.warnings?.map((warning, index) => (
        <p key={index}>{warning}</p>
      ))}
      {/* Count the pictures and handouts that go with this presentation. */}
      {followers && (
        <p>
          {filesPhrase(followers)} {followers.length === 1 ? 'goes' : 'go'} with this presentation.
        </p>
      )}
      {!imported && row.requires?.length && row.status !== 'unchanged' ? (
        <p>Imports with {row.requires.map(fileName).join(' and ')}.</p>
      ) : null}
      {!imported && row.individual && (
        <label className="ares-upload__choice">
          <input
            type="checkbox"
            checked={checked}
            onChange={(event) => onReplace(row.id, event.target.checked)}
          />
          {row.retirement
            ? `Accept the lesson retirement in ${shortFileName(row.file)}`
            : `Replace ${row.kind === 'supporting-file' ? 'the copy here with' : 'the presentation for'} ${shortFileName(row.file)}`}
        </label>
      )}
      {!imported && row.picker && (
        <div className="ares-upload__destination">
          <label>
            Sub-strand
            <select
              value={choice?.plan || ''}
              onChange={(event) =>
                onDestination(row.id, { plan: Number(event.target.value), lesson: 0 })
              }
            >
              <option value="">Choose a sub-strand</option>
              {planOptions}
            </select>
          </label>
          <label>
            Lesson
            <select
              value={choice?.lesson || ''}
              disabled={!plan}
              onChange={(event) => {
                if (choice)
                  onDestination(row.id, { plan: choice.plan, lesson: Number(event.target.value) })
              }}
            >
              <option value="">Choose a lesson</option>
              {plan?.lessons.map(({ number, title }) => (
                <option key={number} value={number}>
                  {number}. {title}
                </option>
              ))}
            </select>
          </label>
        </div>
      )}
    </li>
  )
})

export function useReportLists({
  report,
  choices,
  importedWith,
  pendingDestinations,
  onReplace,
  onDestination,
  sameUpload,
  Heading,
}: {
  report?: UploadReport
  choices: UploadChoices
  importedWith?: UploadChoices
  pendingDestinations: UploadChoices['destinations']
  onReplace: (id: string, checked: boolean) => void
  onDestination: (id: string, choice: DestinationChoice) => void
  sameUpload: string
  Heading: 'h2' | 'h4'
}) {
  // Everything worked out from the whole report is computed once per report, not again on every
  // render (#888: a report can list about 1,000 files; issue 908: 5,126).
  const {
    groups,
    imported,
    importedRows,
    versionRows,
    nextVersion,
    fileName,
    decisions,
    plansById,
    planOptions,
    attention,
    folded,
  } = useMemo(() => {
    const allRows = report?.rows ?? []
    const imported = report?.imported ? new Set(report.imported) : undefined
    const groups = reviewGroups(allRows)
    // Lesson plans and presentations that take over an Official ask Replace or Add.
    const versionRows = allRows.filter(({ planUpdate }) => planUpdate)
    const nextVersions = new Set(versionRows.map((row) => row.planUpdate!.nextVersion))
    const files = new Map(allRows.map((row) => [row.id, row.file]))
    // Before an import, a row with its own choice goes in the box at the top, a problem under
    // Needs your attention, and a file that needs nothing folds by kind under Everything else.
    const question = (row: UploadRow) => Boolean(row.individual || row.picker)
    const rest = imported ? [] : groups.others.filter((row) => !question(row))
    return {
      groups,
      imported,
      importedRows: imported ? allRows.filter(({ id }) => imported.has(id)) : [],
      versionRows,
      nextVersion: nextVersions.size === 1 ? [...nextVersions][0] : undefined,
      fileName: (id: string) => {
        const file = files.get(id)
        return file === undefined ? id : shortFileName(file)
      },
      plansById: new Map(report?.plans.map((plan) => [plan.id, plan])),
      planOptions: report?.plans.map(({ id, label }) => (
        <option key={id} value={id}>
          {label}
        </option>
      )),
      decisions: imported ? [] : groups.others.filter(question),
      attention: rest.filter((row) => !needsNothing(row)),
      folded: foldedGroups(rest.filter(needsNothing)),
    }
  }, [report])
  const changed = groups.changed

  const checkedRows = useMemo(() => new Set(choices.replace), [choices.replace])

  // Reuse the lists during job polls (#888). When choices change, only rows with new props render.
  const renderRow = useCallback(
    (row: UploadRow) => {
      const choice = pendingDestinations[row.id]
      return (
        <ReportRow
          key={row.id}
          row={row}
          choice={choice}
          checked={checkedRows.has(row.id)}
          plan={choice && plansById.get(choice.plan)}
          planOptions={planOptions}
          planUpdate={row.planUpdate && choices.planUpdate}
          imported={imported}
          followers={groups.following.get(row.id)}
          fileName={fileName}
          onReplace={onReplace}
          onDestination={onDestination}
        />
      )
    },
    [
      checkedRows,
      choices.planUpdate,
      fileName,
      groups,
      imported,
      onDestination,
      onReplace,
      pendingDestinations,
      planOptions,
      plansById,
    ],
  )

  // The lists are drawn again only when the report or the choices change (#888).
  const lists = useMemo(() => {
    const rowList = (rows: UploadRow[]) => (
      <ul className="ares-upload__rows">{rows.map(renderRow)}</ul>
    )
    // One line, with its files behind a disclosure.
    const line = (key: string, text: ReactNode, rows: UploadRow[], summary = 'Show details') => (
      <li key={key}>
        <span>{text}</span>
        {rows.length > 0 && (
          <details>
            <summary>{summary}</summary>
            {rowList(rows)}
          </details>
        )}
      </li>
    )
    const { waiting, unreadable } = groups
    // ID files get their own line, as a check that was made, never under "Skipped".
    const unusedIds = groups.skipped.filter(({ idFile }) => idFile === 'unused')
    const idLine =
      (groups.usedIds.length > 0 || unusedIds.length > 0) &&
      line('ids', idFilesLine(groups.usedIds.length, unusedIds.length), [
        ...unusedIds,
        ...groups.usedIds,
      ])
    const skippedLine = (rows: UploadRow[], verb: string, macFiles = 0) =>
      (rows.length > 0 || macFiles > 0) &&
      line('skipped', `${skippedPhrase(rows, macFiles)} ${PRODUCT_NAME} ${verb}`, rows)

    if (imported) {
      // The import report: one line per group, each with its files behind Show details.
      const lines: ReactNode[] = []
      // Changed files that were updated, whether by the one answer or ticked on their own.
      const done = [
        ...(changed?.rows ?? []),
        ...groups.others.filter(({ status }) => status === 'replace'),
      ].filter(({ id }) => imported.has(id))
      const came = changed?.followers.filter(({ id }) => imported.has(id)) ?? []
      // Only a lesson plan or presentation that takes over an Official has a version choice; a
      // changed picture or handout is simply updated.
      const versioned = done.filter(({ planUpdate }) => planUpdate)
      const plain = done.filter(({ planUpdate }) => !planUpdate)
      if (versioned.length) {
        const what = filesPhrase(versioned)
        const one = versioned.length === 1
        const how =
          importedWith?.planUpdate === 'replace'
            ? `Replaced ${what}. ${one ? 'It starts' : 'They start'} again at version 1.0.0. The old ${one ? 'Official is' : 'Officials are'} in Manage → Replaced plans and presentations.`
            : `Added ${what} as ${one ? 'a new version' : 'new versions'}.`
        lines.push(
          line('updated', how + theirs(came, 'came with them.', 'came with them.'), [
            ...versioned,
            ...came,
          ]),
        )
      }
      if (plain.length) {
        const followers = versioned.length ? [] : came
        lines.push(
          line(
            'updated-files',
            `Updated ${filesPhrase(plain)}.${theirs(followers, 'came with them.', 'came with them.')}`,
            [...plain, ...followers],
          ),
        )
      }
      if (changed) {
        const kept = changed.rows.filter(({ id }) => !imported.has(id))
        const left = changed.followers.filter(({ id }) => !imported.has(id))
        if (kept.length)
          lines.push(
            line(
              'kept',
              `Not updated: ${filesPhrase(kept)}. The ones already on the site were kept.${theirs(left, ...notImportedPast)}`,
              [...kept, ...left],
            ),
          )
      }
      const added = groups.others.filter(
        ({ id, status }) => imported.has(id) && status !== 'replace',
      )
      if (added.length) lines.push(line('added', `Added new: ${filesPhrase(added)}.`, added))
      if (waiting)
        lines.push(
          line(
            'waiting',
            `Not imported: ${waitingHeading(waiting)} (${places(waiting)}).${theirs(waiting.followers, ...notImportedPast)} Upload the lesson plans, then upload the same files again.`,
            [...waiting.rows, ...waiting.followers],
          ),
        )
      if (unreadable)
        lines.push(
          line(
            'unreadable',
            `Not imported: ${unreadableHeading(unreadable)} (${unreadableNames(unreadable)}).${theirs(unreadable.followers, ...notImportedPast)} Ask Mark for corrected files.`,
            [...unreadable.rows, ...unreadable.followers],
          ),
        )
      const missed = groups.others.filter(
        ({ id, status, olderRelease }) =>
          !imported.has(id) && !olderRelease && status !== 'unchanged' && status !== 'info',
      )
      const notImported = [...missed, ...missed.flatMap(({ id }) => groups.following.get(id) ?? [])]
      if (notImported.length)
        lines.push(line('not-imported', `Not imported: ${filesPhrase(notImported)}.`, notImported))
      const same = groups.others.filter(
        ({ status, olderRelease }) => status === 'unchanged' && !olderRelease,
      )
      if (same.length)
        lines.push(line('unchanged', `Already here with no change: ${filesPhrase(same)}.`, same))
      // An older release than the one here is neither imported nor the same as the site's copy.
      const older = groups.others.filter(
        ({ id, olderRelease }) => olderRelease && !imported.has(id),
      )
      if (older.length)
        lines.push(
          line(
            'older',
            `Not imported, because the site already has a newer release: ${filesPhrase(older)}.`,
            older,
          ),
        )
      lines.push(idLine)
      lines.push(
        skippedLine(
          [
            ...groups.skipped.filter((row) => !unusedIds.includes(row)),
            ...groups.others.filter(({ status }) => status === 'info'),
          ],
          "doesn't keep them.",
          report?.systemJunkSkipped,
        ),
      )
      return (
        <ul className="ares-upload__groups" aria-label="Import report">
          {lines}
        </ul>
      )
    }

    const problems = (waiting || unreadable) && (
      <ul className="ares-upload__groups" aria-label="Not imported">
        {waiting && (
          <li key="waiting">
            <p>
              <strong>{waitingHeading(waiting)}</strong>
            </p>
            <p>{places(waiting)}.</p>
            {waiting.followers.length > 0 && (
              <p>
                {`Their ${filesPhrase(waiting.followers)} ${waiting.followers.length === 1 ? 'waits' : 'wait'} with them.`}
              </p>
            )}
            <p>
              <strong>What to do:</strong> upload the lesson plans for{' '}
              {waiting.substrands.length === 1
                ? 'this sub-strand'
                : `these ${waiting.substrands.length} sub-strands`}
              , then upload {sameUpload} again. Only these will be added; everything else shows as
              already here.
            </p>
            <details>
              <summary>Show details</summary>
              {rowList([...waiting.rows, ...waiting.followers])}
            </details>
          </li>
        )}
        {unreadable && (
          <li key="unreadable">
            <p>
              <strong>{unreadableHeading(unreadable)}</strong>: {unreadableNames(unreadable)}.
            </p>
            {unreadable.followers.length > 0 && (
              <p>{theirs(unreadable.followers, ...notImportedEither).trim()}</p>
            )}
            <p>
              <strong>What to do:</strong> ask Mark for corrected files.
            </p>
            <details>
              <summary>
                Show the {unreadable.rows.length + unreadable.followers.length} files
              </summary>
              {rowList([...unreadable.rows, ...unreadable.followers])}
            </details>
          </li>
        )}
      </ul>
    )
    const everything = [
      ...folded.map(({ heading, rows, line: text }) => line(heading, text, rows)),
      idLine,
      skippedLine(
        groups.skipped.filter((row) => !unusedIds.includes(row)),
        "doesn't need them.",
      ),
      report?.systemJunkSkipped ? (
        <li key="mac">
          <span>
            Skipped {report.systemJunkSkipped.toLocaleString('en')} hidden Mac system files. This is
            normal when a folder is zipped on a Mac.
          </span>
        </li>
      ) : null,
    ].filter(Boolean)
    return (
      <>
        {(problems || attention.length > 0) && (
          <section>
            <Heading>Needs your attention</Heading>
            {problems}
            {attention.length > 0 && (
              <ul className="ares-upload__rows" aria-label="Needs your attention">
                {attention.map(renderRow)}
              </ul>
            )}
          </section>
        )}
        {everything.length > 0 && (
          <section>
            <Heading>Everything else</Heading>
            <ul className="ares-upload__groups" aria-label="Everything else">
              {everything}
            </ul>
          </section>
        )}
      </>
    )
  }, [
    attention,
    changed,
    folded,
    groups,
    Heading,
    imported,
    importedWith,
    renderRow,
    report,
    sameUpload,
  ])
  // The rows behind the question and the rows with their own choice, drawn once per change (#888).
  const changedList = useMemo(
    () => changed && <ul className="ares-upload__rows">{changed.rows.map(renderRow)}</ul>,
    [changed, renderRow],
  )
  const decisionList = useMemo(
    () =>
      decisions.length > 0 && (
        <ul className="ares-upload__rows" aria-label="Choose for these files">
          {decisions.map(renderRow)}
        </ul>
      ),
    [decisions, renderRow],
  )

  return {
    changed,
    imported,
    importedRows,
    versionRows,
    nextVersion,
    lists,
    changedList,
    decisionList,
  }
}
