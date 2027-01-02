/**
 * Guide parity guard — every pinned load-bearing rule must appear on both surfaces. The in-app
 * guide is capability-scoped; USER_GUIDE.md remains the complete, unscoped offline reference.
 *
 * ⚑ THIS EXISTS BECAUSE A DOCUMENTED OBLIGATION HAS FAILED TWICE. `USER_GUIDE.md`'s own header says
 * "This file mirrors the in-app guide at `/guide`; keep the two in step when either changes", and
 * `docs/archive/DESIGN-editor-usability-2026-07-25.md` says "`/guide` and `USER_GUIDE.md` move in the same PR.
 * Guide drift has been caught in review here before". Twice was not enough:
 *
 *   - `docs/archive/BUILD-HISTORY-2026-06-TO-07.md`: "USER_GUIDE / in-app guide contradicted each
 *     other and the code on Teacher version access."
 *   - Found 2026-08-21: `USER_GUIDE.md` still said "Email addresses are visible only to the account
 *     owner and Site administrators" — false since the SPEC §8 carve-out of 2026-08-02 — while the
 *     page said nothing at all. One file wrong, the other silent, which is the worst pairing: a
 *     reviewer comparing them sees no contradiction to catch.
 *
 * So the rule is enforced rather than asked for. A prose-mirroring rule cannot be checked by diffing
 * two files that are deliberately different formats, so what is pinned is the set of LOAD-BEARING
 * CLAIMS — the sentences a user could act on and be wrong about. Wording is free; these facts are not.
 *
 * ⚑ WHY NOT SKIP WHEN THE FILE IS MISSING. `USER_GUIDE.md` lives at the repo root, outside the `app/`
 * workspace the container mounts, so it arrives via one bind mount in `scripts/in-deps.sh` — the same
 * mechanism, and for the same reason, as the root `.env.example` that `envTemplateParity.spec.ts`
 * needs (ONE file, never the workspace: a workspace mount would put `.git`, and the GITHUB_TOKEN a
 * checkout persists in it, inside a container running third-party dev dependencies). If that mount is
 * absent this suite FAILS with a named error rather than skipping. A guard that quietly does nothing in
 * CI is worse than no guard, because its green tick is read as coverage.
 *
 * ⚑ `docs/OPS.md` arrives the same way (2026-12-11). The technician's steps moved out of the Guide into
 * its Part 1, so their pins are checked against that file, and a moved pin is not dropped on the way.
 */
import { readFileSync } from 'fs'
import { join } from 'path'

import { describe, expect, it } from 'vitest'

import { CLASSROOM_APP_NAME, PRODUCT_NAME, SUITE_NAME } from '@/lib/productName'

import { REPO_ROOT } from '../helpers/repoRoot'

const APP_DIR = join(__dirname, '..', '..')

const GUIDE_MD = join(REPO_ROOT, 'USER_GUIDE.md')
const GUIDE_PAGE = join(APP_DIR, 'src', 'app', '(frontend)', 'guide', 'page.tsx')
const OPS_MD = join(REPO_ROOT, 'docs', 'OPS.md')

function read(path: string, hint: string): string {
  try {
    return readFileSync(path, 'utf8')
  } catch {
    throw new Error(
      `guideParity: cannot read ${path}. ${hint} (see this spec's docblock — do not "fix" this by skipping.)`,
    )
  }
}

/**
 * Part 1 of `docs/OPS.md` only — the technician's steps. Part 2 is written for the ARES operator and
 * repeats some of the same words, so a match there would prove nothing about the technician's steps.
 */
function opsPart1(source: string): string {
  const start = source.indexOf('# Part 1 — For the school technician')
  const end = source.indexOf('# Part 2 —')
  if (start < 0 || end <= start) {
    throw new Error(
      'guideParity: docs/OPS.md has no "# Part 1 — For the school technician" section ending before "# Part 2 —".',
    )
  }
  return source.slice(start, end)
}

/**
 * Flatten either format to comparable prose.
 *
 * The two files say the same things in different markup, so a claim has to survive JSX tags, JSX
 * entities, Markdown emphasis, and the line wrapping both use at ~100 columns. Whitespace is
 * collapsed last so a claim can span a wrapped line — which every interesting one does.
 */
