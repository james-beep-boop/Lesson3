import {
  CLASSROOM_APP_NAME,
  PRODUCT_NAME,
  SUITE_NAME,
  UPDATE_GUIDE_SECTION,
} from '@/lib/productName'
import React from 'react'
import Link from 'next/link'
import { LINKABLE_FIELD_LIST } from '@/lib/frameworkProse'

import PageHeader from '@/components/PageHeader'
import AppVersion from '@/components/AppVersion'
import OutsideSiteLink from '@/components/OutsideSiteLink'
import { GuideAccordion, GuideAccordionPanel, GuideRevealLink } from '@/components/Guide/Accordion'
import RolesChart from '@/components/Guide/RolesChart'
import { OpenInManage } from '@/components/Guide/OpenInManage'
import { TechnicianGuideLink } from '@/components/Guide/TechnicianGuideLink'
import { RoleChip } from '@/components/Guide/RoleChips'
import { editLessonPlan } from '@/components/Guide/steps/editLessonPlan'
import { editPresentation } from '@/components/Guide/steps/editPresentation'
import { addTeachers } from '@/components/Guide/steps/addTeachers'
import { manageColleagues } from '@/components/Guide/steps/manageColleagues'
import { manageServer } from '@/components/Guide/steps/manageServer'
import { stepGuidePath, type StepGuide } from '@/components/Guide/steps/stepGuide'
import { computeGuideAvailablePanels } from '@/components/Guide/availability'
import {
  resolveGuidePanelState,
  withAncestors,
  type GuidePanelId,
} from '@/components/Guide/panelState'
import { isSiteAdmin } from '@/access'
import { requireUser } from '@/lib/session'
import { hasRolesAccessGroups } from '@/lib/editorGroups'
import { systemFlagsForRender } from '@/lib/systemFlags'
import { TEACHING_PATH } from '@/lib/teachingGrid'
import { updateBrowserEnabled } from '@/lib/updateJobs'
import MenuHeading from '../lessons/[id]/MenuHeading'
import { MenuFormatRow, MenuGroup } from '../lessons/[id]/MenuLayout'

export const metadata = { title: 'Guide' }

type UserGuidePageProps = {
  searchParams: Promise<Record<string, string | string[] | undefined>>
}

/**
 * The cards under the intro, one per top-level section. Manage comes first: only administrators see
 * it, and it is the card they reach for. Everyone else sees the rest in this order (issue 742; issue 767).
 */
const TASK_CARDS: { id: GuidePanelId; title: string; text: string }[] = [
  { id: 'manage', title: 'Manage', text: 'People, uploads and Official versions.' },
  { id: 'find', title: 'Find and read', text: 'Search the library and open a lesson.' },
  {
    id: 'materials',
    title: 'Open and download teaching materials',
    text: 'Download the plan, presentation and handouts.',
  },
  { id: 'adapt', title: 'Adapt a lesson', text: 'Edit plans and presentations, save versions.' },
  { id: 'talk', title: 'Talk to colleagues', text: 'Messages and discussions.' },
  { id: 'who', title: 'Who can do what', text: 'The three kinds of account.' },
  {
    id: 'role-notes',
    title: 'Working together',
    text: 'The example chart and good-to-know facts.',
  },
]

const StepGuideLink = ({ guide }: { guide: StepGuide }) => (
  <p>
    <Link href={stepGuidePath(guide)}>Step by step: {guide.title}</Link>
  </p>
)

const EDITORS = ['edit', 'sga', 'site'] as const
const ADMINS = ['sga', 'site'] as const

