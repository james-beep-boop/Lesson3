import React from 'react'
import Link from 'next/link'
import LessonReference from '@/components/LessonReference'
import LinkedText from '@/components/LinkedText'
import { versionReferenceLabel, type ReferenceView } from '@/lib/lessonReference'
import { resolveVersionReferences } from '@/lib/resolveLessonReferences'
import { findReferenceTarget } from '@/lib/referenceTarget'

import { requireUser } from '@/lib/session'
import { findReadablePlan, findReadableVersion } from '@/lib/readBundle'
import { formatKenyaDateTime } from '@/lib/formatDate'
import { relId } from '@/lib/relId'
import { displayTitle } from '@/lib/displayTitle'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { thisServerAddresses } from '@/lib/thisServer'
import { userDisplayName } from '@/lib/widgetUser'
import type { Message } from '@/payload-types'
import Composer from './Composer'
import ReplyBox from './ReplyBox'
import MarkShownRead from './MarkShownRead'

export const metadata = { title: 'Messages' }

/**
 * Messages (SPEC §10) — the flat inbox + compose page. One page, no threads, no per-message
 * routes: received messages render newest-first with their full body inline, so VIEWING the inbox
 * IS reading them. Mark-as-read is a state-changing POST fired from the client after render
 * (`MarkShownRead` → POST /api/messages/mark-read), NOT a write during this GET — CSRF-safe for
 * every browser via the SameSite=Lax cookie (Codex #4, 2026-07-05). The "New" highlights still
 * render this visit and clear on the next load. `?plan=`/`?version=` prefill compose with a lesson
 * link (the lesson page's "Message a colleague" affordance), and `?deckVersion=` with a presentation
 * (a lesson's Presentation menu, issue 654).
 */
