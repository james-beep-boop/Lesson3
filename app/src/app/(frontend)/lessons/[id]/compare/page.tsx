import { notFound } from 'next/navigation'

import { getSession, requireUserOrNotFound } from '@/lib/session'
import { findReadablePlan, findReadableVersions } from '@/lib/readBundle'
import { lessonDisplayName } from '@/lib/substrand'
import { planSeries } from '@/lib/versionSeries'
// Payload's compare VIEW only works on its native versions system (ours are first-class documents),
// so the cache diffs with its exported ENGINE instead — see htmlDiffCache.ts for the full story.
import { diffVersionGroupsCached } from '@/generator/htmlDiffCache'
import { renderComparePage, type CompareSearchParams } from '@/components/Compare/renderComparePage'

/**
 * Version compare (decided 2026-07-05; regrouped 2026-08-23) — two versions of one plan, diffed
 * AREA BY AREA rather than document by document. Each of the generator's logical areas (a lesson's
 * Section A–E tables, the sub-strand overview, the differentiation table, and the corresponding
 * areas of the other two documents) renders as one row: removals red on the left ("from"),
 * additions green on the right ("to").
 *
 * WHY ROWS AND NOT TWO LONG PANES: HtmlDiff's annotations are asymmetric — a deletion is marked
 * only in the old pane — so two independently-rendered panes drift out of alignment on perfectly
 * ordinary editing and read as replacements that never happened. Pairing each area and rendering it
 * as one row makes alignment structural, gives every area an anchor for the change index, and lets
 * the default "changes only" view hide untouched areas without hiding half of a changed one.
 *
 * The diff runs on the same cached, sanitized content HTML the lesson page shows (immutable per
 * version), so it compares what teachers actually read, and the READ gate is the same access-gated
 * version list as the lesson page. HtmlDiff only re-wraps that already-sanitized HTML with its own
 * annotation spans, so the output stays safe to inject.
 */
/**
 * The browser tab names the comparison by the same lesson name as its heading. The same plan read and
 * version list as the page; a plan the viewer cannot read keeps the default title.
 */
export async function generateMetadata({ params }: { params: Promise<{ id: string }> }) {
  const { payload, user } = await getSession()
  if (!user) return {}
  const plan = await findReadablePlan(payload, { id: (await params).id, user })
  if (!plan) return {}
  const versions = await findReadableVersions(payload, { planId: plan.id, user })
  return { title: `Compare: ${lessonDisplayName(versions[0]?.meta?.substrand_name, plan.title)}` }
}

export default async function CompareView({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: CompareSearchParams
}) {
  const { id } = await params
  const { payload, user } = await requireUserOrNotFound()

  const plan = await findReadablePlan(payload, { id, user })
  if (!plan) notFound()

  // The shared access-gated version list (lib/readBundle) — it doubles as the READ proof for the
  // cached render. Oldest → newest.
  const versions = await findReadableVersions(payload, { planId: plan.id, user })
  return renderComparePage({
    payload,
    userId: user.id,
    series: planSeries,
    parent: plan,
    title: lessonDisplayName(versions[0]?.meta?.substrand_name, plan.title),
    backHref: `/lessons/${plan.id}`,
    versions,
    searchParams,
    readGroups: (fromId, toId) => diffVersionGroupsCached(payload, fromId, toId),
    identicalText: 'These two versions render identical documents.',
  })
}