export default async function UserGuidePage({ searchParams }: UserGuidePageProps) {
  const [{ payload, user }, params] = await Promise.all([requireUser(), searchParams])
  const [flags, rolesAccess] = await Promise.all([
    systemFlagsForRender(payload),
    // Manage shows Roles & Access only when there is a subject-grade to show in it.
    hasRolesAccessGroups(payload, user),
  ])
  const available = computeGuideAvailablePanels(user, flags)
  const { open, focusTarget } = resolveGuidePanelState(params, available)
  const can = (id: GuidePanelId) => available.includes(id)
  const plainTeacher = !can('who')
  const everyone = plainTeacher ? undefined : (['all'] as const)

  return (
    <article className="guide">
      <header className="guide-intro">
        <PageHeader title={PRODUCT_NAME} />
        <p>
          {PRODUCT_NAME} and {CLASSROOM_APP_NAME} together make {SUITE_NAME}. You use one account
          for both.
        </p>
        {plainTeacher ? (
          <>
            <p>Choose what you want to do.</p>
            <p>
              Use <strong>Lessons</strong> to find your lesson plans, a <strong>lesson page</strong>{' '}
              to download and share one plan, and <strong>Messages</strong> to contact a colleague.
            </p>
          </>
        ) : (
          <>
            <p>
              Choose what you want to do. Each task shows who can do it. You only see steps for
              tasks you can do. Some editing and administrator tasks are limited to particular
              subjects and grades.
            </p>
            <p>
              Use <strong>Lessons</strong> to find plans, a <strong>lesson page</strong> to read,
              edit and share one plan, and <strong>Messages</strong> to contact other people with{' '}
              {PRODUCT_NAME} accounts. Use <strong>Manage</strong> to find your drafts and saved
              versions. Administrators also use Manage for editing access and uploads. Only Site
              administrators use it for accounts and school settings.
            </p>
          </>
        )}
        <p>
          Open the <strong>Guide</strong> menu and choose{' '}
          <strong>Take the guided tour again</strong>.
        </p>
      </header>

      {/* When available, Who can do what opens on arrival as well as any linked task. */}
      <GuideAccordion
        available={available}
        initialOpen={withAncestors(plainTeacher ? open : ['who', ...open])}
        focusTarget={focusTarget}
      >
        <nav className="guide-tasks" aria-label="Tasks">
          {TASK_CARDS.filter(({ id }) => can(id)).map(({ id, title, text }) => (
            <GuideRevealLink key={id} target={id} className="guide-task">
              <strong>{title}</strong>
              <span>{text}</span>
            </GuideRevealLink>
          ))}
        </nav>

        <div className="guide-accordion">
          {can('who') && (
            <GuideAccordionPanel
              id="who"
              title="Who can do what"
              subtitle="There are three kinds of account."
            >
              <div className="guide-roles">
                <div className="guide-role">
                  <RoleChip kind="all" />
                  <p>
                    <strong>Teacher.</strong> Find, read, download and print every Official lesson
                    plan, and discuss them with colleagues.
                  </p>
                  <div className="guide-role__editing-access">
                    <RoleChip kind="edit" />
                    <p>
                      With editing access, you can edit lesson plans and presentations for the
                      subjects you teach.
                    </p>
                  </div>
                </div>
                <div className="guide-role">
                  <RoleChip kind="sga" />
                  <p>
                    <strong>Subject-grade administrator.</strong> Makes versions Official, changes
                    structure and answer keys, and gives editing access, for one subject and grade.
                  </p>
                </div>
                <div className="guide-role">
                  <RoleChip kind="site" />
                  <p>
                    <strong>Site administrator.</strong> Everything, across the whole site:
                    accounts, uploads and settings.
                  </p>
                </div>
              </div>
              <p className="guide-more">
                These labels appear beside every task below.{' '}
                <GuideRevealLink target="role-notes">
                  See the example chart of how roles fit together
                </GuideRevealLink>{' '}
                ·{' '}
                <GuideRevealLink target="role-notes">
                  How teachers and administrators work together
                </GuideRevealLink>
              </p>
            </GuideAccordionPanel>
          )}

          {can('find') && (
            <GuideAccordionPanel
              id="find"
              title="Find and read"
              legacyAnchors={['teachers']}
              subtitle="Sign in, search the library, open a lesson, save favourites."
              who={everyone}
            >
              {can('find.sign-in') && (
                <GuideAccordionPanel
                  id="find.sign-in"
                  title="Sign in or manage your account"
                  who={everyone}
                >
                  <p>
                    If your Site administrator added you, you get a code on a sign-in sheet. To sign
                    in the first time:
                  </p>
                  <ol className="guide-steps">
                    <li>Connect to the school Wi-Fi (the ARES network).</li>
                    <li>
                      Open the address on the sheet, or scan its QR code with your phone. The
                      sign-in page opens.
                    </li>
                    <li>
                      Enter your email. Type your code as the password.{' '}
                      {flags.classroomManager ? (
                        <>
                          Under <em>Sign in and go to</em>, choose <em>{CLASSROOM_APP_NAME}</em> or{' '}
                          <em>{PRODUCT_NAME}</em>.
                        </>
                      ) : (
                        <>
                          Choose <em>Sign in</em>.
                        </>
                      )}
                    </li>
                    <li>
                      <em>Choose your password</em> opens. Check your name. Type a new password with
                      at least 8 characters in both password boxes. Use a password that is different
                      from your code.{' '}
                      {flags.classroomManager ? (
                        <>
                          Under <em>Confirm and go to</em>, choose the app you want to open.
                        </>
                      ) : (
                        <>
                          Choose <em>Save and sign in</em>.
                        </>
                      )}{' '}
                      You are signed in, and <em>What do you teach?</em> opens.
                    </li>
                  </ol>
                  <p>
                    From then on, sign in with your email and your new password. The code works only
                    once. Ask for a new code if yours has expired or stopped working after five
                    wrong tries. You can also use your code at <em>First time? Use your code</em> on
                    the sign-in page.
                  </p>
                  <p>To create and use your own account:</p>
                  <ol className="guide-steps">
                    <li>
                      Choose the <em>Create an account</em> tab on the sign-in page and fill in your
                      details.
                    </li>
                    <li>
                      If the form asks you to get approval, tell your school’s Site Administrator
                      you have signed up. Sign in once they approve your account.
                    </li>
                    <li>
                      If the form says you will get a link by email, open it before you sign in. If
                      the email does not arrive, ask your Site Administrator to approve your
                      account.
                    </li>
                    <li>
                      If you forget your password, open <em>Forgot password?</em> and follow the
                      steps on that page.
                    </li>
                    <li>
                      If email is unavailable, your Site Administrator can create a reset link and
                      give it to you directly. Scan the QR code with your phone on the school Wi-Fi.
                      On a laptop, ask for the short code and enter it with your email on{' '}
                      <em>Forgot password?</em>.
                    </li>
                  </ol>
                  <p>
                    To change the name other people see on your messages and posts, open the menu
                    under your initials (top right) and choose <em>Change display name</em>. Type
                    the name under <em>Display name</em>, then choose <em>Save</em>. Choose{' '}
                    <em>Cancel</em> to keep the old name.
                  </p>
                  <p>
                    For security, your session ends after a while and signs you out automatically.
                    Sign in again to continue.
                  </p>
                  {/* Only while "Classroom Navigator is installed on this server" is on (issue 1088). */}
                  {flags.classroomManager && (
                    <>
                      <p>When both apps are installed, enter your email and password.</p>
                      <ul className="guide-list">
                        <li>
                          Under <em>Sign in and go to</em>, choose <em>{CLASSROOM_APP_NAME}</em> or{' '}
                          <em>{PRODUCT_NAME}</em>.
                        </li>
                        <li>
                          This browser remembers your choice for next time. Press Enter to use that
                          choice.
                        </li>
                        <li>
                          Already signed in? Open the menu under your initials (top right) and
                          choose the blue <em>Go to {CLASSROOM_APP_NAME}</em> button.{' '}
                          {CLASSROOM_APP_NAME} opens in a new tab, and {PRODUCT_NAME} stays open in
                          this one.
                        </li>
                        <li>
                          If you are choosing your first password, choose an app under{' '}
                          <em>Confirm and go to</em>.
                        </li>
                        <li>
                          If {PRODUCT_NAME} asks <em>What do you teach?</em> when you first sign in,
                          answer it or choose <em>Skip for now</em>. Your chosen app opens after
                          that.
                        </li>
                      </ul>
                    </>
                  )}
                </GuideAccordionPanel>
              )}

              {can('find.read') && (
                <GuideAccordionPanel id="find.read" title="Find and read a lesson" who={everyone}>
                  <ol className="guide-steps">
                    <li>
                      Open <em>Lessons</em> to find your lesson plans.
                    </li>
                    {!isSiteAdmin(user) && (
                      <>
                        <li>
                          Choose <em>My subjects</em> to see the subjects and grades you teach.
                          Choose <em>Change</em> to update the list in <em>What I teach</em>.
                        </li>
                        <li>
                          If you have not saved any subjects, Lessons opens on <em>All subjects</em>
                          . This browser remembers the last tab you chose.
                        </li>
                      </>
                    )}
                    <li>
                      Search by topic in the search box. Use the Subject and Grades filters on{' '}
                      <em>{isSiteAdmin(user) ? 'All lesson plans' : 'All subjects'}</em> to narrow
                      the full list.
                    </li>
                    <li>
                      Plans are grouped by subject and grade, then by strand and sub-strand. Open a
                      strand to see its plans. This browser remembers the strands you leave open.
                    </li>
                    <li>Choose the plan’s name to open it. Choose a lesson to read it.</li>
                    <li>
                      Open <em>Versions &amp; details</em> to see when the plan was last updated and
                      how many lessons and presentations it has.
                    </li>
                  </ol>
                  {!plainTeacher && (
                    <>
                      <p>Each plan opens at its Official version, the version approved for use.</p>
                      <p>
                        If you can edit the plan, you see its version number. When ARES supplies a
                        release date, it appears beside the version number. For example,{' '}
                        <strong>2.0.0 · ARES release 14 Nov 2026</strong>.
                      </p>
                      <p>
                        If you can edit the plan and an upload changes the Official version, a
                        notice shows for 30 days. It gives the day of the update and the uploader’s
                        name if known. When you can see the earlier Official in{' '}
                        <em>Versions &amp; details</em>, the notice gives its version number.
                      </p>
                      <p>
                        If you can edit the plan, <em>Versions &amp; details</em> also shows who
                        saved it, the version it is based on, and when it was created and last
                        modified. When the plan has more than one version, it also holds the
                        versions list and <em>Compare</em>.
                      </p>
                    </>
                  )}
                </GuideAccordionPanel>
              )}

              {can('find.favorites') && (
                <GuideAccordionPanel id="find.favorites" title="Save a favourite" who={everyone}>
                  <ol className="guide-steps">
                    <li>
                      Select the star on a library row or choose <em>☆ Favourite</em> on the lesson
                      page.
                    </li>
                    <li>
                      To save a presentation, open the lesson’s <em>Presentation</em> menu and
                      choose <em>Favourite</em>.
                    </li>
                    <li>
                      On the home page, choose <em>My favourites</em> to see both lesson plans and
                      presentations. You can search or filter the list by subject and grade.
                    </li>
                    <li>
                      Choose a presentation to open its lesson with the <em>Presentation</em> menu
                      open.
                    </li>
                    <li>
                      Select the filled star to remove a lesson plan or presentation from the list.
                    </li>
                  </ol>
                  <p>
                    Favourites are private. Teachers see the current Official version when one is
                    promoted.
                    {!plainTeacher && (
                      <>
                        {' '}
                        With editing access, a favourite stays on the version you chose.{' '}
                        {PRODUCT_NAME} marks it <code>vX (pinned)</code>.
                      </>
                    )}
                  </p>
                  <p>
                    Without editing access, your star follows the Official presentation when it
                    changes.
                  </p>
                  {!plainTeacher && (
                    <p>
                      To keep a version with your speaker notes, save it as a new version and choose{' '}
                      <em>Favourite</em> beside its version number or in{' '}
                      <em>Manage → Presentations → Your saved versions</em>. Starring another
                      version moves your star. Open the lesson’s <em>Presentation</em> menu and look
                      under <em>Your favourite</em> for its PowerPoint and PDF. If a newer Official
                      comes out, the menu and <em>Your saved versions</em> show a link to open it.
                      Your star stays on the version you chose.
                    </p>
                  )}
                </GuideAccordionPanel>
              )}

              {can('find.request-editing') && (
                <GuideAccordionPanel
                  id="find.request-editing"
                  title="Ask for editing access"
                  who={everyone}
                >
                  <ol className="guide-steps">
                    <li>
                      On your first sign-in, tick your subjects and grades under{' '}
                      <em>What do you teach?</em>
                    </li>
                    <li>
                      Choose <em>Save</em> to remember those subjects and grades, or{' '}
                      <em>Skip for now</em> to do this later.
                    </li>
                    <li>
                      If <em>Would you also like to help edit?</em> appears, tick where you want to
                      help and choose <em>Ask for editing access</em>. Choose <em>No thanks</em> to
                      keep your subjects and carry on.
                    </li>
                    <li>
                      Open <em>What I teach</em> from the account menu to change your saved choices.
                    </li>
                  </ol>
                  <p>
                    Is your subject or grade missing? Choose <em>Message the Site Administrator</em>
                    , write a short note and choose <em>Send message</em>.
                  </p>
                  <p>
                    Until lesson plans arrive for a grade, it is grey on a computer and hidden on a
                    phone. A note below the table names any hidden grades. You can use every lesson
                    plan either way. When an administrator approves your request, you get a Message.
                  </p>
                  <p>
                    Choose <em>Ask for editing access</em> at the foot of a lesson page to send a
                    message to the administrators. While your request for that subject and grade is
                    waiting, the lesson page shows <em>Editing access requested</em>. If an
                    administrator refuses a request, you can ask again.
                  </p>
                  {!plainTeacher && (
                    <p>
                      <GuideRevealLink target="who">
                        See what editing access lets you do
                      </GuideRevealLink>
                      .
                    </p>
                  )}
                </GuideAccordionPanel>
              )}
            </GuideAccordionPanel>
          )}

          {can('materials') && (
            <GuideAccordionPanel
              id="materials"
              title="Open and download teaching materials"
              legacyAnchors={['teach']}
              subtitle="What comes with each lesson, how to download it, and how to present it."
              who={everyone}
            >
              {can('materials.kit') && (
                <GuideAccordionPanel
                  id="materials.kit"
                  title="What comes with a lesson"
                  legacyAnchors={['teach.kit']}
                  who={everyone}
                >
                  <p>
                    Each lesson can come with these files. Not every lesson has all of them yet.
                  </p>
                  <table className="guide-table">
                    <thead>
                      <tr>
                        <th scope="col">File</th>
                        <th scope="col">Who it is for</th>
                        <th scope="col" className="guide-hide-phone">
                          Where to find it
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>
                          <strong>Lesson plan</strong> (PDF, Word)
                        </td>
                        <td className="guide-table__for">Teacher</td>
                        <td className="guide-hide-phone">
                          <em>PDF</em> and <em>Word</em> beside <em>Lesson plan</em>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Presentation</strong> (PowerPoint, PDF)
                        </td>
                        <td className="guide-table__for">Projector</td>
                        <td className="guide-hide-phone">
                          The presentation box at the top of the opened lesson
                          {!plainTeacher && (
                            <>
                              , or the <em>Presentation</em> menu on the lesson’s row if you can
                              edit the plan
                            </>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Teacher notes</strong>, with answers
                        </td>
                        <td className="guide-table__for">Teacher only</td>
                        <td className="guide-hide-phone">
                          <em>Teacher aids</em> in the presentation box
                          {!plainTeacher && (
                            <>
                              , or in the <em>Presentation</em> menu on the lesson’s row if you can
                              edit the plan
                            </>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Handouts</strong> and student sheets
                        </td>
                        <td className="guide-table__for">Students (photocopy)</td>
                        <td className="guide-hide-phone">
                          <em>Teacher aids</em> in the presentation box
                          {!plainTeacher && (
                            <>
                              , or in the <em>Presentation</em> menu on the lesson’s row if you can
                              edit the plan
                            </>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Quick Check</strong>
                        </td>
                        <td className="guide-table__for">Students</td>
                        <td className="guide-hide-phone">
                          <em>More → Other documents</em>
                          {!plainTeacher && (
                            <>
                              , or <em>Supporting documents</em> in <em>Lessons</em> if you can edit
                              the plan
                            </>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Answer Key</strong>
                        </td>
                        <td className="guide-table__for">Teacher only</td>
                        <td className="guide-hide-phone">
                          <em>More → Other documents</em>
                          {!plainTeacher && (
                            <>
                              , or <em>Supporting documents</em> in <em>Lessons</em> if you can edit
                              the plan
                            </>
                          )}
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Student Summary Table</strong>
                        </td>
                        <td className="guide-table__for">Students</td>
                        <td className="guide-hide-phone">
                          <em>More → Other documents</em>
                        </td>
                      </tr>
                      <tr>
                        <td>
                          <strong>Compact Teacher Guide</strong>
                        </td>
                        <td className="guide-table__for">Teacher</td>
                        <td className="guide-hide-phone">
                          <em>More → Other documents</em>
                        </td>
                      </tr>
                    </tbody>
                  </table>
                  <p>
                    Use the Compact Teacher Guide for a unit overview and a quick reference for each
                    lesson. Give students the blank Student Summary Table to fill in what they
                    observed, learned and can explain.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('materials.present') && (
                <GuideAccordionPanel
                  id="materials.present"
                  title="Download and present a presentation"
                  legacyAnchors={['teach.present']}
                  who={everyone}
                >
                  <ol className="guide-steps">
                    <li>Open the lesson plan and find the lesson in the list.</li>
                    <li>
                      Look for the small picture of a screen on the lesson’s row. Open that lesson.
                    </li>
                    <li>
                      In the presentation box at the top, choose <em>PowerPoint</em> to present or{' '}
                      <em>PDF</em> to read or print.
                    </li>
                  </ol>
                  <p>
                    If Chrome says that a file from {PRODUCT_NAME} is insecure, press{' '}
                    <strong>Keep</strong>. This is normal on the school server, for any file you
                    download from it. On other websites, be careful with this warning.
                  </p>
                  <p>
                    Choose <em>Teacher aids</em> to get the teacher notes. If the lesson has
                    handouts, their answer keys or reference figures, you get those too. Keep the
                    teacher notes for your own use.
                  </p>
                  {!plainTeacher && (
                    <>
                      <p>
                        If you can edit the plan, use <em>Presentation → Download</em> on the
                        lesson’s row. Choose <em>PPTX</em> or <em>PDF</em> for the presentation, or{' '}
                        <em>.zip</em> beside <em>Teacher aids</em>.
                      </p>
                      <figure className="guide-diagram">
                        <div className="guide-diagram__row">
                          <span className="guide-diagram__title">Lesson 3 · Cell structure</span>
                          <span className="btn btn--quiet btn--compact">Presentation ▾</span>
                        </div>
                        <div className="guide-diagram__menu">
                          <MenuHeading
                            subStrandName="Cell structure"
                            left="Lesson 3"
                            semver="1.0.0"
                          />
                          <MenuGroup>
                            <span className="guide-diagram__menu-link">Edit presentation</span>
                          </MenuGroup>
                          <MenuGroup label="Download">
                            <MenuFormatRow label="Presentation">
                              <span className="btn btn--quiet btn--compact">PDF</span>
                              <span className="btn btn--quiet btn--compact guide-diagram__item--hi">
                                PPTX
                              </span>
                            </MenuFormatRow>
                            <MenuFormatRow label="Teacher aids">
                              <span className="btn btn--quiet btn--compact">.zip</span>
                            </MenuFormatRow>
                          </MenuGroup>
                          <MenuGroup label="Discuss">
                            <span className="guide-diagram__menu-link">Message a colleague</span>
                          </MenuGroup>
                        </div>
                        <figcaption>The Presentation menu when you can edit the plan.</figcaption>
                      </figure>
                    </>
                  )}
                  <div className="guide-box">
                    <h4>Tips for presenting</h4>
                    <ul className="guide-list">
                      <li>
                        <strong>PowerPoint or PDF?</strong> Use PowerPoint on a laptop with a
                        projector. Use the PDF if the computer has no PowerPoint. The PDF shows only
                        what the class sees.
                      </li>
                      <li>
                        <strong>Keep your notes off the projector.</strong> In PowerPoint, use
                        Presenter View so the speaker notes stay on your laptop screen. Each
                        teacher-only slide near the start is hidden, so the slideshow skips it.
                      </li>
                      <li>
                        <strong>No internet needed.</strong> Download before class. A downloaded
                        file works anywhere, but links to videos on the school server work only on
                        the school network.
                      </li>
                    </ul>
                  </div>
                </GuideAccordionPanel>
              )}

              {can('materials.share') && (
                <GuideAccordionPanel
                  id="materials.share"
                  title="Email or share documents"
                  legacyAnchors={['teach.share']}
                  who={everyone}
                >
                  <ol className="guide-steps">
                    <li>
                      On the lesson page, choose <em>PDF</em> beside <em>Lesson plan</em> to open a
                      copy in a new tab. Choose <em>Word</em> on a computer to download a Word copy.
                    </li>
                    <li>
                      Open <em>More → Other documents</em> for supporting documents. Choose{' '}
                      <em>PDF</em> or <em>Word</em> beside a document. To get them with the lesson
                      plan, choose a format beside <em>Everything, in one ZIP</em>. Uploaded files,
                      such as a Quick Check, are listed there by name.
                    </li>
                    <li>
                      Open <em>All presentations</em> (<em>Presentations</em> on a phone) and choose{' '}
                      <em>PDF</em> to get all the presentations in one .zip file.
                    </li>
                    <li>
                      Open <em>More → Email</em> to send all documents or all presentations. Choose
                      a format and enter your email address or a colleague’s. All presentations are
                      emailed as PDF files in one .zip.
                    </li>
                    <li>
                      Open <em>More → Send to a colleague</em> to find <em>Message a colleague</em>{' '}
                      and, if the forum is on, <em>Start a forum discussion…</em>. For a
                      presentation, use <em>Message a colleague about it</em> inside the lesson.
                    </li>
                  </ol>
                  {!plainTeacher && (
                    <p>
                      If you can edit the plan, use <em>Share → Download</em> for supporting
                      documents and ZIP files. Use <em>Share → Email</em> to email the whole plan or
                      all presentations. Use <em>Presentation → Email</em> to email one presentation
                      as PowerPoint or PDF. In either menu, <em>Discuss</em> lets you send a message
                      or start a forum discussion.
                    </p>
                  )}
                  <p>
                    On a phone, Word is available under <em>Email</em>. Use a larger screen to
                    download Word files. You can download or email one presentation as PowerPoint or
                    PDF on a phone. All presentations are available together as PDF.
                  </p>
                  <p>
                    <em>Email</em> appears when the site can send email and Advanced tools is on.
                    There is a daily sending limit. For a presentation file or .zip of 10 MB or
                    more, the email sends sign-in links. A presentation link opens the lesson and
                    shows its downloads.
                  </p>
                  <p>
                    Give students the <em>Final explanation</em> with blank answer space. The{' '}
                    <em>Teacher Key</em> has the answers for the teacher. Both are included when you
                    download the entire plan as a ZIP or email all documents.
                  </p>
                </GuideAccordionPanel>
              )}
            </GuideAccordionPanel>
          )}

          {can('adapt') && (
            <GuideAccordionPanel
              id="adapt"
              title="Adapt a lesson"
              legacyAnchors={['editors']}
              subtitle="Edit lesson plans and presentations, save versions, and make a version Official."
              who={['edit', 'sga']}
            >
              <StepGuideLink guide={editLessonPlan} />
              <p>
                With editing access, you can change most lesson content in {PRODUCT_NAME}. The
                subjects and grades you can edit depend on your role. Subject-grade and Site
                administrators can also edit. Make changes in {PRODUCT_NAME}, not in a Word file.
              </p>

              {can('adapt.edit-plan') && (
                <GuideAccordionPanel id="adapt.edit-plan" title="Edit a lesson plan" who={EDITORS}>
                  <StepGuideLink guide={editLessonPlan} />
                  <ol className="guide-steps">
                    <li>Open a lesson in a subject and grade where you have editing access.</li>
                    <li>
                      Choose <em>Edit</em>. The editing page opens ready to type, showing only the
                      fields you may change.
                    </li>
                    <li>
                      Enter your changes in the field that matches the document section you want to
                      update.
                    </li>
                    <li>
                      Open <em>Preview</em>. Choose <em>Quick preview ↗</em> to check the content or{' '}
                      <em>Formatted PDF ↗</em> to check the final layout. Each opens in a new tab
                      and includes unsaved edits.
                    </li>
                    <li>
                      Choose <em>Save as new version</em>. {PRODUCT_NAME} saves your changes as a
                      new version and leaves the version you opened unchanged.
                    </li>
                    <li>
                      Before it saves, a small box names the parts you changed and asks{' '}
                      <em>Why did you change it?</em> You do not have to answer. You can choose up
                      to three of <em>Mistake</em>, <em>Unclear</em>, <em>Too long</em> and{' '}
                      <em>Idea</em>, and write a short note. Then choose{' '}
                      <em>Save as new version</em> in the box. <em>Cancel</em> goes back to your
                      changes without saving.
                    </li>
                    <li>
                      A Subject-grade or Site administrator can mark the saved version Official when
                      it is ready.
                    </li>
                  </ol>
                  <p>
                    Your reason helps ARES decide what to fix. People who can edit this subject and
                    grade can read the note on <em>Discuss → Most edited</em>. Do not write
                    learners’ names or ID numbers.
                  </p>
                  <p>
                    You need a computer to edit a lesson plan. On a phone, <em>Edit</em> on the
                    lesson page opens a box that says <em>Editing needs a wider screen</em>. A saved
                    version opened from <em>Manage</em> says{' '}
                    <em>To edit this lesson plan, open this page on a computer.</em>
                  </p>
                  <p>
                    Close a preview tab to return to the editor. Choose <em>Back</em> at the top
                    right when you are done.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('adapt.edit-presentation') && (
                <GuideAccordionPanel
                  id="adapt.edit-presentation"
                  title="Edit a presentation"
                  who={EDITORS}
                >
                  <StepGuideLink guide={editPresentation} />
                  <ol className="guide-steps">
                    <li>
                      On the lesson’s row, choose <em>Presentation → Edit presentation</em>.
                    </li>
                    <li>
                      Pick a slide in the list on the left, or <em>About this lesson</em> for the
                      parts of the presentation that are not on one slide.
                    </li>
                    <li>
                      Look at the big slide in the middle. This <em>Quick preview</em> follows as
                      you type and is close to the real slide, but not exactly the same.{' '}
                      <em>Previous</em> and <em>Next</em> above it open the slide before or after.
                    </li>
                    <li>
                      Change the words in the boxes on the right. They are in three tabs:
                      <ul>
                        <li>
                          <em>Teacher notes</em>: what you do and say. Students do not see these.
                        </li>
                        <li>
                          <em>Words on the slide</em>: the words students see, the minutes and the
                          time note. A table is edited as a table, one box for each cell.
                        </li>
                        <li>
                          <em>Details</em>: things to read that you cannot change here, such as the
                          phase and a check’s question.
                        </li>
                      </ul>
                    </li>
                    <li>
                      Choose <em>Show real slide</em> below the slide to see it exactly as it will
                      download. It takes up to a minute. Then choose <em>Open the real slide</em> in
                      the same place, which opens it in a new tab. Below it is a list, by slide, of
                      anything whose text doesn’t fit.
                    </li>
                    <li>
                      Choose <em>Save as new version</em>. Or <em>Save as draft</em> to finish
                      later.
                    </li>
                    <li>
                      A small box asks <em>Why did you change it?</em> You do not have to answer.
                      You can choose up to three of <em>Mistake</em>, <em>Unclear</em>,{' '}
                      <em>Too long</em> and <em>Idea</em>, and write a short note. Then choose{' '}
                      <em>Save as new version</em> in the box. <em>Cancel</em> goes back to your
                      changes without saving.
                    </li>
                  </ol>
                  <p>
                    Your reason helps ARES decide what to fix. The note stays with the version,
                    where people who can open that version can read it. To read it, view the
                    presentation, press <em>More</em>, then <em>Version history</em>. Do not write
                    learners’ names or ID numbers.
                  </p>
                  <p>
                    If your changes add text that doesn’t fit, a new version is not saved until you
                    shorten it. Which slide comes where, the pictures and the links come only from
                    ARES, so nobody can add, remove or move anything here. In a narrow window, the
                    slide is above the tabs. Presentations can be edited on a phone too: the slide
                    list runs across the top.
                  </p>
                  <p>
                    Administrators can also change answer notes (such as LOOK FOR), the summary
                    answers and minutes. Minutes are whole numbers, 0 or more. A check’s question,
                    options and correct answer are fixed by ARES for everyone. So is a timer on a
                    slide: minutes and the time note appear in the teacher notes only.
                  </p>
                  <table className="guide-table">
                    <thead>
                      <tr>
                        <th scope="col">What you can change</th>
                        <th scope="col">Editing access</th>
                        <th scope="col">Administrators</th>
                      </tr>
                    </thead>
                    <tbody>
                      <tr>
                        <td>Words on each slide and its speaker notes</td>
                        <td>Yes</td>
                        <td>Yes</td>
                      </tr>
                      <tr>
                        <td>Answer notes (such as LOOK FOR), the summary answers and minutes</td>
                        <td>No</td>
                        <td>Yes</td>
                      </tr>
                      <tr>
                        <td>A check’s question, options and correct answer</td>
                        <td>No</td>
                        <td>No, fixed by ARES</td>
                      </tr>
                      <tr>
                        <td>Slide order, pictures and links</td>
                        <td>No</td>
                        <td>No, fixed by ARES</td>
                      </tr>
                    </tbody>
                  </table>
                </GuideAccordionPanel>
              )}

              {can('adapt.versions') && (
                <GuideAccordionPanel
                  id="adapt.versions"
                  title="Versions and Official presentations"
                  who={EDITORS}
                >
                  <p>
                    Each <em>Save as new version</em> makes a new numbered version;{' '}
                    <em>Save as draft</em> keeps a private draft with no number. Teachers see the{' '}
                    <strong>Official</strong> one. An administrator decides when a saved version
                    becomes Official: to make a saved presentation version Official, open it from{' '}
                    <em>Manage → Presentations</em> and choose <em>Make Official</em>.
                  </p>
                  <figure className="guide-diagram">
                    <div className="guide-versions">
                      <span className="guide-versions__item guide-versions__item--official">
                        1.0.0 · Official · from ARES
                      </span>
                      <span className="guide-versions__arrow">→</span>
                      <span className="guide-versions__item">1.0.1 · Otieno’s edit</span>
                      <span className="guide-versions__arrow">→</span>
                      <span className="btn btn--primary btn--compact">Make Official</span>
                      <span className="guide-versions__arrow">→</span>
                      <span className="guide-versions__item guide-versions__item--official">
                        1.0.1 · Official
                      </span>
                    </div>
                    <figcaption>
                      A presentation has its own version numbers, separate from the lesson plan’s.
                      Lesson plan 1.0.4 can use presentation 1.0.1.
                    </figcaption>
                  </figure>
                  <div className="guide-box">
                    <h4>A new ARES upload of a presentation</h4>
                    <p>
                      When ARES sends a changed presentation or changed teacher aids, a Site
                      administrator chooses how it comes in. Nothing you saved is deleted: your
                      saved versions and drafts of that presentation stay. After <em>Replace</em>,
                      the new presentation is Official 1.0.0 and your saved versions are marked{' '}
                      <em>Based on an older presentation</em>. After <em>Add as a new version</em>,
                      it is the next whole version, such as 2.0.0. When your version is Official,
                      the new presentation waits for the subject-grade administrator.
                    </p>
                  </div>
                </GuideAccordionPanel>
              )}

              {can('adapt.drafts') && (
                <GuideAccordionPanel
                  id="adapt.drafts"
                  title="Drafts, saved versions and Recently deleted"
                  who={EDITORS}
                >
                  <p>
                    A draft is your private copy of changes you have not saved as a new version.
                    While you edit, {PRODUCT_NAME} saves a draft automatically, and a note below the
                    title shows when. Only you can see your drafts, even if someone else uses the
                    same computer, and {PRODUCT_NAME} never restores a draft unless you choose to.
                  </p>
                  <p>
                    To stop for now, choose <em>Save as draft</em>. {PRODUCT_NAME} checks that your
                    draft is saved, then closes the editor. A draft is kept for 30 days after you
                    last worked on it. <strong>Manage</strong> lists your drafts under{' '}
                    <em>Lesson plans → Your drafts</em> or <em>Presentations → Your drafts</em>,
                    with <em>Continue editing</em> and <em>Discard</em>; the heading shows how many
                    you have. To throw your changes away instead, choose{' '}
                    <em>More → Discard changes</em>. Choose <em>More → Help</em> for writing tips.
                    Administrators: a draft holds only wording, not changes to lessons, phases,
                    durations, rubrics or answer keys.
                  </p>
                  <p>
                    To save a draft as a version, choose <em>Save as new version</em> beside{' '}
                    <em>Continue editing</em> on the lesson plan or presentation version page. If
                    asked to review your draft, choose <em>Edit my draft</em>. Then choose{' '}
                    <em>Save as new version</em> again, and once more in the box that asks why you
                    changed it. The new version opens and the draft is removed from{' '}
                    <em>Your drafts</em>.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      When you have a draft, the <em>Edit</em> button says <em>Continue editing</em>
                      . Choose it, and {PRODUCT_NAME} asks whether to restore your draft.
                    </li>
                    <li>
                      Review the listed differences. Your draft’s wording is green; saved wording
                      being replaced is struck through in red.
                    </li>
                    <li>
                      Choose <em>Edit my draft</em> to work on your draft.
                    </li>
                    <li>
                      Choose <em>Discard draft and edit original</em> and confirm to throw the draft
                      away and edit the saved version. Discarding cannot be undone. Choose{' '}
                      <em>Cancel</em> to return to the draft box.
                    </li>
                    <li>
                      Choose <em>Exit edit mode</em> to leave editing and keep your draft.
                    </li>
                  </ol>
                  <p>
                    Normally, {PRODUCT_NAME} shows only what your draft changes. Some changes cannot
                    be shown word by word. <em>Emptied</em> means a field will be cleared;{' '}
                    <em>Paragraph breaks changed</em> means only the line breaks changed; and{' '}
                    <em>Spacing only</em> means the words stayed the same.
                  </p>
                  <p>
                    To bring a draft together with a newer version, save the draft as a version,
                    then use Combine versions.
                  </p>
                  <p>
                    Find your saved versions in <em>Manage → Lesson plans → Your saved versions</em>{' '}
                    or <em>Manage → Presentations → Your saved versions</em>. Choose one to continue
                    editing, or delete one you no longer need. Versions of yours that are Official
                    are listed too, marked Official; they cannot be deleted.
                  </p>
                  <p>
                    To bring back a deleted item, open <em>Manage → Recently deleted</em>. Tick the
                    item and choose <em>Restore selected</em>. The list shows how many days each
                    item has left. Teachers with editing access can restore their own saved versions
                    in subjects and grades where they can still edit. A restored individual version
                    is Not Official. Private drafts are deleted for good when their version is
                    deleted.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('adapt.compare') && (
                <GuideAccordionPanel
                  id="adapt.compare"
                  title="Compare and combine versions"
                  who={EDITORS}
                >
                  <p>
                    The <em>N versions</em> panel on library rows lists saved versions, newest
                    first, with Official at the top. Each row shows its author, date, and favourite
                    star. On a lesson page, open <em>Versions &amp; details</em> for the same list
                    and <em>Compare</em>; it appears when more than one version is available.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      Open the <em>N versions</em> panel and choose <em>Compare</em>.
                    </li>
                    <li>
                      Review the count and list of changed areas, then choose an area to jump to it.
                    </li>
                    <li>
                      Use <em>Changes only</em> to show changed areas, or turn it off to read both
                      versions in full.
                    </li>
                  </ol>
                  <p>
                    Removals are red and additions are green. If an area is marked{' '}
                    <em>Spacing or document structure changed</em>, the words are the same but
                    arranged differently. {PRODUCT_NAME} compares outcomes, overview, implementation
                    framework, teacher reflection, and summary prompts separately.
                  </p>
                  <p>
                    To compare two versions of a presentation, on the lesson’s row, choose{' '}
                    <em>Presentation → Compare</em>. It appears when the presentation has more than
                    one version. Then choose the two versions at the top of the page. In the
                    presentation editor, <em>Compare to Official</em> compares your saved version
                    with the Official one in a new tab. While you are editing, it is under{' '}
                    <em>More</em>. Each slide has its own row. Red words on the left were removed.
                    Green words on the right were added. Only the words on each slide and the
                    teacher notes are compared. To check pictures or a check’s question, open each
                    version.
                  </p>
                  <p>
                    To combine text, open a saved version and choose{' '}
                    <em>More → Combine versions</em>. This appears when the plan has at least two
                    versions and you have editing access. Choose another version and{' '}
                    <em>Review combination</em>, then <em>Continue in editor</em>. {PRODUCT_NAME}
                    may switch versions to preserve the plan details and answer keys. For each
                    remaining field, choose <em>Use 1.0.1’s text</em> or <em>Write my own</em>. You
                    can change choices until saving. If a comparison fails, choose{' '}
                    <em>Retry combination</em>; your text stays on screen.{' '}
                    <em>Save as new version</em> saves a Not Official result, keeps both parents,
                    and leaves Official unchanged. Nothing is saved as a numbered version
                    automatically.
                  </p>
                  <p>
                    A lesson may offer <em>Combine them?</em> when your latest saved version is
                    based on an older ARES release than Official. This opens Combine with your
                    version and the current Official.{' '}
                    <strong>Not now hides the suggestion until you reload the page.</strong> Nothing
                    is saved until you choose to save a version or draft in the editor.
                  </p>
                  <p>
                    In the editor, Combine versions and Show details appear when Advanced tools is
                    switched on. Ask your Site Administrator if you need them. An unfinished
                    combination can still be restored and saved when Advanced tools is off.
                  </p>
                  <p>
                    An unfinished combination is captured as a private draft. Restoring reruns the
                    comparison and keeps your text. If the other version has gone, it becomes an
                    ordinary draft. If the comparison cannot load for another reason, choose{' '}
                    <em>Retry combination</em>. Deleting the version you were editing deletes its
                    draft too. If that happens while the editor is open, copy your text before
                    leaving the page.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('adapt.writing') && (
                <GuideAccordionPanel
                  id="adapt.writing"
                  title="Write in lesson fields"
                  who={EDITORS}
                  anchorId="writing"
                >
                  <ul className="guide-list">
                    <li>Start a new line to make a new paragraph.</li>
                    <li>
                      Start a line with <code>- </code> to make a bullet.
                    </li>
                    <li>
                      While editing, place the cursor in {LINKABLE_FIELD_LIST}, then choose Insert
                      link at the end of the Lessons row. Copy the address from your browser’s
                      address bar on the ARES page (or any web page), paste it, and add an optional
                      label. Long Kolibri addresses are shortened automatically. To link an ARES
                      PDF, open it in ARES and copy its address. If PDFs on the school server is
                      shown, you can choose a PDF there instead. The address is inserted in
                      parentheses at the cursor, after your label if supplied. Links become
                      clickable on screen and in Word and PDF documents, except inside table text.
                      Web and PDF links open separately so your editing page stays open. Insert link
                      is hidden during Combine review.
                    </li>
                    <li>Keep web addresses out of the label. Use the Web address box.</li>
                    <li>
                      {
                        'A label can\'t start with "- " or "|". Those turn the line into a bullet or a table.'
                      }
                    </li>
                    <li>Bold, italics, and underlining are not supported.</li>
                    <li>
                      Change the field for the section you want to update. {PRODUCT_NAME} makes the
                      Word and PDF files from these fields.
                    </li>
                  </ul>
                  <p>
                    <a
                      href="/guide?open=adapt&at=adapt.writing"
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      Open these writing rules in the full guide
                    </a>
                    .
                  </p>
                </GuideAccordionPanel>
              )}

              {can('adapt.discuss-changes') && (
                <GuideAccordionPanel
                  id="adapt.discuss-changes"
                  title="Discuss your saved changes"
                  who={EDITORS}
                >
                  <p>
                    After saving a version, choose <em>Post about these changes</em> beside{' '}
                    <em>Compare to Official</em> on your saved version. It opens a discussion with
                    that version attached. Explain what changed and invite colleagues’ suggestions.
                  </p>
                  <p>
                    Starting a discussion that references someone else’s saved version includes its
                    author in the discussion’s unread-dot notifications.
                  </p>
                </GuideAccordionPanel>
              )}
            </GuideAccordionPanel>
          )}

          {can('talk') && (
            <GuideAccordionPanel
              id="talk"
              title="Talk to colleagues"
              subtitle="Messages to one person, group discussions, and lesson references."
              who={everyone}
            >
              <p>
                <Link href="/guide/discuss">Step by step: Discuss with colleagues</Link>
              </p>
              {can('talk.messages') && (
                <GuideAccordionPanel
                  id="talk.messages"
                  title="Send and reply to messages"
                  who={everyone}
                >
                  <ol className="guide-steps">
                    <li>
                      Open <em>Messages</em> from the menu under your initials.
                    </li>
                    <li>
                      Choose a person with a {PRODUCT_NAME} account and write your note. On a lesson
                      page, choose <em>Message a colleague</em> from <em>More</em> or <em>Share</em>{' '}
                      to attach that lesson plan.
                    </li>
                    <li>
                      Choose <em>Reply</em> on a message you receive to write back.
                    </li>
                  </ol>
                  <p>
                    Unread messages show as a count on your initials. If the site can send email,
                    you may also get a short email saying a message is waiting, without its content.
                    Emails are limited, so check Messages for unread notes. Opening Messages marks
                    everything shown as read.
                  </p>
                </GuideAccordionPanel>
              )}

              {!flags.forumEnabled && (
                <p>
                  Discussions are switched off at this school. <em>Discuss</em> opens{' '}
                  <em>Most edited</em>.
                </p>
              )}

              {can('talk.discussions') && (
                <GuideAccordionPanel
                  id="talk.discussions"
                  title="Start a discussion and reply"
                  who={everyone}
                >
                  <ol className="guide-steps">
                    <li>
                      Open <em>Discuss</em>, choose <em>Start a discussion</em>, and write a title
                      and post. Name the lesson and the question or change.
                    </li>
                    <li>
                      Choose <em>Post</em>. Every signed-in user can read and reply. Write plain
                      text; web links become clickable. Your post then shows with{' '}
                      <em>Back to discussions</em> and <em>Add a reply</em>.
                    </li>
                    <li>
                      Open a thread to reply. Replies appear oldest first. Pinned topics stay above
                      the list of latest activity.
                    </li>
                  </ol>
                  <p>
                    Do not write learners’ names or ID numbers in posts or messages because they can
                    be read at other schools and are kept in backups away from the school.
                  </p>
                  <p>
                    Search covers titles only. Only a Site administrator can delete a thread. You
                    can make up to 100 posts per day, including replies.
                  </p>
                  <p>
                    Made a mistake? Choose <em>Edit</em> on your own post or reply. You can edit it
                    for 15 minutes after posting. It then shows <em>Edited</em>.
                  </p>
                  <p>
                    To take back your own post or reply at any time, choose <em>Withdraw</em>.
                    Everyone then sees <em>Withdrawn by the author</em> instead of your text, and of
                    the title if you started the discussion. Replies from others stay. You cannot
                    undo this. Existing backups keep the text until they age out.
                  </p>
                  <p>
                    The dot beside <em>Discuss</em> means new posts in discussions you started or
                    replied to, or discussions started about a saved version you authored. Your own
                    replies do not light the dot. In the list, an unread thread has a blue dot and a
                    bold title. Reading alone does not subscribe you.
                  </p>
                  <p>
                    Reading a thread marks the posts shown as read. Follow reply pages in order;
                    jumping ahead leaves earlier posts unread. The dot updates on navigation or
                    reload.
                  </p>
                  <p>
                    Your forum text stays only in the form. Copy it before leaving, reloading or
                    signing in again. If a result is uncertain, keep the form open and choose{' '}
                    <em>Try again</em>; the fields stay locked until {PRODUCT_NAME} finds the post
                    or confirms it was posted.
                  </p>
                  <p>
                    No time to write a post? On a lesson plan page, open a lesson and choose{' '}
                    <em>Note for later</em>. If you can edit a presentation, the button is also
                    below each slide in the presentation editor. Choose a tag, write a few words, or
                    do both, then choose <em>Save</em>. Do not write learners’ names or ID numbers.
                  </p>
                  <p>
                    Only you can see your notes. They are at the top of <em>Discuss</em>, under{' '}
                    <em>Notes for later</em>. <em>Post to forum</em> starts a discussion with the
                    lesson or slide, tags and text from your note, and you can change anything
                    before you post. You can have 200 notes waiting.
                  </p>
                  <p>
                    A Site administrator can switch Discussions off. <em>Discuss</em> then opens{' '}
                    <em>Most edited</em>, and existing discussions are kept. Notes for later are off
                    too: you cannot add or see them until Discussions are on again. Your notes are
                    kept.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('talk.references') && (
                <GuideAccordionPanel
                  id="talk.references"
                  title="Add a lesson reference"
                  who={everyone}
                >
                  <p>
                    In either composer, choose <em>Add lesson reference</em>, find a lesson by
                    title, then press <em>Add reference</em> for the version you want to attach, or
                    for one of its presentations. You can remove a prefilled reference before
                    posting.
                  </p>
                  <p>
                    On a lesson page, choose <em>Start a forum discussion…</em> from <em>More</em>{' '}
                    or <em>Share</em> to attach the plan. If the referenced version is deleted, its
                    name remains with no button.
                  </p>
                  <p>
                    A box under the post shows what it is about. Press <em>Open lesson plan</em> or{' '}
                    <em>Open presentation</em> to see it in a new tab. <em>Compare changes</em>{' '}
                    appears for a lesson plan when its source version is still available.
                  </p>
                  <p>
                    With a reference attached, you can also choose <em>Which lesson?</em> (for a
                    lesson plan) or <em>Which slide?</em> (for a presentation), and up to three
                    tags: <em>Mistake</em>, <em>Unclear</em>, <em>Too long</em> and <em>Idea</em>.
                    These choices are optional. They help ARES find and fix what teachers write
                    about most.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('talk.most-discussed') && (
                <GuideAccordionPanel
                  id="talk.most-discussed"
                  title="See what teachers discuss most"
                  who={everyone}
                >
                  <ol className="guide-steps">
                    <li>
                      Open <em>Discuss</em>, then <em>Most discussed</em>.
                    </li>
                    <li>
                      Under <em>Show</em>, choose lesson plan, lesson, presentation or slide.
                    </li>
                    <li>
                      Choose a subject, grade, period, tag or status if you want a shorter list,
                      then press <em>Show</em>.
                    </li>
                    <li>Press an item to read the discussions about it.</li>
                  </ol>
                  <p>
                    <em>Different teachers</em> puts first the items that the most teachers wrote
                    about. <em>Total comments</em> puts first the items with the most topics and
                    replies.
                  </p>
                  <p>
                    Only posts with a lesson or presentation attached are counted. Replies count
                    with their topic. If you choose a tag, only the posts and replies with that tag
                    are counted. A slide is counted for one version of a presentation only, because
                    slide numbers can change in a new version. <em>(rebuild 1)</em> after a version
                    number means the presentation had been replaced once before that version was
                    made. <em>This term</em> shows the last 90 days if no term dates are set. In a
                    holiday it shows the term that has just ended, and posts written in the holiday
                    count too.
                  </p>
                  <p>
                    <em>Status</em> starts at <em>Open</em>. Open leaves out discussions that a Site
                    administrator has marked <em>Handled</em>, which means dealt with. Choose{' '}
                    <em>Handled</em> or <em>All</em> to count those too.
                  </p>
                  {can('manage.discussions') && (
                    <p>
                      Site administrators can press <em>Download this list (.csv)</em> under the
                      list. The file opens in a spreadsheet. It has every row for the choices you
                      made, not only the page you see. Send it to ARES so they can add up the lists
                      from several schools.
                    </p>
                  )}
                </GuideAccordionPanel>
              )}

              {can('talk.most-edited') && (
                <GuideAccordionPanel
                  id="talk.most-edited"
                  title="See what teachers change most"
                  who={everyone}
                >
                  <p>
                    <Link href="/discuss/most-edited">Most edited</Link> shows what teachers changed
                    most when they saved a new version, and why. It has two lists. The first is for
                    presentations: each row is one slide. The second is for lesson plans: each row
                    is one part of a lesson plan, such as one phase of a lesson or the final
                    explanation. It helps ARES see what needs fixing. It stays open when discussions
                    are switched off: <em>Discuss</em> then opens it directly.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      Open <em>Discuss</em>, then <em>Most edited</em>.
                    </li>
                    <li>
                      Choose a subject, grade, period or reason if you want a shorter list, then
                      press <em>Show</em>.
                    </li>
                    <li>
                      If you can edit that subject and grade, press a row to see the versions that
                      changed it, with the reasons and notes.
                    </li>
                  </ol>
                  <p>
                    <em>Different teachers</em> puts a row higher when more teachers changed it.{' '}
                    <em>Total edits</em> puts a row higher when more saved versions changed it.
                  </p>
                  <p>
                    Each saved version counts once for every slide or part it changed. Uploads from
                    ARES, drafts and notes for later are never counted. If a teacher adds or removes
                    a lesson, the row says <em>Whole lesson</em>. Moving a lesson is not counted.
                    The version number at the end of a row is the ARES version the edits started
                    from. Slide numbers can change in a new ARES version, so each one has its own
                    rows.
                  </p>
                  {can('manage.discussions') && (
                    <p>
                      Site administrators can press <em>Download as CSV</em> under the list. The
                      file opens in a spreadsheet and has every row of both lists for the choices
                      you made. Send it to ARES so they can add up the lists from several schools.
                      The <em>release</em> column is a long code. It is the same at every school
                      that uploaded the same ARES file.
                    </p>
                  )}
                </GuideAccordionPanel>
              )}
            </GuideAccordionPanel>
          )}

          {can('manage') && (
            <GuideAccordionPanel
              id="manage"
              title="Manage"
              legacyAnchors={['subject-admins', 'site-admins']}
              subtitle="Approve accounts and editing requests, add people, upload lesson plans, presentations and documents, check backups."
              who={ADMINS}
            >
              <p>
                Subject-grade administrators can edit lesson text, give or remove editing access,
                change lesson structure, and choose which version is Official for their subjects and
                grades. Site administrators can manage all accounts, subjects, grades, and lesson
                plans.
              </p>

              <h3 id="manage.overview">What’s in Manage</h3>
              <p>
                Manage has up to five headings: People, Lesson Materials, School, Reports and
                Server. You see only the headings you can use. Choose a grey box under a heading to
                open it.
              </p>
              <p>
                Most of Manage works on a phone. These need a computer: Subjects and grades, Roles
                &amp; Access, changing a person’s access, and Clean up documents. On a phone you can
                look at them, but not change anything.
              </p>
              <p>
                Both means Site admin and Subject-grade admin. Teachers with editing access can also
                see their own drafts and saved versions under Lesson plans and Presentations.
              </p>
              <table className="guide-table" aria-labelledby="manage.overview">
                <thead>
                  <tr>
                    <th scope="col">Section</th>
                    <th scope="col">What it is for</th>
                    <th scope="col">Who sees it</th>
                  </tr>
                </thead>
                <tbody>
                  <tr>
                    <th scope="row">People → Waiting for you</th>
                    <td>
                      Approve new accounts or review editing requests. Subject-grade admins see
                      requests for their own subjects and grades. The box appears, already open,
                      when there is something to review.
                    </td>
                    <td>Both</td>
                  </tr>
                  <tr>
                    <th scope="row">People → People</th>
                    <td>Find a person and change their details or access.</td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">People → Add people</th>
                    <td>
                      Type people in or choose a CSV or Excel file. Print the sheet if anyone needs
                      a code.
                    </td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">People → Roles &amp; Access</th>
                    <td>Manage who can edit or administer a subject and grade.</td>
                    <td>Both, when there are subject-grade groups to show</td>
                  </tr>
                  <tr>
                    <th scope="row">
                      Lesson Materials → Upload lesson plans, presentations and documents
                    </th>
                    <td>
                      Load teaching materials. Subject-grade admins can upload presentations and
                      their files for their own subjects and grades.
                    </td>
                    <td>Both</td>
                  </tr>
                  <tr>
                    <th scope="row">Lesson Materials → Lesson plans</th>
                    <td>
                      Find drafts and saved versions. Administrators can delete versions they
                      manage.
                    </td>
                    <td>Both</td>
                  </tr>
                  <tr>
                    <th scope="row">Lesson Materials → Presentations</th>
                    <td>
                      Find drafts and saved versions. Administrators can delete versions they
                      manage.
                    </td>
                    <td>Both</td>
                  </tr>
                  <tr>
                    <th scope="row">Lesson Materials → Clean up documents</th>
                    <td>Reattach documents to lessons. Find and delete unwanted copies.</td>
                    <td>Both</td>
                  </tr>
                  <tr>
                    <th scope="row">Lesson Materials → Recently deleted</th>
                    <td>
                      See and restore deleted items you manage. Teachers can restore versions they
                      wrote for subjects and grades they can edit.
                    </td>
                    <td>Both, and Teachers with editing access</td>
                  </tr>
                  <tr>
                    <th scope="row">Lesson Materials → Replaced plans and presentations</th>
                    <td>Open or delete earlier ARES releases.</td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">School → School name and features</th>
                    <td>Change the school name, ARES school code and site settings.</td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">School → Subjects and grades</th>
                    <td>Add or change subjects and grades.</td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">School → Term dates</th>
                    <td>Set the dates your school uses for each term.</td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">Reports → Usage</th>
                    <td>See how people use the teaching materials.</td>
                    <td>Both</td>
                  </tr>
                  <tr>
                    <th scope="row">Server → Installation status</th>
                    <td>See how the site is set up and which services are working.</td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">Server → Backups</th>
                    <td>
                      See backup status. Make, check or restore a copy if browser backup jobs are
                      enabled.
                    </td>
                    <td>Site admin</td>
                  </tr>
                  <tr>
                    <th scope="row">Server → Update {PRODUCT_NAME}</th>
                    <td>
                      Install an update or go back after an update, if browser updates are enabled.
                    </td>
                    <td>Site admin</td>
                  </tr>
                </tbody>
              </table>

              {can('manage.make-official') && (
                <GuideAccordionPanel
                  id="manage.make-official"
                  title="Review a saved version and make it Official"
                  who={ADMINS}
                >
                  <OpenInManage panel="presentations" />
                  <ol className="guide-steps">
                    <li>
                      Open the lesson page and review the saved versions in the <em>N versions</em>{' '}
                      panel.
                    </li>
                    <li>
                      Use <em>Compare</em> to review changes when more than one version is
                      available.
                    </li>
                    <li>
                      Choose the version that is ready, then choose <em>Make Official</em>.
                    </li>
                    <li>
                      Confirm your choice. The version it replaces is kept. To remove a version, use
                      its <em>Delete</em> button.
                    </li>
                  </ol>
                  <p>The Official version is the one Teachers see by default.</p>
                  <p>
                    To make a saved presentation version Official, open it from{' '}
                    <em>Manage → Presentations</em> and choose <em>Make Official</em>. A
                    presentation has its own version numbers, separate from the lesson plan’s.
                  </p>
                  <h4>Mark a version approved by the curation committee</h4>
                  <p>
                    Only a Site administrator can add or remove this mark. The school decides when
                    to use it. {PRODUCT_NAME} cannot check the committee’s approval.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      Choose <em>Make Official</em> on an edited lesson plan or presentation.
                    </li>
                    <li>
                      Tick <strong>Approved by the curation committee</strong> only if SeaVuria’s
                      curation committee has approved this version.
                    </li>
                    <li>
                      If you have it, enter the <strong>Decision date or number</strong>.
                    </li>
                    <li>
                      Choose <em>Make Official</em>. The approval label appears beside Official.
                    </li>
                  </ol>
                  <p>
                    To add the mark later, open the Official version and choose{' '}
                    <em>Add curation approval</em>. To take the mark off, choose{' '}
                    <em>Remove curation approval</em> and confirm. The same version stays Official.
                  </p>
                  <p>
                    Making an edited version Official without the mark changes what teachers see in{' '}
                    {PRODUCT_NAME} only. {CLASSROOM_APP_NAME} will start using the mark after a
                    later update. Until then, it shows its own copy of the ARES lessons.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.candidates') && (
                <GuideAccordionPanel
                  id="manage.candidates"
                  title="Review saved versions"
                  who={ADMINS}
                >
                  <OpenInManage panel="plans.versions" />
                  <StepGuideLink guide={manageServer} />
                  <p>
                    <em>Manage → Lesson plans → Delete individual versions</em> lists saved versions
                    that are not Official for your subjects and grades. Open one to review it, or
                    delete one you no longer need. This section appears only when there are saved
                    versions to review.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.structure') && (
                <GuideAccordionPanel
                  id="manage.structure"
                  title="Manage lesson structure and settings"
                  who={ADMINS}
                >
                  <ul className="guide-list">
                    <li>Add a lesson by duplicating an existing lesson row, then edit the copy.</li>
                    <li>Add, remove, and reorder lessons and instructional phases.</li>
                    <li>
                      When you add a phase row, choose its phase name from the dropdown. Save checks
                      required fields first and takes you to the first field needing attention. The
                      message identifies its lesson and phase number; your edits stay on screen
                      while you correct it.
                    </li>
                    <li>
                      Change document settings, the Sub-strand overview, lesson duration, lesson
                      phases, assessment examples, and rubric rows.
                    </li>
                  </ul>
                </GuideAccordionPanel>
              )}

              {can('manage.access') && (
                <GuideAccordionPanel
                  id="manage.access"
                  title="Grant or remove editing access"
                  who={ADMINS}
                >
                  <StepGuideLink guide={manageColleagues} />
                  {rolesAccess && <OpenInManage panel="users.access" />}
                  <p>
                    The number by <em>Manage</em> shows how many editing requests for your subjects
                    and grades are waiting. In <em>Manage → Waiting for you</em>, you see requests
                    for the subjects and grades you manage. Choose <em>Review requests</em> by a
                    teacher’s name. Use the boxes by a subject or above a grade to tick or clear a
                    group. Choose <em>Approve N</em> to grant the ticked requests or{' '}
                    <em>Refuse all</em> to clear the requests shown. To approve requests from
                    several teachers, tick their names and choose <em>Approve selected</em>.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      On a computer, open <em>Manage → Roles &amp; Access</em>. Each box shows who
                      administers that subject and grade, and how many people can edit it.{' '}
                      <em>No administrator</em> means nobody runs it yet.
                    </li>
                    <li>
                      Choose the box for the subject and grade. Its details open under the table.
                      Subject-grade administrators can open only their own boxes; the others are
                      grey.
                    </li>
                    <li>
                      To add a person, type their name or email under{' '}
                      <em>Give editing access to</em>, choose them from the list, then choose{' '}
                      <em>Add</em>. They now show under <em>Can edit</em>.
                    </li>
                    <li>
                      To take editing access away, choose <em>Remove</em> beside the person.
                    </li>
                  </ol>
                  <p>On a phone you can only view the Roles &amp; Access table.</p>
                  <p>
                    Check the person’s email address before changing access. Two people can have the
                    same display name.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.handover') && (
                <GuideAccordionPanel
                  id="manage.handover"
                  title="Hand administration to another person"
                  who={['sga']}
                >
                  <StepGuideLink guide={manageColleagues} />
                  {rolesAccess && <OpenInManage panel="users.access" />}
                  <ol className="guide-steps">
                    <li>
                      On a computer, open <em>Manage → Roles &amp; Access</em> and choose your
                      subject and grade.
                    </li>
                    <li>
                      Choose <em>Change administrator</em>. The list shows people who already have
                      editing access there.
                    </li>
                    <li>
                      Choose the person, then choose <em>Hand over</em> and confirm. You keep
                      editing access, but lose administrator access.
                    </li>
                  </ol>
                  <p>
                    Only a Site administrator can make you an administrator again, so check your
                    choice carefully.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.setup') && (
                <GuideAccordionPanel
                  id="manage.setup"
                  title="Set up this school"
                  legacyAnchors={['manage.first-admin', 'site-admins.first-admin']}
                  who={['site']}
                >
                  <p>
                    Connect your phone or computer to the school Wi-Fi. Open the school address, for
                    example http://ares.local:3001, not localhost on the server itself. Setup saves
                    that address as the <strong>School address for teachers</strong>, which sign-in
                    sheets and reset links show. On your first visit to a new school server, the
                    sign-in page shows <strong>Set up this school</strong>.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      <strong>Offline or Online.</strong> Choose{' '}
                      <strong>Offline school setup</strong> if the school has no internet, or has it
                      only now and then. Choose <strong>Online school setup</strong> if the school
                      has its own internet connection. This decides which internet features appear.
                      You can change it later in <em>Manage → School name and features</em>.
                    </li>
                    <li>
                      <strong>School.</strong> Enter the school name and ARES school code. Enter
                      your name and email address for the first Site administrator. Enter the same
                      password twice. Choose <strong>Set up this school</strong>. There is no
                      default username or password.
                    </li>
                    <li>
                      <strong>Teaching materials.</strong> Choose the sources to use, such as files
                      already on the server or a ZIP you choose on your phone or computer. Choose{' '}
                      <strong>See what this school will get</strong>, review the list and choose{' '}
                      <strong>Use these</strong>. Enter your password if asked.
                    </li>
                    <li>
                      <strong>Teachers.</strong> Type their names and emails or choose a CSV or
                      Excel file. Print their sign-in sheet. To add them later from{' '}
                      <strong>Manage → Add people</strong>, choose <strong>Skip teachers</strong>.
                    </li>
                    <li>
                      <strong>Backups.</strong> Check where the server keeps its backups. Set up the
                      school’s USB backup if the option is available. Choose{' '}
                      <strong>Finish setup</strong>.
                    </li>
                    <li>
                      <strong>Done.</strong> Check the school details and choose{' '}
                      <strong>Go to Manage</strong>.
                    </li>
                  </ol>
                  <p>At any step, choose Back at the top to return to Manage.</p>
                  <p>
                    You can use the site while the server works. As a Site Administrator, look at
                    the top of <strong>Manage</strong> to see whether teaching materials are being
                    imported or prepared. You can see how many items are prepared and the
                    percentage. Each lesson plan or presentation counts as one item. The box goes
                    away when all items are ready. If you see a problem, read the message and choose{' '}
                    <strong>Open school setup</strong> to check again.{' '}
                    <strong>Teaching materials ready, except …</strong> shows how many items the
                    server could not prepare ahead. Teachers can still open those items from{' '}
                    <strong>Lessons</strong>. The first opening takes longer. When preparation has
                    ended, choose <strong>Dismiss warning on this browser</strong> to close the
                    warning.
                  </p>
                  <p>
                    If the school uses {CLASSROOM_APP_NAME}, connect it next. Stay signed in, open
                    the admin page in {CLASSROOM_APP_NAME}, and choose{' '}
                    <em>Connect to {PRODUCT_NAME}</em>. This gives {CLASSROOM_APP_NAME} access to
                    the school’s staff list and Official versions. It uses the ARES lessons it
                    already has until it gets the update described under Make Official.
                  </p>
                  <p>
                    <strong>This server was set up before</strong> means the server has records from
                    a school set up on a different machine. For the same school, sign in as its Site
                    administrator and choose <strong>Keep everything</strong>. For a different
                    school, ask the technician to follow the <strong>Start fresh</strong> steps.
                    They need the ARES school code for the school named on the screen. They can find
                    it in the ARES school list or on that school’s ARES server.
                  </p>
                  <p>
                    After <em>Set up this school</em> is finished, the <em>Getting started</em>{' '}
                    panel in Manage lists three steps: add a second Site administrator, test Word
                    and PDF downloads, and assign subject-grade administrators. Before setup is
                    finished, it lists all seven setup steps.
                  </p>
                  <p>
                    For setup details, see the <TechnicianGuideLink section="set-up-a-new-school" />
                    .
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.accounts') && (
                <GuideAccordionPanel id="manage.accounts" title="Approve an account" who={['site']}>
                  <StepGuideLink guide={addTeachers} />
                  <OpenInManage panel="users" />
                  <p>
                    New accounts need Site Administrator approval by default. The number by{' '}
                    <em>Manage</em> shows how many accounts and editing requests are waiting for
                    approval.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      Open <em>Manage → Waiting for you</em>.
                    </li>
                    <li>
                      Tick the people to approve and choose <em>Approve selected</em>. Choose{' '}
                      <em>Approve all</em> to approve every account and editing request shown.
                    </li>
                    <li>
                      To use email for confirmation, open <em>Manage → School name and features</em>
                      . Set <em>New accounts are confirmed by</em> to <em>Emailed link</em> and save
                      with your password. This choice is available when email is set up. You can
                      still approve accounts from <em>Waiting for you</em>.
                    </li>
                    <li>
                      To add a second Site administrator, start with <em>Add people</em>. After they
                      sign in once, then on a computer open their row in <em>Manage → People</em>.
                      Tick <em>Site administrator</em> and choose <em>Save access</em>.
                    </li>
                  </ol>
                </GuideAccordionPanel>
              )}

              {can('manage.import-teachers') && (
                <GuideAccordionPanel id="manage.import-teachers" title="Add people" who={['site']}>
                  <StepGuideLink guide={addTeachers} />
                  <OpenInManage panel="users.import-teachers" />
                  <ol className="guide-steps">
                    <li>
                      Check the address teachers will see on the sheet. It is the{' '}
                      <em>School address for teachers</em> in{' '}
                      <em>Manage → School name and features</em>. If that is empty, the sheet shows
                      the address you opened Manage at.
                    </li>
                    <li>
                      Open <em>Manage → Add people</em>. Type each person’s first name, last name
                      and email. You can also choose a CSV or Excel file. Put First name, Last name,
                      Email and, if you like, Password in that order. A heading row is optional. You
                      can add up to 500 people at a time.
                    </li>
                    <li>
                      Leave the password blank for anyone who needs a sign-in code. If you enter a
                      password, use at least 8 characters. Give the password to that person
                      privately.
                    </li>
                    <li>
                      To make people with passwords choose their own at first sign-in, tick{' '}
                      <em>Ask them to choose their own password when they first sign in</em>. It
                      starts unticked.
                    </li>
                    <li>
                      Choose <em>Add people</em>. Read the report to see who is ready, who needs a
                      code and which rows to fix. Try only the rows that were skipped.
                    </li>
                    <li>
                      If a sign-in sheet opens, print it or choose <em>Download as CSV</em> before
                      closing it. It lists the people who need codes and shows how to sign in. Post
                      the printed sheet in the staff room or cut it into slips. The CSV file opens
                      in a spreadsheet, with each person’s name, email and code.
                    </li>
                    <li>
                      If a code is lost or expires, choose{' '}
                      <em>New codes for people who haven’t signed in</em> in the report, or open the
                      person in <em>Manage → People</em> and choose <em>New sign-in code</em>. Print
                      the new sheet. The old codes for those teachers stop working.
                    </li>
                  </ol>
                  <p>
                    Teachers start by signing in with their password or code. At first sign-in they
                    can choose what they teach. You can give people with passwords access in{' '}
                    <em>People</em> straight away. For people with codes, wait until they have
                    signed in.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.passwords') && (
                <GuideAccordionPanel
                  id="manage.passwords"
                  title="Reset a password when email is unavailable"
                  who={['site']}
                >
                  <StepGuideLink guide={manageColleagues} />
                  <OpenInManage panel="users.accounts" />
                  <p>
                    If email is not available, make a password reset and give one of its three parts
                    to the person. Their old password keeps working until they choose a new one. All
                    three parts stop working after they choose a new password. You will not see
                    their password.
                    <br />
                    1. In <em>Manage → People</em>, open the person and choose{' '}
                    <em>Make a password reset</em> under <em>Account</em>.
                    <br />
                    2. On a phone, the person points their camera at the QR code on the school Wi-Fi
                    and chooses a new password. It works for 60 minutes.
                    <br />
                    3. On a laptop, the person opens <em>Forgot password?</em> on the sign-in page,
                    types their email and the reset code shown in the box, then chooses a new
                    password. The code works for 15 minutes and stops working after 5 wrong tries.
                    <br />
                    4. You can also send the reset link. It works for 60 minutes.
                    <br />
                    The link uses the <em>School address for teachers</em> from{' '}
                    <em>Manage → School name and features</em>. If that is empty, it uses the
                    address you opened Manage at. Open Manage at the school address (for example
                    ares.local), not as localhost on the server itself, so the phone can reach the
                    link.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.roles') && (
                <GuideAccordionPanel id="manage.roles" title="Manage user roles" who={['site']}>
                  <StepGuideLink guide={manageColleagues} />
                  <OpenInManage panel="users.accounts" />
                  <ol className="guide-steps">
                    <li>
                      On a computer, open <em>Manage → People</em>, then open the person’s row.
                    </li>
                    <li>
                      Under <em>Access</em>, choose <em>Can edit</em> or <em>Administers</em> for
                      each subject and grade they should manage. Choose <em>—</em> to remove their
                      access there.
                    </li>
                    <li>
                      Tick <em>Site administrator</em> if they need to manage the whole site.
                    </li>
                    <li>
                      Choose <em>Save access</em>.
                    </li>
                  </ol>
                  <p>
                    People added with a password have access choices straight away. People who were
                    given a code show the access choices after they have signed in and chosen a
                    password.
                  </p>
                  <p>
                    Only a Site administrator can appoint, replace, or remove a Subject-grade
                    administrator. Open <em>Roles &amp; Access</em> to see who manages or can edit
                    each subject and grade. Choose a box there, then choose a person’s name to see
                    their access here. A Subject-grade administrator can hand over their role there
                    to someone who already has editing access.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.curriculum') && (
                <GuideAccordionPanel
                  id="manage.curriculum"
                  title="Set up subjects and grades"
                  who={['site']}
                >
                  <OpenInManage panel="curriculum" />
                  <p>
                    Use a computer to add or change subjects and grades. On a phone you can only
                    view the table. Grades without lesson plans are hidden there.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      Open <em>Manage</em> and choose <em>Subjects and grades</em> to expand it.
                    </li>
                    <li>
                      Below the table, type the name under <em>New subject</em> and choose{' '}
                      <em>Add subject</em>.
                    </li>
                    <li>Tick the grades the subject is taught in.</li>
                    <li>
                      Choose a grade under <em>New grade</em> and choose <em>Add grade</em>.
                    </li>
                    <li>
                      To change a subject name, choose <em>Edit</em> beside the subject. Change the
                      name and choose <em>Save name</em>.
                    </li>
                    <li>
                      To delete a grade from a subject, untick its box. Delete its lesson plans
                      first. If you deleted them recently, wait until <em>Recently deleted</em> no
                      longer holds them. The message tells you the date.
                    </li>
                    <li>
                      To delete a subject, first untick all its grade boxes. Choose <em>Edit</em>{' '}
                      beside the subject, then choose the <em>Delete</em> button with its name.
                    </li>
                  </ol>
                  <p>
                    The subject name and grade must match the lesson file. An upload can also create
                    missing subjects and grades after asking you.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.upload') && (
                <GuideAccordionPanel
                  id="manage.upload"
                  title="Upload lesson plans, presentations and documents"
                  who={ADMINS}
                >
                  <OpenInManage panel="upload" />
                  <StepGuideLink guide={manageServer} />
                  <p>The site works out what each file is.</p>
                  <p>
                    Upload lesson plans, presentations, teacher aids, pictures and other files
                    together. Ask a Site administrator to upload documents such as Quick Checks and
                    Answer Keys.
                  </p>
                  <p>
                    An upload has three steps, shown in a bar at the top of the form:{' '}
                    <strong>1 Upload</strong> (send the files), <strong>2 Review</strong> (read the
                    report and answer its questions) and <strong>3 Import</strong> (add the files).
                    Nothing is added to the library until you press <strong>Import</strong> in step
                    3.
                  </p>
                  <p>
                    Large uploads take time. Choosing a big folder can take a while before the files
                    appear, and the page may look stuck or be slow. That is normal: watch the
                    counter and the bar under it.
                  </p>
                  <ol className="guide-steps">
                    <li>
                      Open <em>Manage</em> and choose{' '}
                      <em>Upload lesson plans, presentations and documents</em> to expand it.
                    </li>
                    <li>
                      Choose a ZIP, a folder or individual files. On a phone, connect to the school
                      Wi-Fi and choose a ZIP saved on the phone. To load a whole grade from the
                      browser, choose one ZIP up to 4 GB.
                    </li>
                    <li>
                      When uploading Quick Checks or Answer Keys, choose Word or PDF copies. Include
                      the Quick Check list from the same release so the app can find the right
                      lesson.
                    </li>
                    <li>
                      Step 1, Upload: choose <strong>Upload and review</strong>. Keep the page open
                      while the files are sent; the page shows how much has gone. Step 2, Review:
                      every question for you is in the <strong>Decide before importing</strong> box
                      at the top, with the <strong>Import</strong> button. Nothing below it needs an
                      answer.
                    </li>
                    <li>
                      After a large ZIP is sent, the site checks and imports it on its own and shows
                      how far it has got. You can close the page. Open this section again to see the
                      progress or the result.
                    </li>
                    <li>
                      If lesson plans or presentations have changed, answer the one question for all
                      of them. Nothing is picked at first. Choose{' '}
                      <strong>Replace (start again at 1.0.0)</strong>,{' '}
                      <strong>Add as a new version</strong> or{' '}
                      <strong>{"Don't update these"}</strong> (keep the ones already on the site;
                      their pictures and handouts are not imported either). Replacing a lesson plan
                      or presentation deletes nothing a person saved.
                    </li>
                    <li>
                      Where a presentation says <strong>Needs your decision</strong>, choose its
                      sub-strand and lesson. Tick any lesson retirement you accept. If a ticked
                      lesson plan or presentation would take over from an ARES Official, choose{' '}
                      <strong>Replace</strong> or <strong>Add as a new version</strong> for it too.
                    </li>
                    <li>
                      Tick any new subjects and grades to create. If a subject name looks familiar,
                      tick it only if it is a separate subject.
                    </li>
                    <li>
                      Choose <strong>Check these choices</strong> after choosing destinations or
                      subjects and grades.
                    </li>
                    <li>
                      Read <strong>Needs your attention</strong>. Each kind of problem is one line
                      that says what to do, such as uploading the missing lesson plans and then the
                      same ZIP again. <strong>Everything else</strong> folds the rest into one line
                      per kind; choose <strong>Show details</strong> to see them.
                    </li>
                    <li>
                      If the upload asks for your current password, enter it to confirm the changes.
                    </li>
                    <li>
                      Step 3, Import: choose <strong>Import N files</strong>. While it imports, a
                      line and a moving bar under the button show that it is working. Then read the
                      report.
                    </li>
                  </ol>
                  <p>
                    Subject-grade administrators can use the same screen for presentations, teacher
                    aids and pictures in the subjects and grades they administer. Only a Site
                    administrator can upload lesson plans and bulk supporting files, or replace or
                    delete a whole presentation; ask one when you need that.
                  </p>
                  <p>Good to know:</p>
                  <ul>
                    <li>
                      Replace starts a new Official at 1.0.0. The old ARES versions are kept out of
                      sight for a year. Versions saved by people stay in the history, marked{' '}
                      <strong>Based on an older plan</strong> or{' '}
                      <strong>Based on an older presentation</strong>.
                    </li>
                    <li>
                      Add as a new version uses the next whole version and keeps the full history. A
                      brand-new lesson plan becomes Official at 1.0.0.
                    </li>
                    <li>
                      When a teacher’s version is Official, the upload adds the next whole version
                      for the subject-grade administrator to review.
                    </li>
                    <li>
                      A presentation whose content or teacher aids changed follows the same choice
                      as the lesson plans. A presentation marked{' '}
                      <strong>Already here (no change)</strong> keeps all its versions.
                    </li>
                    <li>
                      The app skips a release dated earlier than the newest one already here.
                      Uploading the same release again changes nothing, even if a teacher has saved
                      a version since. The report shows the replacement date if you upload a plan or
                      presentation from the replacement archive.
                    </li>
                    <li>
                      After the upload, each subject-grade administrator whose lessons changed gets
                      one message from you listing them. A long list ends with “…and N more”. See
                      the full list in the upload report. If a message cannot be sent, the report
                      says so, and the lessons are still imported.
                    </li>
                    <li>
                      Some ZIP files include a file called <em>LESSONS.json</em>. It records the
                      ARES release date and lets the program check that the files arrived undamaged.
                    </li>
                  </ul>
                  <p>If the list or the report shows a problem:</p>
                  <ul>
                    <li>
                      <strong>The lessons need a newer program.</strong> Ask the technician to
                      update {PRODUCT_NAME}, then upload the same ZIP again.
                    </li>
                    <li>
                      <strong>A file looks damaged.</strong> Get a fresh copy of the ZIP and upload
                      that instead.
                    </li>
                    <li>
                      <strong>The whole set is refused</strong> because an ARES release name was
                      reused for different lessons. Ask ARES at{' '}
                      <a href="mailto:MarkK@AresEducation.org">MarkK@AresEducation.org</a> for a
                      corrected set.
                    </li>
                    <li>
                      <strong>A lesson matches an older ARES release.</strong> The list marks it
                      before you confirm. If you do not want to import those files, cancel the
                      upload.
                    </li>
                    <li>
                      <strong>The list changed while you were reading it</strong> (for example,
                      someone else uploaded at the same time). Read the new list and confirm again.
                    </li>
                  </ul>
                </GuideAccordionPanel>
              )}

              {can('manage.repair') && (
                <GuideAccordionPanel
                  id="manage.repair"
                  title="Set an Official version for a plan"
                  who={['site']}
                >
                  <OpenInManage panel="plans.repair" />
                  <p>
                    Open <em>Manage → Lesson plans → Set an Official version</em>. This section
                    appears only when a plan has no Official version selected. Open the plan and
                    choose an available saved version to make Official.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.delete') && (
                <GuideAccordionPanel id="manage.delete" title="Delete a lesson plan" who={['site']}>
                  <OpenInManage panel="plans.delete" />
                  <p>
                    Open <em>Manage → Lesson plans → Delete a plan (all versions)</em>. Only
                    selected plans are removed, together with their versions, presentations and
                    other files. Confirm the selected plans and the consequences in the prompt
                    before proceeding.
                  </p>
                  <p>
                    Open <em>Manage → Presentations → Delete a presentation (all versions)</em> to
                    delete a presentation and all its versions and drafts.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.document-cleanup') && (
                <GuideAccordionPanel
                  id="manage.document-cleanup"
                  title="Clean up documents"
                  who={ADMINS}
                >
                  <OpenInManage panel="other-files" />
                  <p>
                    On a computer, use <em>Manage → Clean up documents</em> to find and remove
                    unwanted files. On a phone you can only view the lists.
                  </p>
                  <ul>
                    <li>
                      Open <em>Not linked to a lesson</em> to reattach a presentation or document to
                      a lesson. The Word and PDF copies of an ARES document move together.
                    </li>
                    <li>
                      Open <em>Possible duplicates</em> to compare copies. Check where each file is
                      used before deleting it.
                    </li>
                    <li>
                      Open <em>Find and delete a document</em> to search by file name or sub-strand.
                      Use the filters to narrow the list.
                    </li>
                  </ul>
                  <p>
                    Deleted files go to <em>Recently deleted</em> for 30 days. To add files, use
                    Upload.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.recently-deleted') && (
                <GuideAccordionPanel
                  id="manage.recently-deleted"
                  title="Restore from Recently deleted"
                  who={ADMINS}
                >
                  <OpenInManage panel="recently-deleted" />
                  <StepGuideLink guide={manageServer} />
                  <ol className="guide-steps">
                    <li>
                      Open <em>Manage → Recently deleted</em>. To find an item, type part of its
                      title in the search box.
                    </li>
                    <li>
                      Tick each item you want back. On a computer, the box at the top of a table
                      ticks every item in it.
                    </li>
                    <li>
                      Choose <em>Restore selected</em> under the table. A message says how many
                      items were restored.
                    </li>
                  </ol>
                  <p>
                    <em>Restore everything</em> brings back the items shown that can be restored. If
                    you have searched, it brings back only the items that match.
                  </p>
                  <p>
                    Look in the <em>{"Can't restore"}</em> sections at the bottom for items that
                    could not come back. Each section gives the reason. The other items can still be
                    restored. Once you have put the problem right, open the page again and restore
                    the item.
                  </p>
                  <p>
                    Subject-grade administrators can restore saved versions and supporting files in
                    their subjects and grades. Site administrators can also restore whole lesson
                    plans and presentations, with their Official version. A restored individual
                    version is Not Official. The green word <em>Official</em> beside a deleted
                    version means it was once the Official version.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.replaced') && (
                <GuideAccordionPanel
                  id="manage.replaced"
                  title="Delete replaced plans and presentations"
                  who={['site']}
                >
                  <OpenInManage panel="replaced" />
                  <ol className="guide-steps">
                    <li>
                      Open <em>Manage → Replaced plans and presentations</em>. This panel appears
                      when earlier ARES releases are being kept.
                    </li>
                    <li>
                      Search by title in the Lesson plans and Presentations lists. Choose{' '}
                      <em>Open</em> to look at a version.
                    </li>
                    <li>Enter your current password.</li>
                    <li>
                      Tick the versions you want to remove and choose <em>Delete selected</em>. To
                      remove all versions in the list, choose <em>Delete everything</em> at the top.
                      This also deletes versions hidden by your search.
                    </li>
                  </ol>
                  <p>
                    The deleted versions go to <em>Recently deleted</em> for 30 days.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.usage') && (
                <GuideAccordionPanel
                  id="manage.usage"
                  title="See how lessons are used"
                  who={ADMINS}
                >
                  <OpenInManage panel="usage" />
                  <p>
                    Open <em>Manage → Usage</em> to see what people opened, downloaded or emailed
                    across the school and for each subject and grade. Choose Week, Term, Year or All
                    time to change every table. While a term or year is still going, the comparison
                    uses the same number of weeks where possible. Choose <em>Show the list</em>{' '}
                    under a table to see which lessons had no lesson plan or lesson file downloaded
                    or emailed, even if someone opened them. Downloading or emailing a whole lesson
                    plan counts for every lesson in it. Use the download button below the charts to
                    save the counts and the list of unused lessons for the period you chose.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.system') && (
                <GuideAccordionPanel
                  id="manage.system"
                  title="Check site and backup status"
                  who={['site']}
                >
                  <OpenInManage panel="system.deployment" />
                  <p>
                    <em>Manage → Installation status</em> shows the site address, the address used
                    in emailed links (shown as an amber warning if email is set up and people cannot
                    open them), whether email and public sharing are available, whether PDFs are
                    working, where backups are sent, when the last backup succeeded, and whether new
                    backups are encrypted for a recovery key held by the school.
                  </p>
                  <p>
                    A successful copy does not prove the backup can be restored. Open{' '}
                    <em>Manage → Backups</em> for details about each copy. If the technician has
                    enabled backup jobs, you can make and check a backup there.
                  </p>
                  <p>
                    If <em>Manage</em> says the server and this device show different times: a
                    school server with no internet cannot set its own clock, and can lose the time
                    after a power cut. Saved dates, draft expiry and sign-in timeouts depend on the
                    server’s clock, so ask the person who manages the server to check its date and
                    time.
                  </p>
                  <p>
                    In <em>Manage → School name and features</em>, enter the <em>School name</em>{' '}
                    and choose
                    <em>Save changes</em>. Review the change and enter your password. Only a Site
                    administrator can set it. The name appears on sign-in, in the account menu, and
                    under Lesson Plans, Discussions and Manage headings. It also appears in the
                    browser tabs of sign-in, forgot password and a few other pages, but not in the
                    tabs of the main pages, such as Lessons and Guide. It never appears in the top
                    bar or generated documents. Leave School name empty to hide it. Names can have
                    up to 80 characters, on one line.
                  </p>
                  <p>
                    In <em>Manage → School name and features</em>, enter the{' '}
                    <em>School address for teachers</em>: the address teachers type to open{' '}
                    {PRODUCT_NAME} on the school Wi-Fi, for example http://ares.local:3001. Choose{' '}
                    <em>Save changes</em> and enter your password. Sign-in sheets and reset links
                    show this address. Setup fills it in with the address you used to set up the
                    school, unless that was localhost. Leave it empty to use the address you opened
                    Manage at.
                  </p>
                  <p>
                    Advanced tools is off by default. In <em>Manage → School name and features</em>,
                    switch on <em>Advanced tools</em> and choose <em>Save changes</em> to show{' '}
                    <em>Combine versions</em> and <em>Show details</em> in the editor, and{' '}
                    <em>Email</em> in a lesson page’s <em>More</em> or <em>Share</em> menu when the
                    site can send email. Teachers who can edit the plan also see <em>Email</em>{' '}
                    under <em>Presentation</em>.
                  </p>
                  <p>
                    To make this an Offline or Online school, open{' '}
                    <em>Manage → School name and features</em>, choose <em>An Offline school</em> or{' '}
                    <em>An Online school</em> next to <em>This school is</em>, then choose{' '}
                    <em>Save changes</em> and enter your password. An Online school shows the
                    internet features, such as checking online for teaching materials and updates,
                    and the Donate buttons. An Offline school hides them. In lessons and
                    discussions, a link to a website outside the school then shows{' '}
                    <em>needs internet</em>, so you know before class that it will not open at
                    school. Downloaded Word and PDF files do not change.
                  </p>
                  <p>
                    <em>{CLASSROOM_APP_NAME} is installed on this server</em> is on by default.
                    While it is on, teachers see both app buttons on the sign-in page. The account
                    menu has <em>Go to {CLASSROOM_APP_NAME}</em>. On a server without{' '}
                    {CLASSROOM_APP_NAME}, such as a test site, untick it in{' '}
                    <em>Manage → School name and features</em>, then choose <em>Save changes</em>{' '}
                    and enter your password.
                  </p>
                  <p>
                    {CLASSROOM_APP_NAME} reads Official lessons and the staff list with a{' '}
                    <em>school key</em>. The key cannot change anything. To make one, sign in to{' '}
                    {PRODUCT_NAME} as a Site administrator, open the admin page in{' '}
                    {CLASSROOM_APP_NAME} in the same browser, and choose{' '}
                    <em>Connect to {PRODUCT_NAME}</em>. <em>Manage → School name and features</em>{' '}
                    then shows when the key was made. To stop {CLASSROOM_APP_NAME} reading at once,
                    choose <em>Revoke key</em> there and enter your password. Teachers can still
                    sign in. After a backup is restored, check that a key is still there, and choose{' '}
                    <em>Connect to {PRODUCT_NAME}</em> again if it is not.
                  </p>
                  <p>
                    The school term dates come with {PRODUCT_NAME}, from the Ministry of Education
                    circular for each year, so the server does not need the internet for them. If
                    your school opens or closes on a different day, open{' '}
                    <em>Manage → Term dates</em>, choose <em>Change</em> next to that term, set the
                    first and last day, choose <em>Save</em> and enter your password. Only a Site
                    administrator can change them. Once a term has started, only its last day can
                    change. Once it has ended, its dates stay as they are.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.backups') && (
                <GuideAccordionPanel
                  id="manage.backups"
                  title="Backups and recovery"
                  who={['site']}
                >
                  <OpenInManage panel="system.backups" />
                  <StepGuideLink guide={manageServer} />
                  <p>
                    Being a Site administrator in {PRODUCT_NAME} does not give you a server login or
                    a recovery key. On the school Wi-Fi, open <strong>Manage → Backups</strong>. If
                    the technician has enabled backup jobs, you can make and check a backup here.
                  </p>
                  <p>
                    <strong>Set up backups</strong>, <strong>Back up now</strong> (or{' '}
                    <strong>Back up to USB</strong>) and <strong>Choose a backup</strong> are
                    together at the top of <strong>Backups</strong>. The last two buttons come back
                    when setup finishes or stops. While setup is waiting for you, press{' '}
                    <strong>Cancel</strong> to go back and clear the passwords from the page.
                  </p>
                  <h4>Make a backup</h4>
                  <ol className="guide-steps">
                    <li>Plug in the school’s USB backup drive.</li>
                    <li>
                      Choose <strong>Back up to USB</strong>.
                    </li>
                    <li>
                      Wait for <strong>Backup done. You can remove the drive now.</strong>
                    </li>
                  </ol>
                  <p>
                    If no USB backup is set up, choose <strong>Back up now</strong>. Wait for{' '}
                    <strong>Backup done.</strong>
                  </p>
                  {flags.onlineSchool && (
                    <>
                      <h4>Keep a copy at Kenya Lessons</h4>
                      <ol className="guide-steps">
                        <li>Finish setting up backups on this server.</li>
                        <li>
                          Ask ARES at{' '}
                          <a href="mailto:MarkK@AresEducation.org">MarkK@AresEducation.org</a> for a
                          one-time code for the server’s Installation ID.
                        </li>
                        <li>
                          Choose <strong>Also back up to kenyalessons.org (off-site)</strong>. Enter
                          the code and start the backup.
                        </li>
                        <li>
                          Check the size and time on the page. The first copy is large. You can
                          close the page while it runs.
                        </li>
                        <li>
                          Come back to <strong>Backups</strong> to see when the last off-site copy
                          was made.
                        </li>
                      </ol>
                      <p>
                        Disk and USB backups still run when the internet connection drops. Switching
                        the school to Offline pauses off-site backups and keeps the copies already
                        sent. To check or restore an off-site copy, press{' '}
                        <strong>Choose a backup</strong> and pick a copy marked{' '}
                        <strong>Kenya Lessons (off-site)</strong>.
                      </p>
                    </>
                  )}
                  <h4>Check that a backup works</h4>
                  <ol className="guide-steps">
                    <li>
                      Press <strong>Choose a backup</strong> and pick a copy.
                    </li>
                    <li>
                      Choose <strong>Check a backup</strong>.
                    </li>
                    <li>
                      Enter the backup password from the recovery sheet and choose{' '}
                      <strong>Start check</strong>.
                    </li>
                    <li>
                      Wait for <strong>This backup restores correctly</strong>. The server has
                      restored and removed a test copy.
                    </li>
                  </ol>
                  <h4>Read the status lines</h4>
                  <p>
                    Once backups are set up, the school server checks what is due five minutes after
                    startup and each hour while it is on.
                  </p>
                  <ul className="guide-steps">
                    <li>
                      <strong>Disk backup</strong>, <strong>USB backup</strong> and{' '}
                      <strong>Remote backup</strong> report each copy separately. Backup up to date
                      is judged by when the backup’s data was taken, not by when it was copied.
                    </li>
                    <li>
                      <strong>Overdue</strong> means the copy is too old. The limit is one week for
                      disk and online copies and 30 days for USB, unless the technician changes it.
                      If the USB copy is overdue, plug the drive back in so the next backup can use
                      it. For an overdue disk or online copy, ask the technician to check.{' '}
                      <strong>Not connected</strong> can be normal while the drive is away.
                    </li>
                    <li>
                      <strong>The server has just been switched on</strong> appears if the copy is
                      old and the server has been on for less than two hours. That gives the server
                      time to make the next backup.
                    </li>
                    <li>
                      <strong>None set up</strong> means there is no copy set up in that place. The
                      other backups still run. If the <strong>Disk backup</strong> line says this,
                      ask the technician to set up the disk backup. If the{' '}
                      <strong>USB backup</strong> line says this, ask about adding a USB drive for a
                      copy you can keep away from the server.
                    </li>
                    <li>
                      <strong>Routine backups</strong> shows how many days a backup ran in the past
                      week. In the first week of records, it shows the date the records started.{' '}
                      <strong>Waiting for the next backup</strong> means the server has just started
                      and no backup ran in the past week.
                    </li>
                    <li>
                      <strong>Last attempt</strong> shows whether the last try worked, failed or
                      missed a disconnected drive. A failed attempt appears straight away. Tell the
                      technician if a copy fails.
                    </li>
                    <li>
                      <strong>Agreed recovery time</strong> says how soon the school should be
                      working again. If there is no agreement, it says “Not agreed”.
                    </li>
                    <li>
                      <strong>Full recovery</strong> reads “Not yet tested” until rebuilding the
                      installation on another machine has been shown to work.{' '}
                      <strong>Who recovers</strong> shows whom to call, if recorded.
                    </li>
                    <li>
                      <strong>School recovery key</strong> shows which keys open new backups.{' '}
                      <strong>Password-locked (set up …)</strong> means you need the locked key and
                      the password from the recovery sheet.{' '}
                      <strong>School recovery key configured</strong> means the school keeps the key
                      separately. If it says <strong>Recovery needs ARES</strong>, contact ARES at{' '}
                      <a href="mailto:MarkK@AresEducation.org">MarkK@AresEducation.org</a>. The date
                      shows when the key was set up on this server. If setup reused the school’s
                      earlier key, the same key and password open backups made with it before the
                      setup date. A backup made with a different key needs that key or ARES.
                    </li>
                    <li>
                      <strong>Restore</strong> shows the result of a restore or a return to an
                      earlier version when one has run.
                    </li>
                  </ul>
                  <h4>Restore a backup</h4>
                  <p>
                    With backup jobs enabled, open <strong>Manage → Backups</strong>. Choose a
                    backup and select <strong>Restore this backup</strong>. Restoring puts the data
                    from that backup back on the site. Work saved since that backup will be lost.{' '}
                    <strong>Undo restore</strong> is available for 30 days after a browser restore
                    of a backup. Undo puts back the data you had before the restore. Work saved
                    since the restore will be lost from the live site.
                  </p>
                  <p>
                    On a replacement server, sign in as its Site Administrator and plug in the
                    school’s USB backup drive. If <strong>Set up this school</strong> is open,
                    choose <strong>Back to Manage</strong>. You can use{' '}
                    <strong>Choose a backup</strong> before setting up backups. Pick the copy by its
                    date and drive name. Restoring from another server replaces the data and
                    accounts on this server. After the restore, sign in with an account from the
                    backup.
                  </p>
                  <p>
                    See the <TechnicianGuideLink /> for backup setup and restore steps.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.update') && (
                <GuideAccordionPanel
                  id="manage.update"
                  title={`Update ${PRODUCT_NAME}`}
                  who={['site']}
                >
                  {updateBrowserEnabled() && <OpenInManage panel="system.update" />}
                  <p>
                    When browser updates are enabled, open{' '}
                    <strong>Manage → Update {PRODUCT_NAME}</strong>. Choose{' '}
                    <strong>Open update</strong>.
                  </p>
                  <p>
                    You can get an update from a phone or computer, a USB key, the internet or the
                    server image. Ask teachers to save their work first. The site will be
                    unavailable for a few minutes.
                  </p>
                  <p>
                    On an Offline school (one with no internet), this panel has{' '}
                    <strong>Check for newer versions from this phone or computer</strong>. Choose it
                    when your phone or computer has its own internet, such as mobile data, not the
                    school Wi-Fi. The update files come from the release page on GitHub, and the
                    teaching materials from Kenya Lessons. For the steps, see the{' '}
                    <TechnicianGuideLink section="keep-an-offline-school-up-to-date" />.
                  </p>
                  <p>
                    An update changes the program. To add new lessons, upload the teaching materials
                    ZIP separately.
                  </p>
                  <p>
                    If <strong>Go back to version…</strong> is available, you can choose it and
                    confirm with <strong>Go back</strong>. This puts back the previous version and
                    the data from before the update. Work saved since the update will be lost.
                  </p>
                  <p>
                    For the steps, see the <TechnicianGuideLink section={UPDATE_GUIDE_SECTION} />.
                  </p>
                </GuideAccordionPanel>
              )}

              {can('manage.discussions') && (
                <GuideAccordionPanel
                  id="manage.discussions"
                  title="Switch and moderate Discussions"
                  who={['site']}
                >
                  <OpenInManage panel="system.features" />
                  <p>
                    Discussions are on by default. In <em>Manage → School name and features</em>,
                    change <em>Discussions enabled</em> and choose <em>Save changes</em>. Review the
                    change and enter your password. The switch stays unchanged until Save succeeds.
                    If someone else saved settings first, reload before saving.
                  </p>
                  <p>
                    Open a thread and choose <em>More</em>, beside <em>Back to discussions</em> at
                    the top. Use <em>Pin</em> or <em>Unpin</em> to change its position. Use{' '}
                    <em>Mark as handled</em> when the problem has been dealt with. Everyone then
                    sees <em>Handled</em> on it, and <em>Most discussed</em> stops counting it as
                    open. <em>Mark as open</em> takes the mark away. <em>Delete thread</em> removes
                    the entire thread and every reply, and cannot be undone. <em>Redact</em> on a
                    thread lets you remove the title, opening post, or both. To remove one reply’s
                    text, choose <em>⋯</em> on the line with the reply’s name and date, then{' '}
                    <em>Redact</em>. Redaction cannot be undone. Existing backups keep the text
                    until they age out. Each action asks for confirmation.
                  </p>
                  <p>
                    Switching Discussions off hides its pages and entry points from other users;
                    existing discussions are kept. The <em>Discuss</em> menu item stays, and opens{' '}
                    <em>Most edited</em>. Notes for later are switched off too: nobody can add or
                    see them until Discussions are on again, but the notes are kept. Follow{' '}
                    <em>Moderate discussions</em> beside the switch to read, redact or delete while
                    it is off. This view has no search, posting, pinning or unread tracking, and no
                    Handled button.
                  </p>
                </GuideAccordionPanel>
              )}
            </GuideAccordionPanel>
          )}

          {can('role-notes') && (
            <GuideAccordionPanel
              id="role-notes"
              title="How teachers and administrators work together"
              subtitle="The example chart and good-to-know facts."
            >
              <RolesChart />
              <p>How the roles fit together, using the people above:</p>
              <ul className="guide-list">
                <li>
                  <strong>Everyone is a Teacher.</strong> Anyone who can sign in can find, read,
                  print and share lesson plans in every subject and grade. Njeri can do exactly
                  that.
                </li>
                <li>
                  <strong>Editing access</strong> is given for one subject and grade at a time.
                  Otieno’s access to Biology Grade 10 does not include Biology Grade 11.
                </li>
                <li>
                  <strong>A Subject-grade administrator</strong> looks after one subject and grade.
                  Achieng marks the Official version of Chemistry Grade 10 lessons and can give or
                  remove editing access there. Each subject and grade has at most one administrator.
                </li>
                <li>
                  <strong>The Site administrator</strong> can manage the whole site, including
                  choosing who administers each subject and grade.
                </li>
                <li>
                  <strong>One person can hold several roles.</strong> Notice that Wafula teaches
                  Chemistry at both Grade 10 and Grade 11, and is also the Site administrator.
                </li>
              </ul>
              <p className="guide-role-notes__more">Also good to know:</p>
              <ul className="guide-list">
                <li>
                  Every lesson plan has one <em>Official</em> version at a time. Teachers open the
                  Official version first. You can open other saved versions for subjects and grades
                  you can edit.
                </li>
                <li>
                  Only the account owner and Site administrators can see an email address. In{' '}
                  <em>Manage → Roles &amp; Access</em>, Subject-grade administrators can see
                  addresses only for people listed under the subjects and grades they manage.
                </li>
              </ul>
            </GuideAccordionPanel>
          )}
        </div>
      </GuideAccordion>

      {plainTeacher && (
        <aside className="guide-box guide-editing">
          <h2>Want to help improve lesson plans?</h2>
          <p>
            Teachers can be given editing access for a subject and grade. Ask from{' '}
            <strong>
              <Link href={TEACHING_PATH}>What I teach</Link>
            </strong>{' '}
            in your account menu, or from the bottom of any lesson page. You will get a short tour
            of editing when access is given.
          </p>
        </aside>
      )}

      <footer className="guide-footer">
        <div className="guide-footer__credit">
          <span>
            Lesson Plans by{' '}
            <OutsideSiteLink href="https://areseducation.org" online={flags.onlineSchool}>
              ARES Education
            </OutsideSiteLink>{' '}
            and{' '}
            <OutsideSiteLink href="https://www.seavuria.org" online={flags.onlineSchool}>
              SeaVuria
            </OutsideSiteLink>
          </span>
          {/* Donating needs the internet, so an Offline school (issue 897) does not offer it. */}
          {flags.onlineSchool && (
            <>
              <span className="guide-footer__support">
                Help both organisations continue this work.
              </span>
              <div className="guide-footer__actions">
                <a
                  className="btn guide-footer__donate"
                  href="https://areseducation.org/donate.html"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Donate to ARES Education
                </a>
                <a
                  className="btn guide-footer__donate"
                  href="https://www.seavuria.org/donate"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  Donate to SeaVuria
                </a>
              </div>
            </>
          )}
        </div>
        <AppVersion />
      </footer>
    </article>
  )
}