export default async function MessagesPage({
  searchParams,
}: {
  searchParams: Promise<{ plan?: string; version?: string; deckVersion?: string; older?: string }>
}) {
  const sp = await searchParams
  // "Show older" widens the window instead of introducing cursor/page state: an inbox is read
  // newest-first, so one widen covers any realistic personal history, and the page stays a plain
  // server render with a shareable URL. `?older=1` is the only state.
  const showingOlder = sp.older === '1'
  const pageSize = showingOlder ? 500 : 100
  // The whole widening scheme lives HERE, in these two lines. `ShowOlder` renders whatever link this
  // hands it and knows no URLs, so replacing widening with real pagination later touches this spot
  // rather than the component, its prop polarity, and every call site.
  const widerHref = showingOlder ? null : '/messages?older=1'
  const { payload, user } = await requireUser()

  // An explicitly requested version must never silently become a whole-lesson link.
  const contextPromise = (async () => {
    // A presentation (issue 654): `?deckVersion=` alone, read as the viewer, labelled by the server.
    if (sp.deckVersion != null && sp.deckVersion !== '') {
      const deckVersionId = relId(sp.deckVersion)
      const target =
        deckVersionId != null
          ? await findReferenceTarget(payload, { kind: 'deckVersion', id: deckVersionId, user })
          : null
      return {
        missingVersion: false,
        missingPresentation: !target,
        about:
          target && target.planId != null
            ? {
                planId: target.planId,
                versionId: null,
                deckVersionId: target.id,
                title: target.label,
              }
            : null,
      }
    }
    const askedVersion = sp.version != null && sp.version !== ''
    const planId = relId(sp.plan)
    const plan = planId != null ? await findReadablePlan(payload, { id: planId, user }) : null
    const versionId = relId(sp.version)
    const version =
      plan && askedVersion && versionId != null
        ? await findReadableVersion(payload, {
            id: versionId,
            user,
            select: { lessonPlan: true, title: true, semver: true, meta: { substrand_name: true } },
          })
        : null
    const missingVersion = askedVersion && (!version || relId(version.lessonPlan) !== plan?.id)
    return {
      missingVersion,
      missingPresentation: false,
      about:
        plan && !missingVersion
          ? {
              planId: plan.id,
              versionId: version?.id ?? null,
              title: version
                ? versionReferenceLabel(version)
                : displayTitle(plan.title ?? 'Lesson plan'),
            }
          : null,
    }
  })()

  // The names-only roster for the recipient picker (SPEC §8 as amended: any authenticated user
  // reads display names; email/roles/assignments are field-stripped). Self excluded — the picker
  // is for messaging colleagues.
  const [context, [{ docs: roster }, unread, readMsgs, sent]] = await Promise.all([
    contextPromise,
    Promise.all([
      payload.find({
        collection: 'users',
        where: { id: { not_equals: user.id } },
        overrideAccess: false,
        user,
        depth: 0,
        pagination: false,
        sort: 'name',
        select: { name: true },
      }),
      // UNREAD FIRST, then newest read — fetched as two queries rather than one sort (audit L3-05).
      //
      // The bug this fixes: the nav badge counts EVERY unread message, but the inbox rendered only
      // the newest 100 by date. Unread older than that could never render, so `MarkShownRead` could
      // never mark them, and the badge stayed non-zero FOREVER with nothing the user could click.
      // Fetching unread first makes every unread reachable, so the badge converges monotonically —
      // each visit marks the shown unread read, and the next visit surfaces the next batch. That
      // holds even with more unread than the window.
      //
      // Two queries, not `sort: ['readAt', '-createdAt']`: "nulls first" is the property we need and
      // it is dialect-dependent (Postgres puts NULLs last on ASC), so an explicit split says what we
      // mean and cannot silently inv­ert on a database change.
      payload.find({
        collection: 'messages',
        where: { and: [{ recipient: { equals: user.id } }, { readAt: { exists: false } }] },
        overrideAccess: false,
        user,
        depth: 1,
        sort: '-createdAt',
        limit: pageSize,
      }),
      payload.find({
        collection: 'messages',
        where: { and: [{ recipient: { equals: user.id } }, { readAt: { exists: true } }] },
        overrideAccess: false,
        user,
        depth: 1,
        sort: '-createdAt',
        limit: pageSize,
      }),
      payload.find({
        collection: 'messages',
        where: { sender: { equals: user.id } },
        overrideAccess: false,
        user,
        depth: 1,
        sort: '-createdAt',
        limit: pageSize,
      }),
    ]),
  ])

  const { about, missingVersion, missingPresentation } = context
  // An Offline school (issue 897) labels links away from this server "needs internet".
  const offlineAddresses = (await systemFlagsForRender(payload)).onlineSchool
    ? undefined
    : await thisServerAddresses(payload)

  // Unread first, then read — both newest-first within their group.
  const inbox = [...unread.docs, ...readMsgs.docs]
  const messages = [...inbox, ...sent.docs]
  const versionReferences = await resolveVersionReferences(
    payload,
    user,
    messages.map((m) => ({
      refVersion: m.version,
      refDeckVersion: m.deckVersion,
      refLabel: m.versionLabel,
    })),
  )
  const references = new Map(
    messages.map((m, i) => {
      const planId = relId(m.lessonPlan)
      const planTitle = m.lessonPlan && typeof m.lessonPlan === 'object' ? m.lessonPlan.title : null
      // A stored version label prevents fallback even after the database clears the version FK.
      const reference =
        versionReferences[i] ??
        (planId != null && planTitle != null
          ? { label: displayTitle(planTitle), lessonHref: `/lessons/${planId}`, compareHref: null }
          : null)
      return [m.id, reference] as const
    }),
  )
  /** True when the store holds more than this render shows, so the UI can say so instead of
   *  silently truncating (the previous behaviour, which is how the badge bug stayed invisible). */
  const inboxTruncated = unread.totalDocs + readMsgs.totalDocs > inbox.length
  const sentTruncated = sent.totalDocs > sent.docs.length

  // The unread actually SHOWN this render. Still scoped to what rendered — never a blanket
  // recipient+unread update — so the "New" tags appear this visit and the write cannot be driven
  // cross-site. Because unread are fetched FIRST, this now drains the backlog monotonically.
  const shownUnreadIds = unread.docs.map((m) => m.id)

  return (
    <article className="messages">
      <MarkShownRead ids={shownUnreadIds} />
      {/* Composer renders the page's "Messages" heading with the New-message button inline (the "Lessons"
          nav already covers the former "← All lesson plans" back-link, which was also mislabeled here). */}
      <Composer
        roster={roster.map((u) => ({ id: u.id, name: userDisplayName(u) }))}
        about={about}
        missingVersion={missingVersion}
        missingPresentation={missingPresentation}
      />

      <section className="msg-section" aria-label="Inbox">
        <h2>Inbox</h2>
        {inbox.length === 0 ? (
          // One next step, and only one the reader can take (interface refinement 2026-11-10): New
          // message is suggested only when there is someone to write to.
          <p className="muted">
            {roster.length > 0
              ? 'No messages yet. Choose New message to write to a colleague.'
              : 'No messages yet. Messages from colleagues will appear here.'}
          </p>
        ) : (
          <>
            <ul className="msg-list">
              {inbox.map((m) => (
                <MessageCard
                  key={m.id}
                  message={m}
                  direction="in"
                  offlineAddresses={offlineAddresses}
                  reference={references.get(m.id) ?? null}
                />
              ))}
            </ul>
            {inboxTruncated && (
              <ShowOlder
                shown={inbox.length}
                total={unread.totalDocs + readMsgs.totalDocs}
                widerHref={widerHref}
              />
            )}
          </>
        )}
      </section>

      <section className="msg-section" aria-label="Sent">
        <h2>Sent</h2>
        {sent.docs.length === 0 ? (
          <p className="muted">Nothing sent yet.</p>
        ) : (
          <ul className="msg-list">
            {sent.docs.map((m) => (
              <MessageCard
                key={m.id}
                message={m}
                direction="out"
                offlineAddresses={offlineAddresses}
                reference={references.get(m.id) ?? null}
              />
            ))}
          </ul>
        )}
        {sentTruncated && (
          <ShowOlder shown={sent.docs.length} total={sent.totalDocs} widerHref={widerHref} />
        )}
      </section>
    </article>
  )
}

