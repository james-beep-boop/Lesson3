import type { ReactNode } from 'react'
import Link from 'next/link'

import type { EditingTourGrant } from '@/lib/editingTour'
import type { UserTypeLabel } from '@/access'
import { DownloadIcon } from '@/components/DocButtons'
import { SlidesIcon } from '@/app/(frontend)/lessons/[id]/PresentationMenu'
import { initials } from '@/lib/initials'
import { CLASSROOM_APP_NAME, PRODUCT_NAME } from '@/lib/productName'
import Wordmark from '@/components/Brand/Wordmark'
import { subjectGradeLabel } from '@/lib/substrand'
import type { TourStep } from './Tour'

/**
 * The teacher tour is shown once per account. The editing-access tour is shown once per newly
 * granted subject-grade. The drawings use the same labels and styles as the page controls.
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

/** A row of drawn buttons. */
const Row = ({ children }: { children: ReactNode }) => <div className="tour-row">{children}</div>

/** What the real header shows this user: the same conditions `AppNav` applies. */
export interface TourHeader {
  /** Discussions are on, so Discuss opens the forum; off, it opens Most edited. The tour says which. */
  forumEnabled: boolean
  /** "Classroom Navigator is installed on this server" is on, so the account menu shows its button. */
  classroomManager: boolean
  /** The header shows Manage (`canUseAdminPanel`). */
  showManage: boolean
  /** The account menu's first line (`userTypeLabel`). */
  typeLabel: UserTypeLabel
}

/**
 * The top menu as the real header draws it (`AppNav`, `UserMenu`): a blue band with the items at the
 * right, Lessons · Discuss · [Manage] · Guide ▾, then the initials. Every item is faded except the
 * highlighted one. Its caption sits under the control it points to.
 * The band copies the header's look (`.tour-band`) but not its `.app-header` class, and the menu uses
 * the `tour-` twins of `.app-nav*` and `.user-menu*` (see `Real`).
 */
function TopMenu({
  name,
  header,
  hi,
  caption,
  badge,
}: {
  name: string
  header: TourHeader
  hi: 'Lessons' | 'Discuss' | 'initials'
  caption?: string
  badge?: string
}) {
  const item = (label: 'Lessons' | 'Discuss' | 'Manage' | 'Guide ▾') => (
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
      <span className="tour-brand tour-mini tour-faded">
        <Wordmark />
      </span>
      <div className="tour-app-nav tour-mini">
        {item('Lessons')}
        {item('Discuss')}
        {header.showManage && item('Manage')}
        {item('Guide ▾')}
        <span className={`tour-user-menu${hi === 'initials' ? '' : ' tour-faded'}`}>
          <Real
            className="tour-user-menu__avatar"
            hi={hi === 'initials'}
            caption={hi === 'initials' ? caption : undefined}
          >
            {initials(name)}
            {badge && <span className="tour-user-menu__avatar-badge">{badge}</span>}
          </Real>
        </span>
      </div>
    </div>
  )
}

/** The lesson page's action bar. The editing-access tour points to Edit. */
function Toolbar({
  canEdit = false,
  highlightEdit = false,
}: {
  canEdit?: boolean
  highlightEdit?: boolean
}) {
  return (
    <div className={`tour-export-bar tour-mini${canEdit ? '' : ' tour-export-bar--simple'}`}>
      {canEdit ? (
        <Real
          className="btn"
          hi={highlightEdit}
          faded={!highlightEdit}
          caption={highlightEdit ? 'On the lesson page' : undefined}
        >
          Edit
        </Real>
      ) : (
        <span className="tour-export-bar__plan-label muted">Lesson plan</span>
      )}
      <span className="doc-buttons tour-doc-buttons--toolbar">
        <Real
          className="btn btn--primary"
          hi={!highlightEdit}
          faded={highlightEdit}
          caption={highlightEdit ? undefined : 'Download'}
        >
          <DownloadIcon />
          PDF
        </Real>
        <span className="btn doc-buttons__word tour-faded">
          <DownloadIcon />
          Word
        </span>
      </span>
      {!canEdit && (
        <span className="share-wrap">
          <span className="btn">
            <SlidesIcon />
            <span className="all-presentations__desktop">All presentations ▾</span>
            <span className="all-presentations__phone">Presentations ▾</span>
          </span>
        </span>
      )}
      <span className={highlightEdit ? 'share-wrap tour-faded' : 'share-wrap'}>
        <span className="btn">{canEdit ? 'Share ▾' : 'More ▾'}</span>
      </span>
    </div>
  )
}