function flatten(source: string): string {
  return (
    source
      // The page shows the names from the constants; before `_` is stripped
      .replace(/\{PRODUCT_NAME\}/g, PRODUCT_NAME)
      .replace(/\{CLASSROOM_APP_NAME\}/g, CLASSROOM_APP_NAME)
      .replace(/\{SUITE_NAME\}/g, SUITE_NAME)
      .replace(/\{' '\}/g, ' ') // JSX explicit space
      .replace(/<[^>]+>/g, ' ') // JSX/HTML tags
      .replace(/&rsquo;/g, '’')
      .replace(/&mdash;/g, '—')
      .replace(/&nbsp;/g, ' ')
      .replace(/&amp;/g, '&') // Last of the entities, so `&amp;nbsp;` is not decoded twice
      .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1') // Markdown links → their visible labels
      .replace(/`/g, '') // Markdown code spans: the words stay, the backticks go
      .replace(/\*\*|__|\*|_/g, '') // Markdown emphasis
      .replace(/\s+/g, ' ')
  )
}

/**
 * The claims. Each one is a fact a user could act on and be wrong about — not a phrasing preference.
 * Adding a rule to one file and not the other is exactly what this list refuses.
 */
const CLAIMS: { what: string; claim: string }[] = [
  {
    what: 'Offline pauses off-site backups and keeps the existing copies',
    claim:
      'Switching the school to Offline pauses off-site backups and keeps the copies already sent.',
  },
  // Issue 1302.
  {
    what: 'when a presentation offers Compare, and where to choose its versions',
    claim:
      'It appears when the presentation has more than one version. Then choose the two versions at the top of the page.',
  },
  {
    what: 'what red and green mean when comparing presentations, and what is not compared',
    claim:
      'Red words on the left were removed. Green words on the right were added. Only the words on each slide and the teacher notes are compared.',
  },
  // Issue 1309.
  {
    what: 'editing a lesson plan needs a computer, and what Edit does on a phone',
    claim:
      'You need a computer to edit a lesson plan. On a phone, Edit on the lesson page opens a box that says Editing needs a wider screen',
  },
  {
    what: 'what a saved lesson plan version says on a phone',
    claim:
      'A saved version opened from Manage says To edit this lesson plan, open this page on a computer.',
  },
  {
    what: 'where to change your display name',
    claim:
      'change the name other people see on your messages and posts, open the menu under your initials (top right) and choose Change display name',
  },
  {
    what: 'a teacher cannot use notes for later while Discussions are off',
    claim:
      'Notes for later are off too: you cannot add or see them until Discussions are on again. Your notes are kept.',
  },
  {
    what: 'switching Discussions off switches notes for later off, and keeps them',
    claim:
      'Notes for later are switched off too: nobody can add or see them until Discussions are on again, but the notes are kept.',
  },
  { what: 'school name setting and clearing', claim: 'Leave School name empty to hide it' },
  // Issue 1088: one sign-in with Classroom Navigator.
  {
    what: 'the sign-in buttons choose the app',
    claim: 'choose Classroom Navigator or Content Manager',
  },
  {
    what: 'Enter uses the app remembered in this browser',
    claim: 'This browser remembers your choice for next time. Press Enter to use that choice.',
  },
  {
    what: 'the Go to Classroom Navigator button is in the account menu',
    claim: 'choose the blue Go to Classroom Navigator button.',
  },
  {
    what: 'the account menu opens Classroom Navigator in a new tab',
    claim: 'Classroom Navigator opens in a new tab',
  },
  {
    what: 'the first-sign-in teaching grid comes before Classroom Navigator',
    claim: 'when you first sign in, answer it or choose Skip for now',
  },
  {
    what: 'teachers choose an app when they confirm their first password',
    claim: 'If you are choosing your first password, choose an app under Confirm and go to',
  },
  {
    what: 'the Classroom Navigator setting is on by default and turned off on a server without it',
    claim: 'Classroom Navigator is installed on this server is on by default.',
  },
  {
    what: 'sign-in sheets and reset links use the saved school address for teachers (issue 979)',
    claim: 'Sign-in sheets and reset links show this address.',
  },
  {
    what: 'an empty school address falls back to the address Manage was opened at (issue 979)',
    claim: 'Leave it empty to use the address you opened Manage at.',
  },
  {
    what: 'school name never changes top bar or documents',
    claim: 'It never appears in the top bar or generated documents',
  },
  {
    what: 'release dates beside version numbers',
    claim: 'When ARES supplies a release date, it appears beside the version number.',
  },
  { what: 'ARES update notice duration', claim: 'a notice shows for 30 days' },
  {
    what: 'long upload summary message is shortened',
    claim: 'See the full list in the upload report',
  },
  {
    what: 'Combine suggestion dismissal is temporary',
    claim: 'Not now hides the suggestion until you reload the page',
  },
  // Issue 772: an upload never deletes what a person saved, for plans and presentations alike.
  {
    what: 'replacing by upload deletes nothing a person saved',
    claim: 'Replacing a lesson plan or presentation deletes nothing a person saved.',
  },
  {
    what: 'upload preserves a teacher Official',
    claim: 'the upload adds the next whole version for the subject-grade administrator to review',
  },
  {
    what: 'upload skips older releases',
    claim: 'The app skips a release dated earlier than the newest one already here',
  },
  {
    // Issue 908: until then Replace was selected first; now Import waits for an answer.
    what: 'the one question for changed lesson plans and presentations starts unanswered',
    claim: 'Nothing is picked at first',
  },
  // Issue 740. Split at the emphasis: the flattened JSX keeps a space before the full stop.
  {
    what: 'presentation versions are made Official from Manage',
    claim: 'To make a saved presentation version Official, open it from Manage → Presentations',
  },
  {
    what: 'presentation version numbers are their own',
    claim: 'A presentation has its own version numbers, separate from the lesson plan’s.',
  },
  // Issue 742: the presentation facts a teacher acts on before class and before an ARES upload.
  {
    what: 'presentation versions are numbered on their own, apart from the lesson plan’s',
    claim: 'Lesson plan 1.0.4 can use presentation 1.0.1',
  },
  {
    // The upload fingerprints the presentation and its teacher aids together (`deckImportFingerprint`),
    // and only a Site administrator may approve replacing a presentation (issue 772: nothing deleted).
    what: 'an ARES upload of a changed presentation or its aids keeps saved versions and drafts',
    claim:
      'When ARES sends a changed presentation or changed teacher aids, a Site administrator chooses how it comes in. Nothing you saved is deleted: your saved versions and drafts of that presentation stay.',
  },
  {
    // A draft is not a version: only a saved version can be downloaded, so a draft must be saved first.
    what: 'only Save as new version makes a numbered version; a draft has no number',
    claim:
      'Save as new version makes a new numbered version; Save as draft keeps a private draft with no number',
  },
  // Issues 1295 and 1296: the save box, and the page its answers are counted on.
  {
    what: 'the save box asks why, and an answer is optional',
    claim: 'A small box asks Why did you change it? You do not have to answer.',
  },
  {
    what: 'who can read the note written in the save box',
    claim: 'The note stays with the version, where people who can open that version can read it.',
  },
  {
    what: 'who can read the note written with a lesson plan',
    claim: 'People who can edit this subject and grade can read the note on',
  },
  {
    what: 'where to read that note',
    claim: 'To read it, view the presentation, press More',
  },
  {
    what: 'what a Most edited row is in each list',
    claim:
      'The first is for presentations: each row is one slide. The second is for lesson plans: each row is one part of a lesson plan',
  },
  {
    what: 'how Most edited names an added or removed lesson',
    claim: 'If a teacher adds or removes a lesson, the row says Whole lesson',
  },
  { what: 'Most edited does not count a moved lesson', claim: 'Moving a lesson is not counted.' },
  {
    what: 'who can open the versions behind a Most edited row',
    claim:
      'If you can edit that subject and grade, press a row to see the versions that changed it',
  },
  {
    what: 'Most edited stays without discussions',
    claim: 'It stays open when discussions are switched off: Discuss then opens it directly.',
  },
  {
    what: 'what Most edited never counts',
    claim: 'Uploads from ARES, drafts and notes for later are never counted.',
  },
  {
    what: 'Most edited keeps the ARES versions apart',
    claim: 'Slide numbers can change in a new ARES version, so each one has its own rows.',
  },
  {
    what: 'teacher notes are for the teacher, not the projector',
    claim: 'Keep the teacher notes for your own use',
  },
  { what: 'search does not search reply bodies', claim: 'Search covers titles only' },
  {
    what: 'administrator thread deletion',
    claim: 'Only a Site administrator can delete a thread',
  },
  {
    what: 'how long an author can edit a post (issue 1235)',
    claim: 'You can edit it for 15 minutes after posting',
  },
  {
    what: 'what a withdrawn post shows (issue 1235)',
    claim: 'Everyone then sees Withdrawn by the author instead of your text',
  },
  { what: 'the version discussion entry point', claim: 'Start a forum discussion…' },
  { what: 'the after-save discussion entry point', claim: 'Post about these changes' },
  // SPEC §5 Drafts (2026-10-17): the retention a teacher plans around, stated identically on both.
  {
    what: 'how long a draft is kept',
    claim: 'A draft is kept for 30 days after you last worked on',
  },
  { what: 'the dot changes only on navigation', claim: 'The dot updates on navigation or reload' },
  { what: 'forum drafts are not persisted', claim: 'Your forum text stays only in the form' },
  { what: 'the switch defaults on', claim: 'Discussions are on by default' },
  {
    what: 'Save requires the administrator password',
    claim: 'Review the change and enter your password',
  },
  {
    what: 'redaction does not purge backups',
    claim: 'Existing backups keep the text until they age out',
  },
  {
    what: 'the limited off-state moderation view',
    claim: 'This view has no search, posting, pinning or unread tracking',
  },
  {
    what: 'the Offline or Online school setting (issue 897) and its outside-link label',
    claim: 'a link to a website outside the school then shows needs internet',
  },
  {
    what: 'the first setup question, Offline or Online (issue 897)',
    claim: 'This decides which internet features appear',
  },
  {
    what: 'the shared ARES Education and SeaVuria credit',
    claim: 'Lesson Plans by ARES Education and SeaVuria',
  },
  {
    // ⚑ The two files CONTRADICTED each other here until 2026-08-29, found by an independent review.
    // `/guide` said unavailable fields "are shown but marked read-only"; `USER_GUIDE.md` said the
    // editor shows "only the fields you may change". The Markdown was right — `adminOnly` applies an
    // `admin.condition`, so those fields are not rendered at all. A teacher reading the in-app guide
    // would have gone looking for read-only boxes that do not exist. ⚑ This is the exact pairing the
    // file header calls the worst kind: one surface wrong, the other correct, so a reviewer comparing
    // them sees a difference and cannot tell which way it should resolve.
    what: 'the editor shows a teacher only the fields they may change, not disabled ones',
    claim: 'showing only the fields you may change',
  },
  {
    what: 'the panel path, renamed from "Editing access" on 2026-08-18',
    claim: 'Manage → Roles & Access',
  },
  {
    what: 'a handover cannot be undone by the person who made it (D6a, amended 2026-08-19)',
    claim: 'Only a Site administrator can make you an administrator again',
  },
  {
    what: "the successor must already hold editing access — the operator's blast-radius narrowing",
    claim: 'someone who already has editing access',
  },
  {
    what: 'removal is Site-Admin-only, and nobody may resign',
    claim:
      'Only a Site administrator can appoint, replace, or remove a Subject-grade administrator',
  },
  {
    what: 'teaching grades are grey on computers and hidden on phones until plans arrive',
    claim: 'Until lesson plans arrive for a grade, it is grey on a computer and hidden on a phone.',
  },
  {
    what: 'Roles & Access gives editing access from the panel under the table (#1141)',
    claim: 'To add a person, type their name or email under Give editing access to',
  },
  {
    what: 'a Subject-grade administrator opens only their own Roles & Access boxes (#1141)',
    claim: 'Subject-grade administrators can open only their own boxes; the others are grey',
  },
  {
    what: 'a handover offers only people who can already edit (#1141)',
    claim: 'The list shows people who already have editing access there',
  },
  {
    what: 'Subjects and grades can only be viewed on a phone',
    claim: 'On a phone you can only view the table. Grades without lesson plans are hidden there.',
  },
  {
    what: 'new subjects are added below the table',
    claim: 'Below the table, type the name under New subject and choose Add subject',
  },
  {
    what: 'adding a grade uses New grade and Add grade',
    claim: 'Choose a grade under New grade and choose Add grade',
  },
  {
    what: 'renaming a subject starts with Edit',
    claim:
      'To change a subject name, choose Edit beside the subject. Change the name and choose Save name',
  },
  {
    what: 'a grade stays while Recently deleted holds its items (#1183)',
    claim:
      'If you deleted them recently, wait until Recently deleted no longer holds them. The message tells you the date.',
  },
  {
    what: 'deleting a subject starts by unticking its grades and choosing Edit',
    claim:
      'To delete a subject, first untick all its grade boxes. Choose Edit beside the subject, then choose the Delete button with its name.',
  },
  {
    // ⚑ Added 2026-08-30 with the lesson page's own PDF/Word pair. Both guides said "on a lesson
    // page, all downloads live in the Share menu" — true from 2026-07-17 until that change, and the
    // exact shape of claim this list exists to catch: a reader who believes it goes hunting through
    // a menu for two buttons now sitting in front of them.
    what: 'the lesson page opens a PDF from the download bar',
    claim: 'choose PDF beside Lesson plan to open a copy in a new tab',
  },
  {
    // ⚑ Added 2026-10-07 with the student/teacher split. Until then the single Final explanation printed
    // the exemplar answers under a "Student Assessment Document" title — handing it out gave students the
    // answers. The new split only helps if teachers know which document is which.
    what: 'the Teacher Key carries the answers and must not be given to students',
    claim: 'has the answers for the teacher',
  },
  // Role notes chart (2026-11-10): the worked example's rules, stated identically under both charts.
  {
    what: 'editing access is per subject-grade, never a whole subject',
    claim: 'Editing access is given for one subject and grade at a time',
  },
  {
    what: 'one person can hold several roles at once',
    claim: 'One person can hold several roles',
  },
  {
    what: 'the SPEC §8 email carve-out — the claim that was outright false until 2026-08-21',
    claim: 'addresses only for people listed',
  },
  {
    what: 'a teacher on an email-less installation is NOT locked out — reveal-reset-link (D5) exists, and the guide said only "emails you a reset link" until 2026-08-22',
    claim: 'create a reset link and give it to you directly',
  },
  {
    what: 'the Site-Admin capability that rescues the case above, previously undocumented for users',
    claim: 'make a password reset and give one of its three parts',
  },
  {
    what: 'the password reset action has its agreed name (issue 1391)',
    claim: 'Make a password reset',
  },
  {
    what: 'the reset link is also shown as a QR code, so a teacher can open it without email or typing (2026-10-31)',
    claim: 'points their camera at the QR code on the school Wi-Fi',
  },
  {
    what: 'someone at a laptop with no phone can reset with the short code (2026-11-01)',
    claim: 'types their email and the reset code shown in the box',
  },
  {
    what: 'a fresh installation has no factory account or password',
    claim: 'There is no default username or password',
  },
  {
    what: 'the two apps and their one account (issue 1213)',
    claim:
      'Content Manager and Classroom Navigator together make Boresha Learning. You use one account for both.',
  },
  {
    what: 'the first setup form takes both school fields',
    claim: 'Enter the school name and ARES school code',
  },
  {
    what: 'the materials step previews the chosen sources',
    claim: 'See what this school will get',
  },
  { what: 'teachers can be added later', claim: 'Skip teachers' },
  { what: 'backups is the last step before Done', claim: 'Finish setup' },
  { what: 'Done leads to Manage', claim: 'Done. Check the school details and choose Go to Manage' },
  {
    what: 'the copied-server screen explains which records are there',
    claim:
      'This server was set up before means the server has records from a school set up on a different machine',
  },
  {
    what: 'the technician gets the code for the school in the copy from ARES',
    claim: 'They can find it in the ARES school list or on that school’s ARES server.',
  },
  {
    what: 'teachers can use the site before files are ready',
    claim: 'You can use the site while the server works.',
  },
  {
    what: 'Manage shows the item count and percentage during preparation',
    claim: 'You can see how many items are prepared and the percentage.',
  },
  {
    what: 'what a partial preparation result means',
    claim:
      'Teaching materials ready, except … shows how many items the server could not prepare ahead.',
  },
  { what: 'the update has its own box', claim: 'Manage → Update Content Manager' },
  {
    what: 'Add people accepts CSV or Excel with an optional heading row',
    claim:
      'You can also choose a CSV or Excel file. Put First name, Last name, Email and, if you like, Password in that order. A heading row is optional.',
  },
  {
    what: 'the five headings on Manage (issue 1142)',
    claim: 'Manage has up to five headings: People, Lesson Materials, School, Reports and Server.',
  },
  {
    what: 'what needs a computer on Manage (issue 1142)',
    claim:
      'These need a computer: Subjects and grades, Roles & Access, changing a person’s access, and Clean up documents.',
  },
  {
    what: 'the four update sources',
    claim: 'an update from a phone or computer, a USB key, the internet or the server image',
  },
  {
    what: 'the Offline check button, which asks the phone or computer to check for newer versions',
    claim: 'Check for newer versions from this phone or computer',
  },
  {
    what: 'the site restarts during an update',
    claim: 'The site will be unavailable for a few minutes',
  },
  { what: 'the button that confirms going back', claim: 'confirm with Go back' },
  {
    what: 'new teaching materials are uploaded separately from program updates',
    claim: 'To add new lessons, upload the teaching materials ZIP separately.',
  },
  {
    what: 'restore is available in the browser',
    claim: 'Choose a backup and select Restore this backup',
  },
  {
    what: 'browser restore gives 30 days to undo',
    claim: 'Undo restore is available for 30 days after a browser restore',
  },
  { what: 'uploading on a phone', claim: 'choose a ZIP saved on the phone' },
  {
    what: 'a whole grade can be uploaded in one ZIP',
    claim: 'To load a whole grade from the browser, choose one ZIP up to 4 GB',
  },
  {
    what: 'Site Administrator approval is the default for new accounts on every site',
    claim: 'New accounts need Site Administrator approval by default.',
  },
  {
    what: 'Combine and Show details are Advanced tools (2026-10-20), so a teacher knows whom to ask',
    claim: 'Combine versions and Show details appear when Advanced tools is switched on',
  },
  {
    what: 'Standard never strands a Combine that was already under way',
    claim: 'An unfinished combination can still be restored and saved when Advanced tools is off',
  },
  {
    what: 'Email needs both Advanced tools and a site that can send email',
    claim: 'Email appears when the site can send email and Advanced tools is on',
  },
  {
    what: 'the switch is display only',
    claim: 'Advanced tools is off by default',
  },
  {
    what: 'term dates ship with the program (issue 878), so a school server with no internet has them',
    claim:
      'from the Ministry of Education circular for each year, so the server does not need the internet for them',
  },
  {
    what: 'the backup status distinguishes successful transport from demonstrated recovery',
    claim: 'does not prove the backup can be restored',
  },
  {
    what: 'Manage can make and check a backup when the technician enables jobs',
    claim: 'the technician has enabled backup jobs, you can make and check a backup there',
  },
  {
    what: 'the USB backup confirms removal after it finishes',
    claim: 'Backup done. You can remove the drive now.',
  },
  {
    what: 'checking a backup confirms that the test copy was restored and removed',
    claim: 'The server has restored and removed a test copy.',
  },
  {
    what: 'password recovery requires the encrypted identity as well as the backup',
    claim: 'and the password from the recovery sheet',
  },
  {
    what: 'a reused school key can open backups from before this server’s setup date',
    claim: 'the same key and password open backups made with it before the setup date',
  },
  {
    what: 'the recovery-key status describes the off-box school key accurately',
    claim: 'new backups are encrypted for a recovery key held by the school',
  },
  {
    what: 'Site Administrator is an application role, not server or private-key access',
    claim:
      'Being a Site administrator in Content Manager does not give you a server login or a recovery key',
  },
  {
    what: 'recovery instructions branch by the reported key state',
    claim: 'Recovery needs ARES',
  },
  {
    // Design A5 (2026-10-21): the backup statements live on their own box, and freshness is judged by
    // the data a backup holds — the fact an operator would otherwise misread from an upload time.
    what: 'backup freshness is judged by what the data covers, on Manage → Backups',
    claim:
      'Backup up to date is judged by when the backup’s data was taken, not by when it was copied.',
  },
  {
    what: 'full recovery is reported as untested until Phase B shows it works',
    claim: 'Full recovery reads “Not yet tested” until rebuilding the installation',
  },
  {
    what: 'the default limits for disk, online and USB copies',
    claim:
      'The limit is one week for disk and online copies and 30 days for USB, unless the technician changes it.',
  },
  {
    // Operator decision 2026-10-27: the drive normally stays plugged in, so the nightly backup reaches it.
    what: 'the overdue-USB action line',
    claim: 'If the USB copy is overdue, plug the drive back in so the next backup can use it.',
  },
  {
    // 2026-10-27: a missing default disk folder is skipped, not a failure (the Rock's deploy).
    what: 'a missing disk backup has its own next step',
    claim:
      'The other backups still run. If the Disk backup line says this, ask the technician to set up the disk backup.',
  },
  {
    what: 'a missing USB backup has its own next step',
    claim:
      'If the USB backup line says this, ask about adding a USB drive for a copy you can keep away from the server.',
  },
  // ⚑ Edit recovery had NO guide coverage at all until 2026-08-25 — a teacher met that dialog with no
  // prior explanation, and it is the one place outside version-compare showing red/green diff
  // colours. These four are the facts they could act on and be wrong about.
  {
    what: 'recovery is OFFERED, never silently applied (SPEC §5) — the guarantee that makes the whole feature safe to have',
    claim: 'never restores a draft unless you choose to',
  },
  {
    what: 'the capture is per-user, so a shared computer does not leak one teacher’s prose to the next',
    claim: 'Only you can see your drafts',
  },
  {
    what: 'the panel lists only DIFFERENCES, not the whole document (operator decision 2026-08-23)',
    claim: 'shows only what your draft changes',
  },
  {
    what: 'an older draft can be saved as a version before combining it with newer work',
    claim:
      'To bring a draft together with a newer version, save the draft as a version, then use Combine versions',
  },
  {
    what: 'discarding a draft is irreversible',
    claim: 'Discarding cannot be undone',
  },
  {
    // ⚑ Found 2026-09-24, reviewing a guide-rewrite plan. `USER_GUIDE.md` said "per subject-grade"
    // (missing that the limit is per teacher, not shared across everyone requesting that
    // subject-grade); `/guide` said "per subject" (wrong unit entirely) and also missing "per
    // teacher". `requestEditing.ts`'s own docblock is unambiguous: the throttle bucket is keyed
    // `${userId}:${sgId}` — one request per user per subject-grade per day. Neither guide said that.
    // Issue 729 replaced the per-day resend with this: while the teacher's own request is pending, the
    // lesson page shows "Editing access requested", and the action returns once it is refused.
    what: 'a pending editing request is shown on the lesson page and can be sent again after a refusal',
    claim:
      'While your request for that subject and grade is waiting, the lesson page shows Editing access requested',
  },
  {
    what: 'a subject-grade is subject + grade together, e.g. Biology Grade 10 vs. Biology Grade 11',
    claim: 'access to Biology Grade 10 does not include Biology Grade 11',
  },
  {
    what: 'saved working versions are available for the subjects and grades the reader can edit',
    claim: 'You can open other saved versions for subjects and grades you can edit',
  },
  {
    what: 'new editing access comes with a tour',
    claim: 'You will get a short tour of editing when access is given',
  },
  {
    what: 'the guided tour is replayed from the Guide menu',
    claim: 'Open the Guide menu and choose Take the guided tour again',
  },
]

/**
 * The technician's steps that moved out of the Guide on 2026-12-11 (issue 741), checked against
 * `docs/OPS.md` Part 1. A server operator acts on each of these and could get it wrong, so each stays
 * pinned — only the place changed. Pins that also describe what a site administrator sees stay in
 * CLAIMS on both guides. Claims are flattened the same way as the file, so `BACKUP_…` names match.
 */
const OPS_CLAIMS: { what: string; claim: string }[] = [
  { what: 'school setup is one resumable command', claim: 'scripts/setup-school-backups.sh' },
  {
    what: 'the ARES public key goes in .env before setup',
    claim: "ARES's public recovery key is in .env as BACKUP_AGE_RECIPIENT",
  },
  { what: 'the backup tools are installed first', claim: 'The backup tools are installed.' },
  {
    what: 'the USB drive is plugged in and mounted before setup',
    claim: "The school's USB drive is plugged in and mounted",
  },
  {
    what: 'setup does not format or mount the USB drive',
    claim: 'Setup does not format or mount drives.',
  },
  {
    what: 'the backup password is four words or at least 12 characters',
    claim: 'four random words, or lets you type your own of at least 12 characters',
  },
  {
    what: 'the backup password is typed back from paper',
    claim: 'Then type it back from the paper',
  },
  {
    what: 'setup locks the school recovery key with the backup password',
    claim: "It makes the school's recovery key and locks it with the password.",
  },
  {
    what: 'setup installs cron where the school timer is absent',
    claim: 'setup installs the nightly schedule',
  },
  {
    what: 'setup proves the first backup by restoring it into a test database',
    claim: 'checks it by restoring it into a test copy of the database',
  },
  {
    what: 'the recovery sheet goes on paper, away from the server',
    claim: 'Copy it onto paper and keep it away from the server.',
  },
  {
    what: 'the written backup password is never persisted',
    claim: 'The password is never saved in a file or log.',
  },
  {
    what: 'the backup password is not anyone’s sign-in password',
    claim: "It is not anyone's sign-in password.",
  },
  {
    what: 'setup resumes after a power cut: same command, same password, completed steps skipped',
    claim:
      'run the same command again and type the same password. It skips the steps already done and reuses the key it already made.',
  },
  {
    what: 'a new school key cannot open older backups',
    claim: 'Backups made before that still need the earlier school key or ARES.',
  },
  {
    what: 'the manual backup command',
    claim: 'cd /srv/content-manager && scripts/backup-db.sh',
  },
  {
    what: 'the school schedule checks at boot and hourly',
    claim: 'The school timer checks five minutes after the server starts and once an hour',
  },
  {
    what: 'the backup-list command',
    claim: 'cd /srv/content-manager && scripts/restore-db.sh --list',
  },
  {
    what: 'a copy to another drive takes the files/ folder from the same backup place',
    claim: 'If you copy a backup to another drive, copy that folder too.',
  },
  {
    what: 'older backups keep their supporting files inside the backup file',
    claim: 'Older backups keep their supporting files inside the backup file.',
  },
  {
    // The browser's recovery paragraph also names the sheet password, so CLAIMS pins it on both guides.
    what: 'password-locked recovery needs the backup file, its files/ folder, the key file and the sheet password',
    claim:
      'you need the backup drive with the backup file, its files/ folder and school-recovery-key.age, and the password from the recovery sheet.',
  },
  {
    what: 'school-held key recovery needs the backup file, its files/ folder and the private key',
    claim:
      'you need the backup file and its files/ folder, plus the matching private key on the machine where the restore will run (not on the Content Manager server)',
  },
  {
    what: 'school-held key recovery needs a temporary copy of the database software on that machine',
    claim: 'a temporary copy of the database software running on that machine.',
  },
  {
    what: 'recovery replaces all data, and work saved after the backup is lost',
    claim:
      'Recovery replaces everything in Content Manager with the contents of one backup. Work saved after that backup is lost.',
  },
  {
    // Design A1 (2026-10-21): a live restore is staged and reversible until the previous database is
    // discarded — and undoing it loses work saved since, which an operator must know before choosing.
    what: 'a live restore is checked first, keeps the previous database, and undoing loses later work',
    claim:
      'It checks the backup in a separate database first, stops the application itself, and keeps the previous database until you discard it, so the restore can be undone until then. Work saved after the restore is lost if you undo it.',
  },
  {
    what: 'the disk and online backup age limit defaults to one week',
    claim:
      'BACKUP_MAX_DATA_LOSS sets the age limit for disk and online backups. It uses one week unless the school sets a limit.',
  },
  {
    what: 'the recovery time has no default',
    claim:
      'RECOVERY_TARGET_TIME is how soon the school should be working again. It shows "Not agreed" until set.',
  },
  {
    what: 'the limit settings take a number and a unit, such as 1d',
    claim: 'Write each one as a number and a unit, such as 12h, 1d or 1w.',
  },
  {
    what: 'the USB limit and its 30-day default',
    claim: 'The USB limit is BACKUP_USB_MAX_AGE (30 days unless set)',
  },
  {
    what: 'a backup place marked for another school is refused',
    claim: 'The program refuses to write to a place marked for another school',
  },
  {
    what: 'commands run from the installation folder',
    claim: 'Run every command in a terminal on the server from the installation folder',
  },
  {
    what: 'the command examples use the new default folder or the actual folder',
    claim:
      'The examples use /srv/content-manager. If you installed Content Manager in another safe folder, use that folder instead.',
  },
  {
    what: 'commands run under the login that installed the program',
    claim: 'with the same server login you used to install',
  },
  {
    what: 'an older program is updated whole, never script by script',
    claim:
      'If scripts/setup-school-backups.sh is missing, the program is older. Update the whole program; do not copy single scripts into it.',
  },
  {
    what: 'the Offline check button is named where the technician taps it',
    claim: 'Check for newer versions from this phone or computer',
  },
  {
    what: 'the release page where the update files are downloaded',
    claim: 'https://github.com/james-beep-boop/Lesson3/releases/latest',
  },
  {
    what: 'the two update files, one per server type, with the file names',
    claim: 'lesson3-offline-update-vX.Y-amd64.tar',
  },
  { what: 'the arm64 update file', claim: 'lesson3-offline-update-vX.Y-arm64.tar' },
  {
    what: 'the three update files are kept together in the USB folder',
    claim: 'ARES/lesson3-updates/',
  },
  {
    what: 'the teaching materials page, separate from the program update',
    claim: 'https://kenyalessons.org/teaching-materials/',
  },
]

const RETIRED = [
  'Manage → Editing access',
  'Create the first Site administrator',
  'It is not a button in the browser',
]

describe('the in-app guide and USER_GUIDE.md preserve shared rules', () => {
  it('decodes each entity once', () => {
    expect(flatten('A &amp; B&nbsp;C &amp;nbsp; &amp;rsquo; &amp;mdash;')).toBe(
      'A & B C &nbsp; &rsquo; &mdash;',
    )
  })

  const md = flatten(read(GUIDE_MD, 'The repo-root bind mount from scripts/in-deps.sh is missing.'))
  const page = flatten(read(GUIDE_PAGE, 'The /guide page moved?'))

  // Proves the fixtures are the files we think they are, so a claim can never pass against an empty
  // string — the way a mis-resolved path would otherwise read as "no contradiction found".
  it('reads both guides', () => {
    expect(md).toContain('Content Manager')
    expect(page).toContain('Subject-grade administrators')
  })

  it('explains both sign-in screen variants in the manual’s numbered code steps', () => {
    const codeSteps = md.split('Use your first sign-in code:')[1].split('From then on')[0]
    const [, signIn, confirm] = codeSteps.split(/ [34]\. /)
    expect(signIn).toContain(
      'If you see Sign in and go to, choose Classroom Navigator or Content Manager.',
    )
    expect(signIn).toContain('If there is one sign-in button, choose Sign in.')
    expect(confirm).toContain('If you see Confirm and go to, choose the app you want to open.')
    expect(confirm).toContain(
      'If there is one button to save your password, choose Save and sign in.',
    )
  })

  it('keeps the six school setup steps in screen order', () => {
    const manual = read(GUIDE_MD, 'USER_GUIDE.md missing')
      .split('### Set up this school')[1]
      ?.split('\n### ')[0]
    const setup = read(GUIDE_PAGE, 'The /guide page moved?')
      .split('id="manage.setup"')[1]
      ?.split('</GuideAccordionPanel>')[0]
    // Offline or Online comes first (issue 897).
    const steps = [
      'Offline or Online',
      'School',
      'Teaching materials',
      'Teachers',
      'Backups',
      'Done',
    ]
    expect([...manual!.matchAll(/^\d+\. \*\*([^*]+)\.\*\*/gm)].map((m) => m[1])).toEqual(steps)
    expect([...setup!.matchAll(/<li>\s*<strong>([^<]+)\.<\/strong>/g)].map((m) => m[1])).toEqual(
      steps,
    )
  })

  it('lists the same Manage sections, purposes and roles in both guides', () => {
    const manual = read(GUIDE_MD, 'USER_GUIDE.md missing')
      .split('### What’s in Manage')[1]
      ?.split('\n### ')[0]
    const overview = read(GUIDE_PAGE, 'The /guide page moved?')
      .split('aria-labelledby="manage.overview"')[1]
      ?.split('</table>')[0]
    expect(manual).toBeDefined()
    expect(overview).toBeDefined()
    const manualRows = [...manual!.matchAll(/^\| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/gm)]
      .slice(2)
      .map(([, ...cells]) => cells.map((cell) => cell.trim()))
    const guideRows = [
      ...overview!.matchAll(
        /<tr>\s*<th scope="row">([\s\S]*?)<\/th>\s*<td>([\s\S]*?)<\/td>\s*<td>([\s\S]*?)<\/td>\s*<\/tr>/g,
      ),
    ].map(([, ...cells]) => cells.map((cell) => flatten(cell).trim()))
    expect(guideRows).toHaveLength(17)
    expect(manualRows).toEqual(guideRows)
    expect(
      guideRows.find(([section]) => section === 'Lesson Materials → Recently deleted'),
    ).toEqual([
      'Lesson Materials → Recently deleted',
      'See and restore deleted items you manage. Teachers can restore versions they wrote for subjects and grades they can edit.',
      'Both, and Teachers with editing access',
    ])
  })

  /**
   * Issue 742 (owner decision 2026-12-11): both guides are arranged by task, in the same order, with
   * the account types up front and the teachers-and-administrators section last (issue 767 renamed
   * Role notes to "How teachers and administrators work together"). The page's headings are its
   * top-level panel titles; the manual's are its `## ` headings.
   */
  it('has the same seven sections, in the same order, on both surfaces', () => {
    const sections = [
      'Who can do what',
      'Find and read',
      'Open and download teaching materials',
      'Adapt a lesson',
      'Talk to colleagues',
      'Manage',
      'How teachers and administrators work together',
    ]
    const rawMd = read(GUIDE_MD, 'USER_GUIDE.md missing')
    const rawPage = read(GUIDE_PAGE, 'The /guide page moved?')
    expect([...rawMd.matchAll(/^## (.+)$/gm)].map((m) => m[1])).toEqual(sections)
    // A top-level panel is one whose id has no dot; its title follows on the next line.
    const pageSections = [
      ...rawPage.matchAll(/<GuideAccordionPanel\s+id="([a-z-]+)"\s+title="([^"]+)"/g),
    ].map((m) => m[2])
    expect(pageSections).toEqual(sections)
  })

  for (const { what, claim } of CLAIMS) {
    it(`states on both surfaces: ${what}`, () => {
      expect(md, `USER_GUIDE.md is missing: "${claim}"`).toContain(claim)
      expect(page, `/guide is missing: "${claim}"`).toContain(claim)
    })
  }

  it('links the manual to the local Technician guide and the app to its own page', () => {
    const md = read(GUIDE_MD, 'USER_GUIDE.md missing')
    const page = read(GUIDE_PAGE, 'The /guide page moved?')
    const incomplete = /AGE_IDENTITY=.*restore-db\.sh/
    expect(md, 'USER_GUIDE.md must not contain an incomplete restore command').not.toMatch(
      incomplete,
    )
    expect(page, '/guide must not contain an incomplete restore command').not.toMatch(incomplete)
    expect(page).not.toContain('docs/OPS.md')
    const technicianLinks = [...md.matchAll(/\[Technician guide\]\(([^)]+)\)/g)].map(
      ([, target]) => target,
    )
    expect(technicianLinks).toEqual([
      'docs/OPS.md#set-up-a-new-school',
      'docs/OPS.md#part-1--for-the-school-technician',
      'docs/OPS.md#keep-an-offline-school-up-to-date',
      'docs/OPS.md#update-content-manager',
    ])
    const technicianHeadings = [
      ...opsPart1(read(OPS_MD, 'docs/OPS.md missing')).matchAll(/^#{1,6} (.+)$/gm),
    ].map(([, heading]) =>
      heading
        .toLowerCase()
        .replace(/[^a-z0-9 -]/g, '')
        .replace(/ /g, '-'),
    )
    for (const target of technicianLinks) {
      expect(technicianHeadings).toContain(target.split('#')[1])
    }
    expect(page).toMatch(/<TechnicianGuideLink \/> for backup setup and restore steps/)
  })

  /**
   * ⚑ NO HTML CHARACTER ENTITIES IN THE PAGE, except `&amp;` — and this is a MEASURED toolchain
   * defect, not a style preference. Verified in the browser 2026-08-21 against the running dev server:
   * when a JSX text run CONTAINS an entity and BEGINS with a space (i.e. it follows `</em>` or
   * `</strong>` on the same line), that leading space is dropped from the rendered DOM. The words weld
   * together — "☆ Favoritebutton", "Messagesfrom the menu", "N versionschip", "over:in the same panel".
   *
   * Four of those were live on the deployed site and had been for months; the fifth was introduced in
   * this very change and is what led to finding the others. Neither `tsc`, ESLint nor Prettier sees it,
   * and reading the source does not reveal it — the space is right there in the file.
   *
   * Banning the entities outright is the guard, because the defect REQUIRES one: literal characters
   * (`’`, `—`, `☆` — already used throughout this file) render correctly in every position. `&amp;` is
   * exempt and safe: verified that "Roles &amp; Access" keeps its surrounding spaces, because the
   * entity sits inside the element rather than in the text run that owns the space.
   */
  it('uses literal characters, not HTML entities (an entity silently eats a leading space)', () => {
    const raw = read(GUIDE_PAGE, 'The /guide page moved?')
    const entities = [...raw.matchAll(/&[a-zA-Z]+;/g)].map((m) => m[0]).filter((e) => e !== '&amp;')
    expect(
      entities,
      `Use the literal character instead. Entities found: ${entities.join(', ')}`,
    ).toEqual([])
  })

  it('links both organizations and their separate donation destinations', () => {
    const rawPage = read(GUIDE_PAGE, 'The /guide page moved?')
    const rawMd = read(GUIDE_MD, 'The repo-root bind mount from scripts/in-deps.sh is missing.')

    for (const href of [
      'https://areseducation.org',
      'https://areseducation.org/donate.html',
      'https://www.seavuria.org',
      'https://www.seavuria.org/donate',
    ]) {
      expect(rawPage, `/guide is missing ${href}`).toContain(href)
      expect(rawMd, `USER_GUIDE.md is missing ${href}`).toContain(href)
    }
  })

  // CLAUDE.md: three user types, and the word for a fourth never reaches a reader. The chips are
  // the guide's newest place to name a role, so their component is checked with the two guides.
  it('never uses the word "Editor" in either guide or the role labels', () => {
    const chips = read(join(APP_DIR, 'src', 'components', 'Guide', 'RoleChips.tsx'), 'moved?')
    for (const [name, text] of [
      ['USER_GUIDE.md', read(GUIDE_MD, 'USER_GUIDE.md missing')],
      ['/guide', read(GUIDE_PAGE, 'The /guide page moved?')],
      ['RoleChips.tsx', chips],
    ] as const) {
      expect(text.match(/\bEditors?\b/g), `${name} names a fourth account type`).toBeNull()
    }
  })

  for (const retired of RETIRED) {
    it(`no longer says "${retired}" anywhere`, () => {
      expect(md, `USER_GUIDE.md still says "${retired}"`).not.toContain(retired)
      expect(page, `/guide still says "${retired}"`).not.toContain(retired)
    })
  }
})

describe('docs/OPS.md Part 1 keeps the technician steps the Guide points to', () => {
  const ops = flatten(
    opsPart1(read(OPS_MD, 'The docs/OPS.md bind mount from scripts/in-deps.sh is missing.')),
  )

  it('reads Part 1 of docs/OPS.md', () => {
    expect(ops).toContain('For the school technician')
  })

  for (const { what, claim } of OPS_CLAIMS) {
    it(`states: ${what}`, () => {
      expect(ops, `docs/OPS.md Part 1 is missing: "${claim}"`).toContain(flatten(claim))
    })
  }
})

it('gives the ARES email address with each contact instruction and makes it clickable in the Guide', () => {
  const address = 'MarkK@AresEducation.org'
  const rawPage = read(GUIDE_PAGE, 'The /guide page moved?')
  for (const source of [
    rawPage,
    read(GUIDE_MD, 'USER_GUIDE.md missing'),
    opsPart1(read(OPS_MD, 'docs/OPS.md missing')),
  ]) {
    const contact = /\b(?:contact|call|ask|tell) ARES\b/gi
    const prose = flatten(source)
    const directions = [...prose.matchAll(contact)]
    expect(directions.length).toBeGreaterThan(0)
    for (const match of directions) {
      expect(prose.slice(match.index + match[0].length)).toMatch(/^ at MarkK@AresEducation\.org\b/)
    }
  }
  const addresses = [...rawPage.matchAll(/<a href="mailto:([^"]+)">\s*([^<\s]+)\s*<\/a>/g)]
  expect(addresses.length).toBeGreaterThanOrEqual(2)
  for (const [, href, label] of addresses) expect([href, label]).toEqual([address, address])
})
