import type { ReactNode } from 'react'
import Link from 'next/link'

import type { EditingTourGrant } from '@/lib/editingTour'
import { initials } from '@/lib/initials'
import { subjectGradeLabel } from '@/lib/substrand'
import type { TourStep } from './Tour'

/**
 * The two guided tours (issue 634, owner design agreed 2026-12-06): the teacher tour, shown once per
 * account per browser, and the editing-access tour, shown once per newly granted subject-grade. The
 * wording is the owner's; the diagrams are drawn miniatures of the real controls, with the same
 * visible labels.
 */

export const TEACHER_FINISH = 'Start browsing'
export const EDITING_FINISH = 'Got it'

/** A drawn control. `hi` is the one the step is about; `faded` are its neighbours. */
function Ctl({
  children,
  kind = 'chip',
  hi = false,
  faded = false,
  end = false,
  caption,
  badge,
}: {
  children: ReactNode
  kind?: 'chip' | 'btn' | 'input' | 'avatar' | 'row' | 'menu' | 'tab' | 'num'
  hi?: boolean
  faded?: boolean
  /** At the right-hand end of a row, as the initials are in the real header. */
  end?: boolean
  caption?: string
  badge?: string
}) {
  return (
    <span
      className={`tour-col${kind === 'row' ? ' tour-col--wide' : ''}${faded ? ' tour-faded' : ''}${end ? ' tour-col--end' : ''}`}
    >
      <span className={`tour-ctl tour-ctl--${kind}${hi ? ' tour-ctl--hi' : ''}`}>
        {children}
        {badge && <span className="tour-badge">{badge}</span>}
      </span>
      {caption && (
        <span className="welcome-nav-arrow">
          <span>↑</span>
          {caption}
        </span>
      )}
    </span>
  )
}

/** A row of controls. `nowrap` keeps them on one line, however narrow the phone. */
const Row = ({ children, nowrap = false }: { children: ReactNode; nowrap?: boolean }) => (
  <div className={`tour-row${nowrap ? ' tour-row--nowrap' : ''}`}>{children}</div>
)

/** The top navigation, every item faded except the highlighted one. */
function Nav({
  name,
  forumEnabled,
  hi,
  caption,
  badge,
}: {
  name: string
  forumEnabled: boolean
  hi: 'Lessons' | 'Discuss' | 'initials'
  caption: string
  badge?: string
}) {
  const item = (label: string, key: typeof hi | 'Guide', kind: 'chip' | 'avatar' = 'chip') => (
    <Ctl
      key={key}
      kind={kind}
      hi={hi === key}
      faded={hi !== key}
      end={kind === 'avatar'}
      caption={hi === key ? caption : undefined}
      badge={hi === key ? badge : undefined}
    >
      {label}
    </Ctl>
  )
  return (
    <Row>
      {item('Lessons', 'Lessons')}
      {forumEnabled && item('Discuss', 'Discuss')}
      {item('Guide', 'Guide')}
      {item(initials(name), 'initials', 'avatar')}
    </Row>
  )
}

export const teacherTourTitle = (name: string) => `Welcome, ${name}!`

/**
 * The teacher tour's steps. `canEdit` (an administrator, or a Teacher with editing access) leaves out
 * the last step, "Want to adapt a lesson?", which is about asking for editing access (issue 642).
 */