function LibraryDrawing({ siteAdmin }: { siteAdmin: boolean }) {
  return (
    <div className="tour-mini">
      <div className={`tour-lp-views${siteAdmin ? '' : ' tour-lp-views--teaching'}`}>
        <div className="lp-views__switch">
          {!siteAdmin && (
            <span className="lp-views__option" aria-pressed="true">
              My subjects
            </span>
          )}
          <span className="lp-views__option" aria-pressed={siteAdmin}>
            {siteAdmin ? (
              'All lesson plans'
            ) : (
              <span>
                All<span className="lp-views__wide"> subjects</span>
              </span>
            )}
          </span>
          <span className="lp-views__option">
            {siteAdmin ? (
              'My favourites'
            ) : (
              <>
                <span className="lp-views__wide">My favourites</span>
                <span className="lp-views__phone">Favourites</span>
              </>
            )}
          </span>
        </div>
        <span className="lp-views__count muted">1 plan</span>
      </div>
      {!siteAdmin && (
        <p className="lp-teaching muted">
          Your subjects: Biology Grade 10 · <span className="tour-link">Change</span>
        </p>
      )}
      <div className="strand-head tour-faded">Strand 1: Cell Biology and Biodiversity</div>
      <div className="substrand-list">
        <div className="substrand-row">
          <div className="substrand-main">
            <span className="substrand-link tour-faded">
              <span className="substrand-num">1.2</span>
              <span className="substrand-name">Chemicals of Life</span>
            </span>
            <span className="substrand-count tour-faded">9 lessons · 2 presentations</span>
            <span className="substrand-actions">
              <Real className="fav-toggle fav-toggle--label-mobile" hi caption="Tap the star">
                <span className="fav-toggle__star">☆</span>
                <span className="fav-toggle__label">Favourite</span>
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
  )
}

function PresentationDrawing({ canEdit }: { canEdit: boolean }) {
  if (canEdit) {
    return (
      <div className="tour-mini doc-disclosure__title">
        <span className="presentation-list__title tour-faded">Lesson 1 · Chemicals of Life</span>
        <Real className="btn btn--quiet btn--compact" hi caption="Show in class">
          <SlidesIcon className="btn__icon presentation-menu__icon" />
          <span className="presentation-menu__word">Presentation ▾</span>
        </Real>
      </div>
    )
  }
  return (
    <div className="tour-mini tour-open-lesson doc-disclosure">
      <div className="doc-disclosure__title tour-faded">
        <span className="presentation-list__title">Lesson 1 · Chemicals of Life</span>
        <span className="lesson-presentation-marker muted">
          <SlidesIcon />
          <span>Presentation</span>
        </span>
      </div>
      <div className="disc-notice lesson-presentation">
        <div className="lesson-presentation__actions">
          <strong className="lesson-presentation__title">
            <SlidesIcon />
            Lesson 1 presentation
          </strong>
          <div className="lesson-presentation__downloads">
            <span className="btn btn--quiet btn--compact">PDF</span>
            <Real className="btn btn--quiet btn--compact" hi caption="Show in class">
              PowerPoint
            </Real>
            <span className="btn btn--quiet btn--compact">Teacher aids</span>
          </div>
          <Real className="btn fav-toggle fav-toggle--labeled">
            <span className="fav-toggle__star" aria-hidden="true">
              ☆
            </span>
            <span className="fav-toggle__label">Favourite</span>
          </Real>
          <a className="tour-link">Message a colleague about it</a>
        </div>
      </div>
    </div>
  )
}

const teacherTourTitle = (name: string) => `Welcome to ${PRODUCT_NAME}, ${name}!`

