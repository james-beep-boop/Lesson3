import type { ReactNode } from 'react'
import Link from 'next/link'

import type { EditingTourGrant } from '@/lib/editingTour'
import type { UserTypeLabel } from '@/access'
import { DownloadIcon } from '@/components/DocButtons'
import { SlidesIcon } from '@/app/(frontend)/lessons/[id]/PresentationMenu'
import { initials } from '@/lib/initials'
import { PRODUCT_NAME } from '@/lib/productName'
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

/** The ↑ arrow and grey caption under a highlighted control. */
const Caption = ({ text }: { text: string }) => (
  <span className="welcome-nav-arrow">
    <span>↑</span>
    {text}
  </span>
)

/** A drawn control in a look-alike box, for the diagrams that do not copy a real page control. */
function Ctl({
  children,
  kind = 'chip',
  hi = false,
  faded = false,
  caption,
}: {
  children: ReactNode
  kind?: 'chip' | 'btn' | 'input' | 'row'
  hi?: boolean
  faded?: boolean
  caption?: string
}) {
  return (
    <span
      className={`tour-col${kind === 'row' ? ' tour-col--wide' : ''}${faded ? ' tour-faded' : ''}`}
    >
      <span className={`tour-ctl tour-ctl--${kind}${hi ? ' tour-ctl--hi' : ''}`}>{children}</span>
      {caption && <Caption text={caption} />}
    </span>
  )
}

/**
 * A drawn control in the real control's own classes (issue 644), so the miniature cannot drift from
 * the page. A control the page draws once (nav, account menu, lesson bar, action row) uses its class's
 * `tour-` twin (`tour-app-nav`), which the stylesheets give the same rules: the real class names the
 * page's one control, and a page-wide lookup of it must not find the drawing too. Static markup only: a `<span>`, or an `<a>` with no address where the real rule styles
 * `a` (the lesson bar); nothing here can be focused or followed. `hi` is the control the step is
 * about; only it takes a caption.
 */
function Real({
  className = '',
  hi = false,
  faded = false,
  caption,
  anchor = false,
  children,
}: {
  className?: string
  hi?: boolean
  faded?: boolean
  caption?: string
  anchor?: boolean
  children: ReactNode
}) {
  const classes = `${className}${hi ? ' tour-ctl--hi' : ''}${faded ? ' tour-faded' : ''}`.trim()
  const control = anchor ? (
    <a className={classes}>{children}</a>
  ) : (
    <span className={classes}>{children}</span>
  )
  if (!caption) return control
  return (
    <span className="tour-col">
      {control}
      <Caption text={caption} />
    </span>
  )
}

/** A row of look-alike controls. */
const Row = ({ children }: { children: ReactNode }) => <div className="tour-row">{children}</div>

/** What the real header shows this user: the same conditions `AppNav` applies. */
export interface TourHeader {
  /** Discussions are on, so the header shows Discuss. */
  forumEnabled: boolean
  /** The header shows Manage (`canUseAdminPanel`). */
  showManage: boolean
  /** The account menu's first line (`userTypeLabel`). */
  typeLabel: UserTypeLabel
}

/**
 * The top menu as the real header draws it (`AppNav`, `UserMenu`): a grey band with the items at the
 * right, Lessons · [Discuss] · [Manage] · Guide, then the initials. Every item is faded except the
 * highlighted one. `lead` is a caption at the band's left that points along it (the Messages step).
 * The band copies the header's look (`.tour-band`) but not its `.app-header` class, and the menu uses
 * the `tour-` twins of `.app-nav*` and `.user-menu*` (see `Real`).
 */
function TopMenu({
  name,
  header,
  hi,
  caption,
  lead,
  badge,
}: {
  name: string
  header: TourHeader
  hi: 'Lessons' | 'Discuss' | 'initials'
  caption?: string
  lead?: string
  badge?: string
}) {
  const item = (label: 'Lessons' | 'Discuss' | 'Manage' | 'Guide') => (
    <Real
      key={label}
      className="tour-app-nav__link"
      hi={hi === label}
      faded={hi !== label}
      caption={hi === label ? caption : undefined}
    >
      {label}
    </Real>
  )
  return (
    <div className="tour-band">
      {lead && <span className="tour-lead">{lead}</span>}
      <div className="tour-app-nav tour-mini">
        {item('Lessons')}
        {header.forumEnabled && item('Discuss')}
        {header.showManage && item('Manage')}
        {item('Guide')}
        <span className={`tour-user-menu${hi === 'initials' ? '' : ' tour-faded'}`}>
          <Real className="tour-user-menu__avatar" hi={hi === 'initials'}>
            {initials(name)}
            {badge && <span className="tour-user-menu__avatar-badge">{badge}</span>}
          </Real>
        </span>
      </div>
    </div>
  )
}