/** Truncation notice + widen link. Renders ONLY when the store holds more than we showed, so a
 *  complete inbox stays uncluttered. Says the real numbers rather than hinting, because silent
 *  truncation is what hid the unread-badge bug (L3-05).
 *
 *  `widerHref` is null once we are ALREADY on `?older=1`, where a link would point at the page the
 *  user is looking at — a dead control that re-renders the same capped result. (This component is
 *  shared: the Inbox passes two `pageSize`-capped queries, unread + read, so up to 1,000 rows at the
 *  widened cap; Sent passes one, so up to 500. Either way `?older=1` is already the widest.) Flagged
 *  in the 2026-07-21 review. Past that the widen strategy is out of room, so we say so plainly rather than
 *  offer an affordance that does nothing. Lifting that ceiling needs real cursor/page state, tracked
 *  as its own task and deliberately NOT bolted on here as a third fixed widening, which would just
 *  move the same dead end to 2000. The fallback copy must not send the user to a search box — the
 *  messages page has none. Callers already gate on `*Truncated`, so this does not re-check it. */
function ShowOlder({
  shown,
  total,
  widerHref,
}: {
  shown: number
  total: number
  widerHref: string | null
}) {
  return (
    <p className="muted msg-more">
      Showing {shown} of {total}.{' '}
      {widerHref ? (
        <Link href={widerHref} prefetch={false}>
          Show older messages
        </Link>
      ) : (
        <>Older messages aren&rsquo;t reachable yet.</>
      )}
    </p>
  )
}

/** One flat message row. `direction` picks whose name heads the card (sender for inbox rows,
 *  recipient for sent rows). References were resolved in one viewer-scoped batch for this page. */
function MessageCard({
  message: m,
  direction,
  reference,
  offlineAddresses,
}: {
  message: Message
  direction: 'in' | 'out'
  reference: ReferenceView | null
  offlineAddresses?: string[]
}) {
  const counterpart = direction === 'in' ? m.sender : m.recipient
  const name =
    typeof counterpart === 'object' && counterpart !== null
      ? (counterpart.name ?? 'A user')
      : 'A user'
  const isNew = direction === 'in' && !m.readAt
  const senderId = relId(m.sender)
  const when = formatKenyaDateTime(m.createdAt)

  return (
    <li className={`msg${isNew ? ' msg--unread' : ''}`}>
      <p className="msg-meta">
        {direction === 'in' ? 'From' : 'To'} <strong>{name}</strong> · {when}
        {isNew && <span className="msg-new-tag">New</span>}
      </p>
      <p className="msg-body">
        <LinkedText text={m.body} offlineAddresses={offlineAddresses} lessonPaths />
      </p>
      {reference && <LessonReference reference={reference} className="msg-link" />}
      {direction === 'in' && senderId != null && (
        <ReplyBox recipientId={senderId} recipientName={name} messageId={m.id} />
      )}
    </li>
  )
}