/** Everyone takes the teacher tour first. The drawings show the controls they can use. */
export function teacherSteps({ name, header }: { name: string; header: TourHeader }): TourStep[] {
  const tour = teacherTourTitle(name)
  const siteAdmin = header.typeLabel === 'Site administrator'
  // Manage is available to Site Administrators and people with an editing or administration grant.
  const canEdit = header.showManage
  const steps: (TourStep | false)[] = [
    {
      tour,
      heading: 'Guided Tour',
      body: 'A quick tour of the main things you can do.',
      diagram: <TopMenu name={name} header={header} hi="Lessons" caption="Start here" />,
    },
    {
      tour,
      heading: 'Find your lesson plans',
      body: (
        <>
          {siteAdmin ? (
            <>
              Open <strong>All lesson plans</strong> to browse by subject and grade.
            </>
          ) : (
            <>
              Use <strong>My subjects</strong> for the subjects and grades you teach, or{' '}
              <strong>All subjects</strong> to see everything.
            </>
          )}{' '}
          Choose the star beside a plan to keep it under <strong>My favourites</strong>.
        </>
      ),
      diagram: <LibraryDrawing siteAdmin={siteAdmin} />,
    },
    {
      tour,
      heading: 'Open a plan and download it',
      body: canEdit ? (
        <>
          Choose a plan’s name to open it. Choose <strong>PDF</strong> to read or print, or{' '}
          <strong>Word</strong> on a computer. Open <strong>Share</strong> for other documents,
          presentations or to send the plan to a colleague.
          {!siteAdmin && (
            <>
              {' '}
              On plans you can’t edit, use <strong>More</strong> for other documents and{' '}
              <strong>All presentations</strong> for the whole set.
            </>
          )}
        </>
      ) : (
        <>
          Choose a plan’s name to open it. Beside <strong>Lesson plan</strong>, choose{' '}
          <strong>PDF</strong> to read or print, or <strong>Word</strong> on a computer. Open{' '}
          <strong>All presentations</strong> and choose PDF for the whole set. Open{' '}
          <strong>More</strong> for other documents or to send the plan to a colleague.
        </>
      ),
      diagram: (
        <>
          <Toolbar canEdit={canEdit} />
          <div className="tour-doc-nav tour-mini tour-faded">
            <Real anchor>Overview</Real>
            <Real className="tour-doc-nav__label">Lessons</Real>
            {[1, 2, 3, 4].map((n) => (
              <Real key={n} className="tour-doc-nav__lesson" anchor>
                {n}
              </Real>
            ))}
          </div>
          <p className="tour-note tour-word-note">On a computer you’ll also see a Word download.</p>
        </>
      ),
    },
    {
      tour,
      heading: 'Show it in class',
      body: canEdit ? (
        <>
          Open <strong>Presentation</strong> on the lesson’s row. Under <strong>Download</strong>,
          choose <strong>PPTX</strong> to present or <strong>PDF</strong> to print. Choose{' '}
          <strong>.zip</strong> beside <strong>Teacher aids</strong> for the teacher notes.
          {!siteAdmin && (
            <> If the row shows a Presentation marker, open the lesson to find its downloads.</>
          )}
        </>
      ) : (
        <>
          Open a lesson with a <strong>Presentation</strong> marker. In the box at the top of the
          lesson, choose <strong>PowerPoint</strong> to present or <strong>PDF</strong> to print.
          Choose <strong>Teacher aids</strong> to get the teacher notes and any handouts.
        </>
      ),
      diagram: <PresentationDrawing canEdit={canEdit} />,
    },
    header.forumEnabled
      ? {
          tour,
          heading: 'Join group discussions',
          body: (
            <>
              <strong>Discuss</strong> is where teachers take part in group discussions about a
              lesson. Everyone can read and reply. <strong>Note for later</strong> on a lesson keeps
              a private note you can post later.
            </>
          ),
          diagram: <TopMenu name={name} header={header} hi="Discuss" caption="Group discussions" />,
        }
      : {
          tour,
          heading: 'See what teachers change most',
          body: (
            <>
              <strong>Discuss</strong> shows the parts of lessons teachers change most, and why.
            </>
          ),
          diagram: <TopMenu name={name} header={header} hi="Discuss" caption="Most edited" />,
        },
    header.classroomManager && {
      tour,
      heading: `Go to ${CLASSROOM_APP_NAME}`,
      body: (
        <>
          {CLASSROOM_APP_NAME} has no sign-in of its own. You sign in here, then tap your initials
          and choose <strong>Go to {CLASSROOM_APP_NAME}</strong>. It opens in a new tab.
        </>
      ),
      diagram: (
        <>
          <TopMenu name={name} header={header} hi="initials" caption="Tap your initials" />
          {/* The open account menu, cropped to the account type, the blue button and what follows it.
              The button's look comes from the real one's rule through `.tour-user-menu`. */}
          <div className="tour-menu">
            <span className="tour-lead">Opens in a new tab →</span>
            <span className="tour-user-menu">
              <span className="tour-user-menu__dropdown tour-mini">
                <span className="tour-user-menu__type">{header.typeLabel}</span>
                <Real className="btn btn--primary tour-user-menu__classroom" hi>
                  Go to {CLASSROOM_APP_NAME}
                </Real>
                <span className="tour-user-menu__item tour-faded">Messages</span>
                <span className="tour-user-menu__logout tour-faded">Log out</span>
              </span>
            </span>
          </div>
        </>
      ),
    },
    {
      tour,
      heading: 'Message someone directly',
      body: (
        <>
          <strong>Messages</strong> are to contact one person directly. A number on your initials
          shows you have unread messages. Tap your initials, then Messages. Open the{' '}
          <Link href="/guide">Guide</Link> for more help.
        </>
      ),
      diagram: (
        <>
          <TopMenu
            name={name}
            header={header}
            hi="initials"
            caption="Tap your initials"
            badge="2"
          />
          {/* Crop the open account menu to the account type and navigation. */}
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
              {!siteAdmin && <span className="tour-user-menu__item tour-faded">What I teach</span>}
              <span className="tour-user-menu__logout tour-faded">Log out</span>
            </div>
          </div>
        </>
      ),
    },
  ]
  const visibleSteps = steps.filter((step): step is TourStep => Boolean(step))
  visibleSteps[0].afterDiagram = (
    <div className="tour-overview">
      <p className="tour-overview__title">In this tour</p>
      <ol>
        {visibleSteps.slice(1).map((step) => (
          <li key={step.heading}>{step.heading}</li>
        ))}
      </ol>
    </div>
  )
  return visibleSteps
}