/**
 * The lesson page's action row (`.export-bar`, drawn as its twin `.tour-export-bar`): an optional first
 * button (Edit) at the left, then PDF (filled), Word and Share ▾ at the right,
 * as `DocButtons` (toolbar) and `ShareMenu` draw them. The page's own margin pushes the group right.
 * On a phone Word hides by the page's own rule. `menu` is the share menu's label: a teacher who cannot
 * edit sees it as More ▾ (issue 922).
 */
function Toolbar({
  lead,
  hi,
  caption,
  menu = 'Share ▾',
}: {
  lead?: string
  hi: 'lead' | 'PDF'
  caption: string
  menu?: 'Share ▾' | 'More ▾'
}) {
  return (
    <div className="tour-export-bar tour-mini">
      {lead && (
        <Real
          className="btn"
          hi={hi === 'lead'}
          faded={hi !== 'lead'}
          caption={hi === 'lead' ? caption : undefined}
        >
          {lead}
        </Real>
      )}
      <span className="doc-buttons tour-doc-buttons--toolbar">
        <Real
          className="btn btn--primary"
          hi={hi === 'PDF'}
          faded={hi !== 'PDF'}
          caption={hi === 'PDF' ? caption : undefined}
        >
          <DownloadIcon />
          PDF
        </Real>
        <span className="btn doc-buttons__word tour-faded">
          <DownloadIcon />
          Word
        </span>
      </span>
      <span className="share-wrap tour-faded">
        <span className="btn">{menu}</span>
      </span>
    </div>
  )
}

export const teacherTourTitle = (name: string) => `Welcome to ${PRODUCT_NAME}, ${name}!`

/**
 * The teacher tour's steps. `canEdit` (an administrator, or a Teacher with editing access) leaves out
 * the last step, "Want to adapt a lesson?", which is about asking for editing access (issue 642).
 * A teacher who cannot edit sees the simpler lesson page (issue 922): More ▾ for Share ▾, a
 * Presentation marker on the lesson row for the row's menu, and the downloads inside the lesson.
 * `header` draws the top menu as this user's real header shows it (issue 644).
 */
