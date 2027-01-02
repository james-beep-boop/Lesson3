import React from 'react'

import PageBackLink from '@/components/PageBackLink'
import PageHeader from '@/components/PageHeader'
import TopicComposer from '@/components/Discussions/TopicComposer'
import { aboutLine, requireForum } from '@/lib/discussionPages'
import { findNote } from '@/lib/feedbackNotePages'
import { findReferenceTarget, samePresentationLesson } from '@/lib/referenceTarget'
import { relId } from '@/lib/relId'
import { requireUser } from '@/lib/session'

export const metadata = { title: 'Start a discussion' }

/**
 * Start a discussion. `?version=<id>` arrives from **Start a forum discussion…** (lesson page) and **Post about
 * these changes** (after saving) and prefills the lesson reference — when the viewer can read it.
 * `?deckVersion=<id>` arrives from a lesson's Presentation menu (issue 654) and prefills a presentation
 * reference the same way. `?note=<id>` is **Post to forum** on one of the viewer's notes for later (issue
 * 1194): its reference, lesson or slide, tags and text start the post.
 *
 * ⚑ AN UNAVAILABLE PREFILL IS SAID, NOT SWALLOWED (GPT review 2026-10-10). If the version was deleted, or
 * is not readable, the composer opens without a reference AND says why: silently dropping it would leave
 * a teacher who clicked "Post about these changes" posting about nothing in particular.
 */
export default async function NewDiscussionPage({
  searchParams,
}: {
  searchParams: Promise<{ version?: string; deckVersion?: string; note?: string }>
}) {
  const { payload, user } = await requireUser()
  await requireForum(payload)
  const params = await searchParams
  const noteId = relId(params.note)
  const found = noteId == null ? null : await findNote(payload, user, noteId)
  const note = found?.postedAt == null ? found : null
  const versionParam = note ? relId(note.refVersion) : params.version
  const deckVersionParam = note ? relId(note.refDeckVersion) : params.deckVersion

  // Both kinds are read as the viewer and labelled by the server.
  const asked = versionParam != null && versionParam !== ''
  const version = asked
    ? await findReferenceTarget(payload, { kind: 'version', id: versionParam, user })
    : null
  const askedDeck = deckVersionParam != null && deckVersionParam !== ''
  const presentation = askedDeck
    ? await findReferenceTarget(payload, { kind: 'deckVersion', id: deckVersionParam, user })
    : null
  const tags = note?.tags ?? []
  const initialReference = version
    ? {
        versionId: version.id,
        label: version.label,
        lessons: version.lessons.map(({ number, title }) => ({ number, title })),
        lesson: note?.refLesson ?? undefined,
        tags,
      }
    : presentation
      ? {
          versionId: presentation.id,
          label: presentation.label,
          presentation: true,
          slides: presentation.slides,
          slide: note?.refSlide ?? undefined,
          tags,
        }
      : null

  // A presentation now attached to another lesson: the slide was about the old one, so the server will
  // not keep it (`originalOfNote`) and the form does not offer it.
  const [attached] = presentation?.lessons ?? []
  const keepsSlide =
    note != null &&
    (!attached ||
      samePresentationLesson(note, { refLesson: attached.number, refLessonKey: attached.key }))

  return (
    <article className="disc">
      <PageHeader
        title="Start a discussion"
        actions={<PageBackLink href="/discuss" label="Back to discussions" />}
      />
      {params.note && !note && (
        <p className="disc-notice" role="status">
          {found ? 'You have already posted that note.' : 'That note is no longer available.'}
        </p>
      )}
      {note && !initialReference && (
        <p className="disc-notice" role="status">
          This note is about {[note.refLabel, aboutLine(note)].filter(Boolean).join(' · ')}. That
          version is no longer available, so this discussion has no reference. You can add a lesson
          reference below{tags.length > 0 && ', and it starts with the tags of your note'}.
        </p>
      )}
      {!note && asked && !version && (
        <p className="disc-notice" role="status">
          The lesson version you came from is no longer available, so this discussion has no lesson
          reference. You can add one below.
        </p>
      )}
      {!note && askedDeck && !presentation && (
        <p className="disc-notice" role="status">
          The presentation you came from is no longer available, so this discussion has no
          reference. You can add a lesson reference below.
        </p>
      )}
      <TopicComposer
        authorId={user.id}
        initialReference={initialReference}
        note={
          note
            ? {
                id: note.id,
                text: note.text ?? '',
                tags,
                ...(keepsSlide && {
                  originalSlide: note.originalSlide,
                  originalVersionLabel: note.originalVersionLabel,
                }),
              }
            : undefined
        }
      />
    </article>
  )
}