const gradeLabels = (grants: EditingTourGrant[]) =>
  grants.map((grant) => subjectGradeLabel(grant.subject, grant.grade)).join(' and ')

const editingTourTitle = (grants: EditingTourGrant[]) => `You can now edit ${gradeLabels(grants)}`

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
          Open {which} and choose <strong>Edit</strong>. Edit lesson plans on a computer. For a
          presentation, choose <strong>Presentation → Edit presentation</strong> on the
          lesson&apos;s row. You can edit presentations on a phone too, but a computer is easier.
        </>
      ),
      diagram: <Toolbar canEdit highlightEdit />,
    },
    {
      tour,
      heading: 'Save a version, or a draft',
      body: (
        <>
          <strong>Save as new version</strong> gives your work a version number. Other teachers with
          editing access for that subject and grade can open the saved version.{' '}
          <strong>Save as draft</strong> puts unfinished work aside, just for you.
        </>
      ),
      diagram: (
        <Row>
          <Real className="btn btn--primary" hi caption="Saved version">
            Save as new version
          </Real>
          <Real className="btn" hi caption="Only you">
            Save as draft
          </Real>
          <Real className="btn" faded>
            More ▾
          </Real>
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
            <Real className="btn" hi caption="Your draft">
              Continue editing
            </Real>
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
          In the subjects and grades you can now edit, lesson pages show version numbers. When there
          is more than one version, open <strong>Versions &amp; details</strong> for the versions
          chip and <strong>Compare</strong>. The chip opens the list of saved versions. You’ll also
          see it beside plans in Lessons. Use Compare to see what changed. Teachers download the{' '}
          <strong>Official</strong> version. Your Subject-grade administrator can make a saved
          version Official.
        </>
      ),
      diagram: (
        <div className="tour-mini">
          <p className="lesson-context">
            Lesson version 1.0.0 ·{' '}
            <Real className="official-tag" hi caption="What teachers download">
              Official
            </Real>
          </p>
          <div className="tour-lesson-details">
            <div className="tour-versions-summary">Versions &amp; details</div>
            <div className="lesson-details__versions">
              <span className="btn btn--quiet">2 versions ▾</span>
              <span className="btn">Compare</span>
            </div>
          </div>
        </div>
      ),
    },
  ]
}