export function teacherSteps({
  name,
  canEdit,
  header,
}: {
  name: string
  canEdit: boolean
  header: TourHeader
}): TourStep[] {
  const tour = teacherTourTitle(name)
  const steps: (TourStep | false)[] = [
    {
      tour,
      intro: {
        heading: 'Guided Tour:',
        body: "Here's a quick tour of the main things you can do. It takes about a minute, and you can skip it at any time.",
      },
      heading: 'Find a lesson plan',
      body: (
        <>
          Every lesson plan is under <strong>Lessons</strong>. Search by topic, or narrow the list
          by subject and grade.
        </>
      ),
      diagram: (
        <>
          <TopMenu name={name} header={header} hi="Lessons" caption="Start here" />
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
          {/* The lesson page's jump bar (`.doc-nav`). Lesson 4 drops out where the row would wrap. */}
          <div className="tour-doc-nav tour-mini">
            <Real anchor faded>
              Overview
            </Real>
            <Real className="tour-doc-nav__label" faded>
              Lessons
            </Real>
            <Real className="tour-doc-nav__lesson" anchor hi caption="Or jump to it">
              1
            </Real>
            <Real className="tour-doc-nav__lesson" anchor faded>
              2
            </Real>
            <Real className="tour-doc-nav__lesson" anchor faded>
              3
            </Real>
            <Real className="tour-doc-nav__lesson tour-lesson-last" anchor faded>
              4
            </Real>
          </div>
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
          {canEdit ? (
            <>
              <strong>Share</strong> sends a link or a QR code to a colleague.
            </>
          ) : (
            <>
              <strong>More</strong> has the other documents, and sends the lesson plan to a
              colleague.
            </>
          )}
        </>
      ),
      diagram: (
        <>
          <Toolbar hi="PDF" caption="Download" menu={canEdit ? 'Share ▾' : 'More ▾'} />
          <p className="tour-note tour-word-note">
            On a computer you&apos;ll also see a Word download.
          </p>
        </>
      ),
    },
    {
      tour,
      heading: 'Show it in class',
      body: canEdit ? (
        <>
          Lessons with a presentation have a <strong>Presentation</strong> button on their row.
          Download PowerPoint to present, or PDF to print.
        </>
      ) : (
        <>
          Lessons with a presentation say <strong>Presentation</strong> on their row. Open the
          lesson, then download PowerPoint to present, or PDF to print.
        </>
      ),
      diagram: (
        <div className="tour-mini doc-disclosure__title">
          <span className="presentation-list__title">Lesson 1 · Cell Structure</span>
          {canEdit ? (
            <Real className="btn btn--quiet btn--compact" hi caption="Present">
              Presentation ▾
            </Real>
          ) : (
            // The row's marker as the page draws it: not a button.
            <Real className="lesson-presentation-marker muted" hi caption="Present">
              <SlidesIcon />
              <span>Presentation</span>
            </Real>
          )}
        </div>
      ),
    },
    {
      tour,
      heading: 'Keep your favorites close',
      body: (
        <>
          On the Lessons page, open a strand. Tap the star beside a lesson plan to keep it under{' '}
          <strong>My favorites</strong>.
        </>
      ),
      diagram: (
        // One catalogue row after the teacher opens its strand.
        <div className="tour-mini">
          <div className="strand-head tour-faded">Strand 1: Cell Biology and Biodiversity</div>
          <div className="substrand-list">
            <div className="substrand-row">
              <div className="substrand-main">
                <span className="substrand-link tour-faded">
                  <span className="substrand-num">1.2</span>
                  <span className="substrand-name">Chemicals of Life</span>
                </span>
                <span className="substrand-count tour-faded">9 lessons</span>
                <span className="substrand-actions">
                  <Real className="fav-toggle fav-toggle--label-mobile" hi caption="Tap the star">
                    <span className="fav-toggle__star">☆</span>
                    <span className="fav-toggle__label">Favorite</span>
                  </Real>
                  <span className="doc-buttons tour-faded">
                    <span className="btn btn--quiet btn--compact">PDF</span>
                    <span className="btn btn--quiet btn--compact doc-buttons__word">Word</span>
                  </span>
                </span>
              </div>
            </div>
          </div>
        </div>
      ),
    },
    header.forumEnabled && {
      tour,
      heading: 'Join group discussions',
      body: (
        <>
          <strong>Discuss</strong> is where teachers take part in group discussions about a lesson.
          Everyone can read and reply.
        </>
      ),
      diagram: <TopMenu name={name} header={header} hi="Discuss" caption="Group discussions" />,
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
          <TopMenu name={name} header={header} hi="initials" lead="Tap your initials →" badge="2" />
          {/* The open account menu, hanging under the initials, as `UserMenu` draws it, without the
              email address or the display-name form. Its caption sits on its left, level with Messages. */}
          <div className="tour-menu">
            <span className="tour-lead">2 new messages →</span>
            <div className="tour-user-menu__dropdown tour-mini">
              <span className="tour-user-menu__type">{header.typeLabel}</span>
              <span className="tour-user-menu__item">
                <Real className="tour-menu-hi" hi>
                  Messages
                  <span className="tour-user-menu__badge">2</span>
                </Real>
              </span>
              <span className="tour-user-menu__logout tour-faded">Log Out</span>
            </div>
          </div>
        </>
      ),
    },
    !canEdit && {
      tour,
      heading: 'Want to adapt a lesson?',
      body: (
        <>
          Tap your initials, then <strong>What I teach</strong>, to ask for editing access. You can
          also choose <strong>Ask for editing access</strong> at the foot of a lesson plan. Your
          administrator decides. The{' '}
          <strong>
            <Link href="/guide">Guide</Link>
          </strong>{' '}
          explains everything else.
        </>
      ),
      diagram: (
        <>
          <TopMenu name={name} header={header} hi="initials" lead="Tap your initials →" />
          {/* The open account menu, drawn as on the Messages step with What I teach in Messages'
              place (issue 729), so the caption is level with it. */}
          <div className="tour-menu">
            <span className="tour-lead">Ask here →</span>
            <div className="tour-user-menu__dropdown tour-mini">
              <span className="tour-user-menu__type">{header.typeLabel}</span>
              <span className="tour-user-menu__item">
                <Real className="tour-menu-hi" hi>
                  What I teach
                </Real>
              </span>
              <span className="tour-user-menu__logout tour-faded">Log Out</span>
            </div>
          </div>
        </>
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
          phone. For a presentation, choose <strong>Presentation → Edit presentation</strong> on the
          lesson&apos;s row.
        </>
      ),
      diagram: <Toolbar lead="Edit" hi="lead" caption="On the lesson page" />,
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