export function teacherSteps({
  name,
  forumEnabled,
  canEdit,
}: {
  name: string
  forumEnabled: boolean
  canEdit: boolean
}): TourStep[] {
  const tour = teacherTourTitle(name)
  const steps: (TourStep | false)[] = [
    {
      tour,
      intro:
        "Here's a quick tour of the main things you can do. It takes about a minute, and you can skip it at any time.",
      heading: 'Find a lesson plan',
      body: (
        <>
          Every lesson plan is under <strong>Lessons</strong>. Search by topic, or narrow the list
          by subject and grade.
        </>
      ),
      diagram: (
        <>
          <Nav name={name} forumEnabled={forumEnabled} hi="Lessons" caption="Start here" />
          <Row>
            <Ctl kind="input">Search lesson plans</Ctl>
            <Ctl kind="input">All subjects ▾</Ctl>
            <Ctl>☑ All ☐ 10 ☐ 11</Ctl>
          </Row>
        </>
      ),
    },
    {
      tour,
      heading: 'Open a lesson plan',
      body: 'A lesson plan holds a whole unit. Each part starts closed, so tap a part to open it, or jump straight to a lesson by its number.',
      diagram: (
        <>
          <Row nowrap>
            <Ctl kind="num" hi caption="Or jump to it">
              1
            </Ctl>
            <Ctl kind="num" faded>
              2
            </Ctl>
            <Ctl kind="num" faded>
              3
            </Ctl>
          </Row>
          <Ctl kind="row" faded>
            ▸ Unit overview
          </Ctl>
          <Ctl kind="row" hi caption="Tap to open">
            ▸ Lesson 1 · …
          </Ctl>
        </>
      ),
    },
    {
      tour,
      heading: 'Download to print or share',
      body: (
        <>
          <strong>PDF</strong> gives you a ready-to-print copy of the Official version.{' '}
          <strong>Share</strong> sends a link or a QR code to a colleague.
        </>
      ),
      diagram: (
        <>
          <Row>
            <Ctl kind="btn" hi caption="Download">
              ⤓ PDF
            </Ctl>
            <Ctl kind="btn" faded>
              Share ▾
            </Ctl>
          </Row>
          <p className="tour-note">On a computer you&apos;ll also see a Word download.</p>
        </>
      ),
    },
    {
      tour,
      heading: 'Keep your favorites close',
      body: (
        <>
          Tap <strong>Favorite</strong> on any lesson plan you use. They wait for you under{' '}
          <strong>My favorites</strong> on the Lessons page.
        </>
      ),
      diagram: (
        <>
          <Row>
            <Ctl faded>Cell Structure</Ctl>
            <Ctl kind="btn" hi caption="Tap to keep it">
              ☆ Favorite
            </Ctl>
          </Row>
          <Row>
            <Ctl kind="tab" faded>
              All lesson plans
            </Ctl>
            <Ctl kind="tab" hi caption="Find them here">
              My favorites
            </Ctl>
          </Row>
        </>
      ),
    },
    forumEnabled && {
      tour,
      heading: 'Join group discussions',
      body: (
        <>
          <strong>Discuss</strong> is where teachers take part in group discussions about a lesson.
          Everyone can read and reply.
        </>
      ),
      diagram: (
        <Nav name={name} forumEnabled={forumEnabled} hi="Discuss" caption="Group discussions" />
      ),
    },
    {
      tour,
      heading: 'Message someone directly',
      body: (
        <>
          <strong>Messages</strong> are to contact one person directly. A blue number on your
          initials shows you have unread messages. Tap your initials, then Messages.
        </>
      ),
      diagram: (
        <>
          <Nav name={name} forumEnabled={forumEnabled} hi="initials" caption="2 unread" badge="2" />
          <Ctl kind="menu" hi badge="2" caption="Then Messages">
            Messages
          </Ctl>
        </>
      ),
    },
    !canEdit && {
      tour,
      heading: 'Want to adapt a lesson?',
      body: (
        <>
          Open the lesson plan on a computer and choose <strong>Request editing access</strong>.
          Your subject administrator decides. The{' '}
          <strong>
            <Link href="/guide">Guide</Link>
          </strong>{' '}
          explains everything else.
        </>
      ),
      diagram: (
        <Row>
          <Ctl kind="btn" hi caption="Asks your administrator">
            Request editing access
          </Ctl>
          <Ctl kind="btn" faded>
            ⤓ PDF
          </Ctl>
          <Ctl kind="btn" faded>
            Share ▾
          </Ctl>
        </Row>
      ),
    },
  ]
  return steps.filter((step): step is TourStep => step !== false)
}

const gradeLabels = (grants: EditingTourGrant[]) =>
  grants.map((grant) => subjectGradeLabel(grant.subject, grant.grade)).join(' and ')

export const editingTourTitle = (grants: EditingTourGrant[]) =>
  `You can now edit ${gradeLabels(grants)}`

export function editingSteps(grants: EditingTourGrant[]): TourStep[] {
  const tour = editingTourTitle(grants)
  const which =
    grants.length === 1
      ? `any ${grants[0].subject} Grade ${grants[0].grade} lesson plan`
      : 'any of these lesson plans'
  return [
    {
      tour,
      heading: 'Start editing',
      body: (
        <>
          Open {which} and choose <strong>Edit</strong>. Editing works on a computer, not on a
          phone.
        </>
      ),
      diagram: (
        <Row>
          <Ctl kind="btn" hi caption="On the lesson page">
            Edit
          </Ctl>
          <Ctl kind="btn" faded>
            ⤓ PDF
          </Ctl>
          <Ctl kind="btn" faded>
            Share ▾
          </Ctl>
        </Row>
      ),
    },
    {
      tour,
      heading: 'Save a version, or a draft',
      body: (
        <>
          <strong>Save as new version</strong> gives your work a version number that other teachers
          can see. <strong>Save as draft</strong> puts unfinished work aside, just for you.
        </>
      ),
      diagram: (
        <Row>
          <Ctl kind="btn" hi caption="Everyone can see it">
            Save as new version
          </Ctl>
          <Ctl kind="btn" hi caption="Only you">
            Save as draft
          </Ctl>
          <Ctl kind="btn" faded>
            Discard changes
          </Ctl>
        </Row>
      ),
    },
    {
      tour,
      heading: 'Pick up where you left off',
      body: (
        <>
          A lesson plan with your draft shows <strong>Continue editing</strong>. The Lessons page
          also reminds you.
        </>
      ),
      diagram: (
        <>
          <Row>
            <Ctl kind="btn" hi caption="Your draft">
              Continue editing
            </Ctl>
          </Row>
          <p className="tour-note">
            Pick up where you left off:{' '}
            <span className="tour-link">Continue editing Cell Structure</span>
          </p>
        </>
      ),
    },
    {
      tour,
      heading: 'Who decides what teachers download',
      body: (
        <>
          Teachers download the <strong>Official</strong> version. Your new version stays yours
          until your subject administrator makes it Official.
        </>
      ),
      diagram: (
        <>
          <Row>
            <span className="tour-line">Lesson version 1.0.0 ·</span>
            <Ctl hi caption="What teachers download">
              Official
            </Ctl>
          </Row>
          <p className="tour-line">Lesson version 1.0.1 · yours</p>
        </>
      ),
    },
  ]
}
