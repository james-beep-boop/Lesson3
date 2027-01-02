# Changelog

Concise record of delivered product changes, newest first. Detailed implementation history through
2026-07-28 is preserved in
[`docs/archive/BUILD-HISTORY-2026-06-TO-07.md`](archive/BUILD-HISTORY-2026-06-TO-07.md).

- Current state and next work: [`docs/NEXT-SESSION.md`](NEXT-SESSION.md)
- Decisions and reasoning: [`docs/DECISIONS.md`](DECISIONS.md)
- Architecture and domain rules: [`SPEC.md`](../SPEC.md)

## Unreleased

Newer unreleased entries are the files in [`docs/changes/`](changes/README.md), one per change.
They move here under the version heading at release (`docs/RELEASING.md`).

## v1.37 (2027-01-02)

- **Going back after an update works at schools with many attached files.** Docker 24.0.2 can drop the last part of a command's output and still report success, so the copy kept for going back could be cut short without anyone noticing. Going back then failed. The copy no longer goes through that output. The updater checks that it holds the whole database and every file before anything changes, and going back refuses a copy that is not complete. Backups now wait until everything is read, and check the whole database dump. Servers with v1.33 to v1.36 need the technician's USB stick for their next update, because the updater already on a server makes the copy. The USB script now runs the new version's own updater (#1488).
- **Backup or update first?** The Guide, the technician guide and the USB update script now say: a brand-new school updates first and then sets up backups. A school where teachers have work makes a USB backup before every update (#1487).

## v1.36 (2027-01-02)

- New step-by-step Guide page, **Update Content Manager**, for Site administrators on servers that can be updated from a browser. It shows how to update from a phone or a USB stick, and how to go back.
- The menu shows how many of your own notes for later are waiting, beside **Discuss**, and a box above the notes asks you to review them. Notes stay private until you post them (#1477).
- A discussion posted from a Classroom Navigator note keeps the slide the note was written for, such as "Written for slide 8", unless the teacher removes it. The form also asks the teacher to say more before posting (#1478).
- Refuse lesson plan uploads and restores when another plan or a different kind of document already uses one of their document IDs.
- Uploads now keep version numbers in Recently deleted available for restore. If the next version number changes after review, check the files again before importing.
- The USB update script for technicians now ends with the command that turns on Lockdown, `sudo ares-school-setup lockdown`. The plain command skips Lockdown once a technician has answered n to it (#1481).

## v1.35 (2027-01-02)

- **Technicians can update a school server from a USB stick with one command.** The new
  `tech-deploy-update.sh` finds the release on the stick, copies it to the server, and runs the
  installed updater. After a power cut, the server can finish the update without the stick.
- **Fixed: "Set up backups" and "Move old backups aside" stopped on school servers.** The backup service
  could not move the backup that an update had made, because of the way systemd gave it the folder for old
  backups. The page then wrongly said that the backups "use other recovery keys". Installing this version
  repairs the service. A setup that stopped half-way carries on with the same backup password.
- **Fixed: after an update from a file (the update page or a USB stick), the school's backups could fail.**
  The updater could leave `compose.yaml` readable by root only. Installing this version, or running
  `tech-deploy-update.sh` once, repairs a server where that happened.
- After a power cut, an unfinished update waits until Docker has started. Before, carrying on too early
  could make the server go back to the previous version.
- When backup setup stops, the page now also says to ask the technician if it stops again.
- The Guide and manual say to press **Keep** when Chrome says that a file downloaded from the school server is insecure.
- Put the Backups buttons together, add Cancel to setup, keep dates in status sentences and give a newly started school server two hours before warning about old backups.

## v1.34 (2027-01-01)

- Choose and restore backups from the school's connected USB drive on a replacement server before setting up backups, and fix an intermittent restore check that could reject known migrations.
- After a restore, backup setup can reuse the school’s earlier USB recovery key or move its old backups into a dated folder before making new ones.
- After an update changes how files are made, the server prepares all Official presentations in the background and resumes after a restart, even if no one signs in.
- Fixed the updater stopping with "HOME: unbound variable" when a service starts it with no user, and the USB backup saying it did not finish when Ubuntu would not power off the drive with nobody signed in at the server; the OPS.md Polkit rule now allows that power-off too.
- **Guide** in the top menu is now a dropdown menu, on every page. **Overview** opens the Guide, and Site administrators also get **Technician guide**. Both open in a new tab, so your work stays open. **Take the guided tour again** is now in this menu, not beside the Guide's title, and plays the tour on the page you are on. The lesson plan and presentation editors and the other admin pages do not offer the tour.
- New step-by-step Guide page, **Edit a lesson plan**, with a picture for every step. It is in the **Guide** menu for everyone, linked from **Adapt a lesson**, and also in `USER_GUIDE.md`. The Guide section "Teach a lesson" is now called **Open and download teaching materials**; old links to it still work.
- New step-by-step Guide page, **Edit a presentation**, with a picture for every step. It is in the **Guide** menu for everyone, linked from **Adapt a lesson → Edit a presentation**, and also in `USER_GUIDE.md`. A Guide picture that is not committed now fails the test that takes it.
- The unit tests now fail when a step-by-step Guide picture, or any picture `USER_GUIDE.md` links to, is not a PNG with a real size (above zero pixels wide and high, and under 100 KB). A missing picture is left to the browser check, which makes it.
- Add the Discuss with colleagues step-by-step Guide page, with forum-off steps hidden when Discussions are switched off.
- **Fixed a Usage report test that failed on every pull request from 1 January 2027.** People signed in by other tests were counted in the year the test uses; the test now sets them aside while it runs. No change to the app.
- Add people accepts CSV and Excel workbooks with or without a heading row, as well as tab-separated lists and CSV files saved by Excel on Windows.
- Guide: four more step-by-step pages with pictures. **Add teachers** (Site administrators) explains the three ways a teacher gets a first password (a sign-in code on a printed sheet with a QR code, a password you type, or creating their own account for you to approve) and when to use which. **Manage colleagues** covers editing access, handing over administration, password resets and changing access. **Manage lessons and the school server** covers uploads, making a version Official, Recently deleted, backups and Discussions. **Classroom Navigator** appears only where it is switched on. (#1459, #1460, #1461)
- The Guide, manual and technician guide match the app again. **Add teachers** says you can add teachers from a CSV or Excel file, with a new picture. The steps for uploading, listing saved versions, checking backups and switching Discussions follow the current screens. Update screens say "this phone or computer" instead of "this phone", so the words are also right on a laptop. The list of PDFs in *Insert link* is titled "PDFs on the school server" instead of "PDFs on the Rock".
- **Security and system updates.** rclone 1.76.1 in the off-site backup store (many security fixes), a newer build of the same PostgreSQL 16.16 image (Alpine 3.25, OpenSSL 3.5.10), and newer code-checking tools that clear the `minimatch` and `semver` alerts. Nothing is meant to look or work differently. Updating restarts the database.
- **Security update for `ws` (8.23.1 to 8.23.4).** Fixes two ways a bad WebSocket message could make the server run out of memory or stop (GHSA-rx28-c24h-x234, GHSA-w7p6-25gg-jppr). Payload and the test tools pull it in; nothing else changes.
- Technician guide: an Online school can also keep a backup copy at Kenya Lessons, and a backup setup message matches the screen.

## v1.33 (2026-12-30)

- **Presentations can be made on processors without AVX.** The slide builder measures text with HarfBuzz as WebAssembly (`harfbuzzjs` 0.10.3) in place of `@napi-rs/canvas`, which stopped with "Illegal instruction" on the school servers' Celeron N5105, so no presentation could be made there. Every presentation is the same file as before, byte for byte, so nothing already prepared is made again (Mark's builder `bac9344d6`, coordination #297).

## v1.32 (2026-12-30)

- The new ARES Education logo (coloured ARES letters over EDUCATION, without the map) on the shared sign-in page and on every presentation slide, with the SeaVuria logo smaller beside it. Presentations come from Mark's builder at `59c66f87` and are made again (deck render revision 23).

## v1.31 (2026-12-29)

- School setup now goes on after a restart or power cut that comes just after you choose the teaching materials. You no longer have to send the ZIP from the phone or computer again.
- Sort subject-grade assignment rows numerically in the appointment demotion integration test, avoiding ID-width-dependent failures.
- Check the school's backup key against its saved fingerprint and let an interrupted move finish even after a new backup runs.
- The presentation editor shows the slides' minute total and won't save minutes that the server would refuse.
- Compare shows only the changed parts of a slide.
- Small fixes: setup summary, feature wording, tab titles, Most edited wording, sign-in label, version history in more menus.
- Group items that can't be restored at the bottom of Recently deleted, and let Site administrators search and delete replaced lesson plans and presentations together.
- Fixed the end-to-end test that counts the presentation menu's groups: the Compare group (#1314) makes five, not four.

## v1.30 (2026-12-29)

- Serve cached presentation PDF ZIPs after checking access and reading only the fields needed to identify the file.
- The list of versions behind a Most edited row opens faster and shows 50 versions a page, and the Most edited CSV file is quicker to make for a school with many lesson plans.
- School setup reuses the checked copy of a ZIP sent from a phone or computer when it installs teaching materials.
- The coder's quick check runs the unit tests in the same layout as agentd's check, so a unit test that reads a repo file outside `app/` that the mount list does not have fails there too; unit specs read such files through one shared helper (`app/tests/helpers/repoRoot.ts`).
- Prepare files after an import much faster. The background job runner now starts the next waiting job as soon as a slot is free, instead of waiting for the next 3-second tick (#1367).
- Classroom Navigator can send the exact presentation and lesson plan versions from its cached catalogue so delayed notes use the slide layout the teacher saw.
- School setup checks only presentations teachers can open, keeps progress visible during the final check, and clears missing-material warnings once the files are ready.
- Docs: wrote down the agentd database URL form, that a busy Spark's local test timeouts are not failures, that PDFs are never byte-reproducible, that the Classroom Navigator link and checkbox are broken on purpose for now, and David's 2026-12-28 rules for what agentd may approve and merge by itself (PR 1377).
- Status tables on Manage → Backups and Installation status no longer split words such as "Succeeded" and "Classroom" at medium widths: their cells wrap at spaces (`overflow-wrap: break-word`) instead of breaking anywhere.
- **Setting up backups in the browser no longer looks like a fault (#1382).** Right after setup, the server still restarts the program while the page already asks for the recovery sheet. The page keeps trying, and **Recent backup jobs** no longer shows "A backup job is already running" for that step. A backup request that the server answers with "already running" is no longer listed as a failed job on the server. Real failures still are.
- **The presentation quick preview no longer prints a picture's description under it (#1383).** The real slide uses that text only as the picture's alt text, so the preview now does the same. Long descriptions no longer run off the bottom of the preview, and slides keep their normal size.
- **Move old backups aside safely after a restore from another server (#1384, #1390).** A USB move is tied to the mounted volume UUID as well as the refused folder and installation, so another rotating drive cannot inherit its confirmation. Before moving, the server checks the age armor and encrypted key header, and refuses a truncated replacement key.
- **A power cut right after a prepared file is finished no longer loses that file (#1388).** Content Manager now also saves the folder after naming each prepared file, so the name survives a power cut. Before, the file was made again the next time someone opened it.
- Rename the password reset action and order its QR code, reset code and link instructions.
- Added regression coverage for the four long illustration descriptions: each stays available as picture alt text and is not printed as a slide caption.
- Manage’s status-table browser check now attaches 1100px before-and-after screenshots and checks whole-word wrapping at the required viewport widths.
- Backup setup waits for teaching materials installs and ARES uploads to finish so the restart does not interrupt them (#1397).
- Removed ARES's two sample PDFs (Compact Teacher Guide and Student Summary Table, November pilot) from `vendor/ares-curriculum/`. They were only a layout model and nothing used them.
- Made Back buttons follow the menu-page rule, adding them to Setup and the Most edited versions list.
- Fix an end-to-end test of backup setup that broke on main after #1397: the wrong-password message is now also listed under Recent backup jobs, so the test looks only at the status line (PR 1406).
- Move old backups aside now accepts the password-locked recovery key created during school backup setup.

## v1.29.1 (2026-12-28)

- **A power cut while files are prepared no longer leaves empty files that are served as ready (#1380).** Content Manager now saves each prepared file to disk before naming it, and treats an empty prepared file as missing, so the next opening makes it again. This also repairs servers that already have empty files.

## v1.29 (2026-12-28)

- Show the age and last disconnected attempt for each Classroom Navigator backup copy separately.
- School setup checks which lesson plans and presentations were prepared ahead and tells you how many items will take longer to open the first time.
- **The editor's preview and the download pick the same picture for a slide (#1358).** A picture with a lesson key but no lesson number is no longer shown in the editor, as it was never used in a download. In both, the newest picture for a slide is the one used, even if its file is missing.
- Record an upload's uploader only when that upload creates a plan or moves its Official version.
- Content Manager now notices when its newest copy of Classroom Navigator's backup is damaged, and makes it again. Each copy has a small `.sha256` file beside it for this check. If a new copy cannot be made, the old one is kept and **Manage → Backups** shows the problem (#1360).
- **Backup setup in the browser shows the recovery sheet again (#1369).** Setup finished, but the page stopped before the recovery sheet and Recent backup jobs said "No result recorded", because Content Manager restarted before it had saved the result. It now saves the result first.
- **A new administrator sees the welcome window first, then the tour (#1370).** The tour used to cover the window with the setup steps, so it had to be skipped to reach **Go to Manage**.

## v1.28 (2026-12-27)

- Each backup to the server disk or USB drive now also takes an encrypted copy of Classroom Navigator's newest backup, so one drive and one password cover both apps; **Manage → Backups** shows when it was last copied. It is never sent to an online store.
- Keep Notes for later in school backups and leave them out of new Kenya Lessons off-site copies to protect learners' names.
- During a school's first import of teaching materials (and any large upload), the administrator who started it can sign in again and close the welcome window at once: the import no longer holds that person's account until it ends. Who uploaded each lesson plan is now recorded right after the import is saved, instead of inside it.
- Site Administrators can follow teaching materials import and file preparation at the top of Manage after leaving school setup.
- The coder's quick check (`.agentd/coder-check.sh`) now runs the unit tests against the same repo files agentd's check mounts, so a unit test that reads an unmounted file fails there too, with a line saying to add a `:ro` mount in `scripts/in-deps.sh`.

## v1.27 (2026-12-27)

- The Classroom Navigator list no longer uses a lot of memory, so many calls at once cannot stop the app. Content Manager reads the presentations a few at a time, works the list out once for everyone who asks together, and keeps it until something in it changes. The setup and update check reads presentations a few at a time too.
- Site administrators can mark a lesson plan or presentation version as approved by the curation committee for Classroom Navigator.
- Browser backups, "Start fresh" backups and browser updates now start on a new school server that had no user number 1001: the school services installer makes the system user `lesson3-app` with that number when none exists.
- The setup page now shows how many teaching materials are done and the percentage (for example "13 of 844 lesson plans and presentations done (1%).") in place of the time left, which could be far too long at the start.
- **Set up this school** says when the email address has no ending (such as `name@school`) and shows the reason for any other refused detail, instead of only "Could not set up the school".

## v1.26 (2026-12-27)

- Presentations: you can now compare two versions of a presentation, slide by slide, as you can for lesson plans. Removed words are red on the left and added words are green on the right. Choose **Compare** in the lesson's **Presentation** menu, or **Compare to Official** in the presentation editor. Only the words on the slides and the teacher notes are compared, not pictures.
- The Boresha Learning icon, a blue B wearing a green graduation cap, is at the left of the header on every page. The browser tab icon does not change (#1305).
- Every presentation now offers its teacher notes under **Teacher aids**, also for lessons without handouts. The Classroom Manager API reports `hasAids: true` for them, with a working download.
- New schools keep up to 8 GB of prepared files in the temporary document storage (`ARTIFACT_CACHE_MAX_BYTES` now defaults to 8589934592 bytes, was 512 MB), so a full grade stays ready and teachers do not wait at the first download. A `.env` that already has the old value keeps it until changed.
- The Lesson Sequence prints every "Related topic" note Mark's does, and the Compact Teacher Guide and Student Summary Table use Mark's final wording (Mark's test of v1.23a, points 1 and 2).
- School servers retry failed starts after a power cut, including on Ubuntu 24.04's Docker Compose.
- School setup can start an interrupted import again, or skip it, after a power cut. An import that was already saved finishes preparing its files, and files left by an unfinished one are removed. Other background work that a power cut stopped is run again or marked as failed.
- The database no longer compiles queries before running them (`jit=off` for Postgres in `docker-compose.yml` and the release bundle), which makes a full-grade import about three times faster on a school server (Mark's image test: 7 minutes instead of about an hour). Postgres restarts once on the next update to take the setting.

## v1.24 (2026-12-26)

- Lesson plans: **Save as new version** now opens the same small box as for presentations. It says which parts you changed, such as **Lesson 3 · Explain Phase**, and can take an optional reason. Discussions: **Most edited** has a new **Lesson plans** list below the slides, with one row for each lesson phase or other part that teachers changed. The CSV file for Site Administrators has these rows too, with a new **part** column. Versions saved earlier are counted, without a reason.

## v1.23a (2026-12-26)

- **Presentation menu (#1255).** People who can edit now see **Edit presentation** as a blue button at the top of the menu.
- **My favourites** now lists starred presentations alongside lesson plans. Choose a
  presentation to open its lesson with the Presentation menu open. (#1256)
- The lesson plan and presentation editors now share a shorter bar. Open More for Discard changes or Help. In a lesson plan, open Preview for Quick preview or Formatted PDF, and find Insert link at the end of the Lessons row. You can also star the plan version beside its title.
- The presentation editor uses the whole page: a list of slide thumbnails, one big slide, and three tabs (Teacher notes, Words on the slide, Details) side by side. On a small laptop the slide and its first notes are visible together. Items of a list share one heading, a check's notes are headed by their own names, and a table is edited as a table. What each person can change is the same as before. (#1258)
- In the presentation editor, the _Quick preview_ and the small pictures in the slide list now look more like the real slide: phase names and colours, numbered dots, tables, coloured boxes, the STOP band with options A to D, the dark title slide and the slide's own pictures. A diagram shows as a box labelled "Diagram". _Show real slide_ is still the exact one.
- A large import's progress counts only the files being imported, so it ends at the Import button's number. The upload and import reports say how many ID files were checked against their presentations, instead of listing them as skipped, and name skipped layout files and extra copies of shared pictures instead of "other files". (#1264)
- The site keeps answering while presentations are prepared after a large upload. Each PowerPoint file is now made in a process of its own, at most two at a time, instead of inside the web server. The files themselves do not change. (#1265)
- agentd can now run the failing browser (Playwright) tests between coder rounds: the config starts the app itself, with agentd's database, when there is no `.env`, and the plain `playwright test` command works without `NODE_OPTIONS`. CI and `npm run test:e2e` are unchanged.
- agentd's own check no longer stops on five integration tests that need the PDF converter or a TCP database address. They are skipped only in agentd's sandbox and still run in CI (issues 1268-1272).
- Presentation files from ARES may now say that the title slide has no picture, where a slide's task is printed, and a block's column vectors. Lesson3 stores these, keeps them when a teacher saves, and lets nobody change them. Such a presentation can't be downloaded until the new slide builder arrives; the build says that it needs a newer version.
- Start the app for agentd's between-round Vitest HTTP runs.
- Keep the deck builder’s temporary test files out of the dependency directory so the tests run with read-only dependencies.
- Content Manager builds presentations with picture-free title slides, materials lines, or column vectors. It also uses ARES’s finished drawings and prints “Student number” on handouts.
- The Word and PDF files of a lesson plan now match ARES's finished design. Short table rows stay on one page, the student Final Explanation asks for a “Student number”, a phase without a match says “No video” or “No reading”, and a link that is close but not exact says “Related topic”. Powers and indices print as raised and lowered characters. The new credits are at the foot of every page, and on presentations and teacher aids.
- ARES handouts can include drawings in sections, tables and cards. Presentations show the credits on the title and last shown slides, and lesson plans display barred digits correctly in Word, PDF and on screen.
- Show the same save confirmation in both editors, match tab titles to page headings, wrap long editor headings, match the presentation version picker to the app’s dropdowns, and use the same presentation name in both Manage lists. Full dates and times in the forum and Messages now say Kenya time.
- Presentation editor: minutes must be whole numbers of 0 or more, on the server too. The quick preview stays while the real slide is built, and *Open the real slide* takes the place of *Show real slide*. Details, the draft comparison and the builder's notes use plain names instead of stored codes. The check topic and a table's unused text box no longer show where they do nothing, and a slide with a timer says that ARES fixes the timer. The Guide, the manual and Help say the same about answer notes, summary answers and minutes.
- Discussions: Content Manager can now receive notes for later from Classroom Navigator. A note sent while presenting goes into that teacher's own private **Notes for later** list, with its lesson, version and slide. Classroom Navigator does not have the button yet.
- Presentations: **Save as new version** now opens a small box that says which slides you changed and can take an optional reason. **More → Version history** on a presentation shows each version's reason. Discussions: the new **Most edited** tab shows which slides teachers change most and why, for everyone, with a CSV file for Site Administrators. It stays when Discussions are switched off: **Discuss** in the menu then opens it. Versions saved earlier are counted too, without a reason.
- Discussions: a note for later from Classroom Navigator is refused with `version_gone` when an Official version of its lesson plan was deleted for good and the note may be about it. A version that is in Recently deleted keeps its number, so a new version in that round does not take it.
- Download all presentations as PDF now prepares and sends the ZIP in one request, avoiding a second lookup of the same presentations.
- Presentations use the agreed ARES link form (`http://ares.local/go/?k=...`), as Mark's final build does.
- Guide, manual and tour: they now match the app. Lesson plans need a computer to edit, and presentations can be edited on a phone too. The Guide and the manual say how to change your display name, where to find presentations if you can edit the plan, and that notes for later are off while Discussions are off. While Discussions are off, the Guide shows one line in place of the forum tasks, and the tour says that **Discuss** shows what teachers change most.
- Tests: the Most edited database tests no longer fail on a busy machine while cleaning up (#1311).
- Gave the Roles & Access browser tests their own Chemistry subject so they can run after the saved versions tests without a duplicate subject error.

## v1.23 (2026-12-25)

- PowerPoint files, their PDFs, teacher notes and handouts now carry their permanent document IDs, written by Mark's updated builders. An upload that gives IDs to only some of a presentation's documents is refused, and the message names the missing ones. So is one with document IDs whose handouts name a different lesson from its presentation or lesson plan. A presentation already stored with incomplete IDs still downloads, without document IDs in its files. Files of presentations without document IDs do not change. Every cached presentation file and teacher aids ZIP is built again once.
- The app is now called **Content Manager** (it was Maandalio), and Mark's classroom app is called **Classroom Navigator** (it was Classroom Manager). Together they are **Boresha Learning**. Every screen, email, download name, technician message and manual uses the new names. Emails come from "Boresha Learning" unless `EMAIL_FROM_NAME` says otherwise; on an existing server, change that line in `.env` by hand. We now suggest `/srv/content-manager` as the folder for a new installation; existing installations stay where they are.
- Upload ARES files, Set up this school and the server folder import now read the permanent ARES ID inside Quick Checks, answer keys and materials files. A file with an ID goes to its lesson whatever its name is, and needs no quiz list. A changed file replaces the older copy, which moves to Recently deleted. This includes older ARES copies without an ID, but never a file a person added under another name. A file whose ID details are wrong or clash with another document shows Check this, and the other files still go in. Set up this school lists the older copies that will move before you choose Use these. An older copy can't be uploaded or restored once a newer one with an ID is here. When a document lost its lesson, Reattach in Manage now moves its Word and PDF copies together, and not to a lesson that already has another ARES document of that kind. Files without IDs are still matched by name, and the report says how many were.
- Sign in to Boresha Learning and choose Classroom Navigator or Content Manager with one button press.
- Buttons, text fields and dropdowns now look the same across the App, Manage and the account menu. Every text field and dropdown has the same text size, border and height, and is taller on a phone, so it is easier to tap. Save and Cancel in the account menu look like the other buttons, and the Delete button for documents not linked to a lesson is red. (#1225)
- Saving a lesson with a blank phase keeps that phase's row open even when a slow page update arrives a few seconds later; the row stays open until you click, tap or type.
- Saving opens the row for a missing phase and puts the cursor on the phase list. You can save again as soon as you choose a phase.
- Removed 'all presentations as PowerPoint'. Download presentations one at a time as PowerPoint, or all together as PDF.
- A link to a slide in a forum post or message now opens that slide.
- Forum posts show their subject, grade and lesson the same way everywhere.
- You can now fix your own forum post within 15 minutes, or withdraw it.
- Clearer guides and wording: technician guide, people status, usage, spelling and labels.
- Keep the password-reset rate-limit test within one counting window so it consistently checks the blocked response and retry header.
- Every page now has the shared Boresha Learning look: a blue-to-teal header with a green line, navy page titles with a gold line, and the school name in teal. The sign-in pages show the ARES Education and SeaVuria logos, and the Content Manager button is green beside the blue Classroom Navigator button. (#1244)
- Integration tests (`test:int`) can run in an agentd coder sandbox: `vitest.setup.ts` uses agentd's private Postgres (`AGENTD_DATABASE_URL`) when it is set, instead of the localhost test database. (#1251)
- agentd's check (`scripts/agentd-check.sh`) also runs the integration tests when agentd gives the repo a Postgres database (`coder_postgres`); without one it runs the same three checks as before. (#1261)
- Saving a lesson with a blank phase opens the row and keeps the phase list in focus if the form replaces it during the update.

## v1.22 (2026-12-23)

- Use one subject and grade table across teaching and access screens, with a read-only phone view and simpler editing in Manage → Subjects and grades.
- Show Manage → Roles & Access as a subject and grade table: each box names the administrator and how many people can edit, and choosing one opens a panel to change both; on a phone it is read-only.
- Manage is grouped under five headings: People, Lesson Materials, School, Reports and Server. When someone is waiting for approval, "Waiting for you" is open at the top with a count. Old bookmarks still work. On a phone, each person's access and Clean up documents are read-only and say to use a computer.
- **Recently deleted is a table.** In Manage, deleted lesson plans, presentations and other documents each have their own table. Tick the items you want and choose **Restore selected**, or choose **Restore everything**. If an item cannot be restored, the reason is shown under its title, and the other items are still restored. Replaced plans and presentations uses the same table.
- Delete a plan and Delete a presentation (all versions) now fold their strands like the Lessons page, and the selection bar names what is selected, with Clear and a red Delete selected button.
- Reorganized school settings into a plain form with one Save changes button, and moved the Classroom Manager school key into its own bordered box below it.
- Installation status and Backups are now a status table (Item and Status, with each explanation folded under "More"), problems are listed first, and each backup line names its kind: daily, weekly, monthly or pre-update.
- Deployment docs brought up to date: RELEASING.md describes publishing from GitHub's New release page and says the versions.json step needs the Kenya Lessons setup first; ROCK5B-SETUP.md describes the public test site (tunnel, trusted proxy, first administrator); the README lists the OpenSSH client and the real update sources.
- Let deploy.sh run the pre-update backup for disk-only backup setups.
- Updated the vendored ARES figure builder to fit periodic tables at smaller sizes, wrap colour keys, and repair 16 figure faults.
- Accept ARES lesson plans at schema 1.3.0 and carry their document IDs through saved versions and ARES JSON exports.
- Word and PDF files of a lesson plan carry their permanent ARES document IDs, hidden in the file's properties. Lesson plans, presentations and teacher aids show Mark's new shorter credits, with the draft notice ("DRAFT for teacher review: not for distribution") until he switches the credits file to final. The licence named is now CC BY-NC-SA 4.0.
- The installer, updater (including offline updates) and go-back check at the start that the server's Docker Compose reads `--no-env-resolution`, and refuse an older one before changing anything. Maandalio needs Ubuntu 24.04 or later with Docker Compose 2.24 or newer.
- Fix the flaky Manage test "a Site Administrator’s closed panels fill when each is opened": the Delete panel helper now waits for its strands to load before opening them, and a test delays the rows to pin the race.
- Teacher sign-in sheet: a "Download as CSV" button beside "Print sign-in sheet" saves the codes as a spreadsheet file (Name, Email, Code). The shared CSV cell helper moved to `app/src/lib/csvCell.ts` and also quotes text that starts with a tab or carriage return.
- Lesson plan upload refuses a 1.3.0 file that gives one permanent document ID to two documents, or to a document and the unit or a lesson. The error names both places, as the lesson ID check already does.
- Uploading a lesson plan that is already here, now as a 1.3.0 file with the same content, adds its document IDs to the saved version instead of making a new version or being refused. Its Word and PDF files are prepared again so they carry the IDs. A file whose document IDs differ from the saved ones is refused.
- Saving a user now demotes another Subject Administrator only when that save makes someone a Subject Administrator. Before, a name change or password change to one of two administrators could quietly turn the other into a Teacher with editing access.
- Roles & Access no longer offers a teacher who has not finished their first sign-in for editing access or administration. Before, the panel offered them and the server refused the choice afterwards.
- The server now refuses a request larger than 4 MB, with "Request body too large", when it saves unsaved work or uses one of Payload's own addresses (such as posting in the forum). Before, a very large request could use up the server's memory. File uploads keep their own limits.
- A subject and grade can no longer be deleted while Recently deleted can still restore its lesson plans, presentations or documents. Manage says how many items there are and the last day they can be restored. Before, deleting it meant those items could never be restored.
- Making a Teacher with editing access a Subject Administrator is now one request. Before, Manage first removed their editing access, so a lost connection or refused change could leave them with no access in that subject and grade.
- The restore stack test no longer fails about 1 run in 64 when the school key it checks starts with `-`. Node had read such a key as an option; the test now puts `--` before the arguments it passes to Node.
- Discussions: a post about a lesson plan or presentation can name the lesson or slide and carry up to three tags, and the new **Most discussed** tab shows which lesson plans, lessons, presentations and slides teachers discuss most. Every composer now says not to write students' names or ID numbers.
- Discussions: Site administrators can mark a discussion **Handled** or open again. **Most discussed** now counts open discussions unless you choose **Handled** or **All**, and Site administrators can download the whole list as a CSV file.
- Discussions: **Note for later** lets any teacher keep a quick private note about a lesson, or about a slide in the presentation editor. The notes wait at the top of **Discuss**, where **Post to forum** turns one into a discussion with its lesson or slide, tags and text filled in. Only the person who wrote a note can see it, and notes are never counted.
- When a browser (e2e) test fails in CI, the run now keeps Playwright's failure details, including the page snapshot, as a workflow artifact named `test-results-e2e-<shard>` (for example `test-results-e2e-1-of-2`), so agentd can show the coder the page at the failure. Green runs upload nothing.
- Presentation and teacher aids files may now carry permanent document IDs for the presentation, teacher notes, reference figures and each handout. Lesson3 stores them as system-only fields, keeps them when a teacher saves, and refuses an ID that another document already has. A deleted item can't be restored if another document has taken one of its IDs. Uploading an unchanged presentation again with IDs adds them to the saved version. The reference figures PDF carries its ID.
- A re-upload of a saved presentation whose handouts have the same content may now list them in another order and still add their document IDs. Each handout keeps the ID it already has, and an ID that belongs to a different handout is still refused.
- Discussions: during a school holiday, **Most discussed** under **This term** counts the posts written in the holiday too, and its line above the list says so (the CSV file uses the same period).
- Discussions: the Discuss pages are quieter. The list has no boxes, and each row shows who started the discussion, what it is about, its tags, the number of replies and the date of the latest activity. A discussion has a smaller title, and what a post is about is in a frame under its text, with **Open lesson plan** or **Open presentation** and **Compare changes**. For Site administrators, Pin, Mark as handled, Delete thread and Redact are now in a **More** menu at the top, and Redact for a reply is in a **⋯** menu beside that reply's name.

## v1.21 (2026-12-22)

- Manage now has Clean up documents, where administrators can reattach files, review possible duplicates, and find and delete stored documents.
- One sign-in with ARES Classroom Manager: a "Go to Classroom Manager" tick on the sign-in page and button in the account menu, a "who is this?" check for Classroom Manager, and a Manage tab no longer signs a teacher out of Classroom Manager at its old deadline, while Log Out always signs out.
- ARES Classroom Manager can read the staff list when a Site administrator is signed in, and can still show a person's name on lesson certifications and tests after their account is deleted.
- Classroom Manager can list and download Official lesson plans, presentations and teacher aids, and see whether the Official version matches the latest ARES release uploaded at the school.
- Classroom Manager can see the PowerPoint slide and PDF page for each part of a check for understanding once the Official presentation is ready.
- Manage now looks like the rest of the site, with the same top bar, headings, buttons and open/close boxes as the lesson page. Its address is now /manage, and old links still work.
- Text sizes, corners and colours are now the same on every page. Green means Official, done or saved; amber means a warning or not saved yet; red is only for deleting and errors.
- The lesson plan and presentation editors now match the rest of Maandalio, with aligned sections, smaller gaps and shared button styles. Lesson titles use the same format as on the lesson page.
- After an update, presentations are prepared again in the background, so downloads are quick.
- The editor now warns when a draft can't keep a change.
- Small fixes: page names in browser tabs, clearer version details, favorites update during a search, links in messages work like links in discussions.
- Show a delayed status while the lesson or presentation editor is opening or checking for a draft.
- Browser tabs name their page: Compare shows "Compare: <lesson name>", a discussion shows its title (unless the viewer cannot read it), Create an account shows its own name, and the New discussion, Upload, Set up this school and Update pages show their own names.

## v1.20 (2026-12-21)

- The Usage report loads lesson details faster for Subject Administrators by reading only the details it needs from current Official plans.
- Download all presentations saves the ZIP through the browser’s download manager and adds to Usage only when the server finishes streaming it.
- Usage opens on Week, shows unique users as soon as their activity is counted, and explains which lesson files were downloaded or emailed and which lessons were expanded on the page.
- Sign-in returns you to Manage, subject administrators see one welcome checklist, discussion labels update as you use them, ARES update notices appear on the Official version, app dates use Kenya time, and the Guide explains who can edit.
- Uploads and school setup confirm when materials are installed, even if older files could not be moved to Recently deleted.
- Share one same-origin request check across backup, update and copied-school recovery endpoints.
- Start fresh on a copied school now requires the ARES school code from the technician's records and pauses for 15 minutes after five wrong codes.

## v1.17 to v1.21 (2026-12-05 to 2026-12-22)

These entries were not sorted by release at the time.

- Usage counts a set of presentations only when it has fully downloaded.

- **Consistent page headings (#1115).** Page headings share the same blue line and spacing on computers and phones. The Guide’s **Take the Guided Tour Again** button sits beside **Back**.

- **Guided tour, Guide and manuals: Classroom Manager.** While **Classroom Manager is installed on this server** is on, the tour has a step that draws the open account menu with the blue **Go to Classroom Manager** button. The Guide and `USER_GUIDE.md` say Classroom Manager has no sign-in of its own, explain the school key (**Connect to Maandalio**, **Revoke key**, check after a restore), and add connecting it after **Set up this school**, as does the Technician guide. On the Guide, the **Who can do what** boxes now line up three across like the task boxes above them. Their labels are bars across each box with centred text: the three account labels are filled blue, and Editing access stays outlined. The small labels beside each task use the same colours. The Teacher text now reads "Find, read, download and print every Official lesson plan, and discuss them with colleagues" and "With editing access, you can edit lesson plans and presentations for the subjects you teach."

- **A teacher's own notes in ARES Classroom Manager (#1093).** Classroom Manager can show a teacher's own speaker notes, from their favorite version of a presentation, beside the Official presentation, and say when the notes were written for an older version. Only a Teacher with editing access has notes of their own, and nobody gets another teacher's notes. Contract: `docs/CLASSROOM-MANAGER-API.md` section 6.

- **Downloads work in Safari again (#1109).** Download all presentations, the stored documents in the More and Share menus, and Clean up documents save the real file instead of `download.json`, and show a message if a download fails. A finished Download all presentations is counted in Usage.

- **School key for ARES Classroom Manager (#1090).** Classroom Manager can connect to Maandalio with one school key, so it can read the staff list when nobody is signed in. The key works only on the school server itself, on a port of its own (`13001`) that the school network cannot reach. A Site administrator can see when the key was made and revoke it in **Manage → System → Features**. A revoked key stays revoked after a backup is restored.

- **Recently deleted.** In Manage, type part of a title to find an item to restore. The count shows how many items match. Clear the search to see all deleted items.

- **Presentation downloads.** If a presentation fails its checks, the download message tells you who to contact. When you download all presentations, the message names the lesson that failed. You can download the others one at a time.

- **One sign-in for Maandalio and ARES Classroom Manager (#1088).** A new setting, **Classroom Manager is installed on this server** (Manage → System → Features), is on for new and existing servers. While it is on, the sign-in page has a **Go to Classroom Manager after signing in** tick box, and the account menu has a blue **Go to Classroom Manager** button. Both open Classroom Manager at `/cbe/` on the same address the teacher used, without Maandalio's port, so the sign-in is shared; the button opens it in a new tab. A first sign-in still shows **What do you teach?** first. The browser remembers the tick, and `/login?then=classroom` ticks it. Someone still on a sign-in sheet code, or who must choose a password, chooses their password first. No other return address is ever followed. Classroom Manager's server can ask **who is this?** at `GET /api/v1/classroom/me` and gets the person's permanent ID, name, email, whether they are a Site administrator, and when the sign-in ends, or `401 {"error":"not_signed_in"}`. Payload's own refresh and sign-out keep working for it with only the cookie, also on a server with `SERVER_URL` set. An open Manage tab no longer signs a teacher out at its old deadline when Classroom Manager has renewed the sign-in. Contract: `docs/CLASSROOM-MANAGER-API.md` section 4.

- **Checks started together no longer race on the dependency image (#1071).** The rebuild of the `lesson3-deps` image and the first fill of its `node_modules` volume now run under one lock. Two checks started together, such as `npm run test:unit` and the dependency audit, build the image once, and the second one waits and reuses it. A lock left by a killed run is ignored after 15 minutes.

- **Lesson Plans page fixes (#1069).** Each plan's presentation count now uses the same rule as the lesson page and the ZIP download, so an older presentation whose lesson is not in the Official version is no longer counted. A link that repeats `q`, `subject`, `grade`, `view` or `token` no longer shows the error page: the Lessons page uses the first value, and the reset-password and verify-email pages ask for the link from the email. The unused Draft badge is gone.

- **Security updates (#1073).** Payload 3.97.0 and nodemailer 10.6.8, which fix published security problems. The typing-speed patch for the version edit page is updated for the new Payload. Nothing is meant to look or work differently.

- **Size limits for sign-in and reset-link requests (#1067).** The server stops reading as soon as a request crosses its limit, even when the request gives a smaller size or gives no size.

- **Lessons search also finds lesson titles (#1058).** Search on the Lessons page now also matches the titles of each plan's lessons, so "enzyme" lists Chemicals of Life. The plan shows as a normal result. The page reads no extra data for this: the lesson titles were already loaded.

- **"Discard draft and edit original" discards the draft or says why not (#1056).** In the editor's draft dialog, the discard now uses the draft's own token. If the discard is refused or fails, the dialog stays open and says "Your draft could not be discarded. Try again, or discard it in Manage under Your drafts." It also shows the draft as it is now, so a draft changed in another tab can be read again before the next try. Before, the dialog closed and opened the original while the draft stayed in Manage → Your drafts.

- **Updates no longer fill the document store with unusable copies (#1054).** When an update changes how documents are made, the app empties the old prepared documents when it starts, then prepares each Official lesson plan's page, Word file and PDF again in the background, starting from the first plan. Presentations are made again when first downloaded. Uploaded supporting files are kept. If emptying fails, the app logs a warning, still starts and tries again at the next start.

- **Make Official and Save as new version never delete a version (#1052).** Make Official now asks only "Make this the Official version?" and keeps the version it replaces; Cancel does nothing. Save as new version no longer offers to delete the version you edited. To remove a version, use its **Delete** button or Manage; deleted versions still go to Recently deleted. The server refuses the old delete options (`deletePrevious` on make-official, `deleteSource` on save-as-new) with an error instead of deleting.

- **Presentation favorites (#1048).** Star a presentation version to find its PowerPoint and PDF on the lesson page. If you can edit the presentation, your favorite stays on the version you chose and a notice appears when a newer Official version is available. If you cannot edit it, your favorite follows the Official version.

- **Faster "Delete individual versions" (#1046).** Opening Manage → Lesson plans or Presentations → **Delete individual versions** asks the database for just the columns the list shows, instead of reading every version's whole content. The same versions are listed, with the same labels and Delete buttons.

- **Lessons search keeps up with typing (#1021).** The Lessons search box responds sooner while you type, and the page reads less data to show the same document links.

- **Faster Usage report (#1020).** The Usage report and its CSV ask the database to add up the weekly counts, instead of reading every count row and adding them up on the server. The numbers, table and charts are unchanged.

- **Faster saves of plans with presentations (#1016).** Saving a lesson plan version asks the database in one step which presentations have teacher aids in any version, instead of reading the aids of every version. The save warnings are unchanged.

- **Edited presentations download again.** On a saved presentation version, **Download PowerPoint**, **Download PDF** and **Teacher aids (.zip)** now fetch the file the same way the lesson page does, and say **Preparing…** while they work. Before, Safari on a site with `SERVER_URL` set (strict sign-in checks) saved a small `download.json` saying "Sign in to download presentations." instead of the file.

- **Editor links in one place (#1019).** Every link that opens a version in the editor, including Combine and the presentation switch, is now built by one helper, and some unused code on the lesson page and in the catalogue is gone. Nothing looks or works differently.

- **One password prompt for Manage → System saves (#1017).** Features and Term dates share one password prompt, one save request and one set of failure messages. Term dates now says what Features says when a save is refused for too many tries, when someone saved first, when the server fails and when the connection drops, and its reload button reads "Reload settings".

- **Lesson page reads together (#1015).** Opening a lesson plan reads the chosen version once instead of up to three times, and makes its other independent reads at the same time instead of one after another. Nothing looks or works differently.

- **Lighter version reads (#963).** Word and PDF downloads, their progress checks, emailing a document, saving unsaved edits, the lesson page's version list and opening a presentation from a link now read only the version details they need instead of the whole lesson plan. Nothing looks or works differently.

- **One client for backup requests (#1018).** The backup setup, Backups and Off-site backup screens send their requests and read the server's answers through one shared client. What each screen shows is unchanged.

- **Faster typing in the editor (#964).** Each key no longer makes the editor re-read the whole plan to update the jump bar (Top · 1 2 3 …) or, while combining versions, to find where each choice belongs. What you see is unchanged.

- **Faster Manage (#958).** Manage opens without reading the long lists in closed boxes. **Delete individual versions**, **Documents without a lesson**, **Replaced plans and presentations** and the **Delete a plan / presentation** lists load when you first open them, and a Roles & Access group builds its menus when opened. What each box shows is unchanged.

- **Lighter status checks (#960).** The Update page checks the server every 20 seconds while nothing runs and every 1.6 seconds while a job runs, and the Backups and Off-site backup panels share one check of recent jobs, which stops when neither is open.

- **Add people with passwords (#1014).** Site administrators can add teachers with an initial password, ask them to choose their own at first sign-in, and print a sheet for those who still need codes.

- **Sign in with your code (#982).** A new teacher signs in on the normal sign-in page with their email and the code from the sign-in sheet as the password, then chooses their own password. The sheet and its QR code point to the sign-in page. **First time? Use your code** still works.

- **Access waits for first sign-in (#981).** A person who has not signed in yet shows a notice in **Manage → Users → People** with **New sign-in code**, not switched-off access menus. Access appears after they sign in.

- **Upload steps (#983).** The upload form shows **Upload → Review → Import** at the top, says nothing is added until **Import**, warns that large uploads take time, and always shows something moving: the upload percentage for folders and loose files, and the import's progress right under the **Import** button.

- **Subjects and grades (#980).** Grades 10, 11 and 12 always show, so a new subject has its boxes at once. The **New subject name** form is at the top, rows say **Save name**, and deleting a subject with grades ticked says which boxes to untick.

- **School address for teachers (#979).** Sign-in sheets and reset links show a saved school address (set at setup, changed in **Manage → System → Features**), the sheet has a QR code, and its steps say "school Wi-Fi". Adds one column (migration).

- **Choose the installation folder (#978).** `/srv/maandalio` is the suggested folder for new installations. The installer refuses common web folders, including shortcuts into those folders, as well as temporary folders and the top of a home folder. Technicians can set up the school services, browser backups, the backup timer and browser updates with `sudo scripts/school/install-services.sh`. The updater refreshes services installed by that command. The existing Rock installation can stay in `/srv/lesson3`.

- **Faster Recently deleted (#959).** Manage reads only the details it needs for the items you can restore.

- **ARES upload cleanup (#954).** Upload and school setup share their file-reading checks. Large counts in upload reports now use commas.

- **ARES uploads (#953).** Retired the old lesson plan and presentation upload routes. Administrators upload through **Manage → Upload ARES files**.

- **Upload cleanup (#952).** Removed unused upload code. Administrators still use **Manage → Upload ARES files**.

- **Faster ARES upload review (#951).** Choices respond faster in large reports, and uploads spend less time matching presentations to lesson plans.

- **Faster ARES uploads (#950).** Uploads use saved file fingerprints to compare pictures and documents and reuse the list of Official lesson plans while checking each ZIP.

- **Faster Manage and school setup (#949).** The update check reads only the dates and links it needs. School setup skips the date check while materials are being imported or prepared.

- **Page timing tools (#948).** For testers: one command times every main page for each user type on big-school test data, counts each page's database queries (`QUERY_COUNT=1`, off by default) and measures typing in the heaviest text boxes. Nothing is meant to look or work differently.

- **Big-school test data (#947).** For technicians and developers: one script fills a new, empty, throwaway database with three grades of lesson plans and presentations, two years of saved versions, usage counts and forum posts, and 154 people, so slow pages can be found before teachers do. Nothing in the app changes.

- **Dead-code check (#946).** CI now runs knip and fails on unused files, exports and packages. Two forms nothing opened any more are removed. Nothing is meant to look or work differently.

- **Access on each person’s row (#942).** In Manage → Users, open People to give or remove editing and administrator access by subject and grade, or change who can manage the whole site. Pending approvals is now Waiting for you.

- **Add people (#941).** Type names and emails or choose a CSV file in Manage or school setup, then print the sign-in sheet so each person can choose their own password.

- **Faster Manage page (#938).** Manage skips loading Official versions of lesson plans and presentations when preparing the lists of versions administrators can delete.

- **Manage setup buttons (#937).** Site administrators can open unfinished school setup or bring back the Getting started panel with outlined buttons beside the Manage heading.

- **Guided Tour (#935).** The first step previews the later steps so teachers know what the tour covers.

- **Lesson Plans (#933).** Teachers whose subjects have no plans open on All subjects, with a link from the empty My subjects message.

- **Security updates (#931).** Next.js 16.5.2 and nodemailer 10.6.7, the December security releases. Nothing is meant to look or work differently.

- **Guide and guided tours (#925).** Teachers without editing access see three Guide tasks. The teacher tour shows the simpler screens, and the editing tour explains saved versions, private drafts, and what teachers download.

- **Lesson Plans (#924).** My subjects shows the subjects and grades you teach. The browser remembers which tab you chose. Open a lesson plan to find its supporting documents when you don't have editing access.

- **Simpler lesson pages (#922).** For subjects and grades you cannot edit, open a lesson to download its presentation, use More for other documents, and ask for editing access at the foot of the page.

- **What I teach (#923).** Save the subjects and grades you teach, then choose separately whether to ask for editing access. Reopen What I teach from the account menu to change your choices.

- **Official lesson plans and presentations (#921).** Teachers can open only the Official versions for subjects and grades they cannot edit. Shared links to a saved working copy open the current version with a note.

- **Off-site backups for Online schools (#899).** A Site Administrator can use a one-time code from
  ARES to send encrypted copies to Kenya Lessons. Backups shows the first upload's size and
  progress, the last good copy, and whether the store could be reached. The school can check or
  restore an off-site copy using its recovery password. Switching to Offline pauses off-site
  copies and keeps the ones already sent.

- **Usage downloads (#917).** Save the counts and unused lessons for the period you chose. If your sign-in has ended, Usage asks you to sign in again.

- **Upload renumbered sub-strands (#910).** When ARES moves a sub-strand to a new number, you can
  upload it with a new sub-strand that uses its old number. An older plan still waiting for its
  ARES ID can be matched by name. It keeps its saved versions and presentations.

- **Upload review groups problems by type (#908).** The review of an upload now has one **Decide before importing** box under "Found N files", holding every question, then the password box and **Import** and **Cancel**; nothing below it asks for a decision, and the **Replace all N listed** / **Approve all N listed** tick box is gone. Changed lesson plans and presentations get one question ("369 presentations have changed") with three answers and nothing picked at first: **Replace (start again at 1.0.0)**, **Add as a new version**, and new **Don't update these**, which keeps the ones already on the site and imports none of their pictures and handouts; Import stays blocked until one is chosen, and the server refuses an import without an answer. A ticked lesson plan or presentation that takes over an Official (a lesson retirement, for example) gets its own Replace or Add question, and the server refuses to pick one for it. Changed pictures and handouts on their own are offered **Update them** instead. Presentations whose lesson plan isn't on the site are one group by sub-strand ("upload the lesson plans for these sub-strands, then upload this ZIP again"), and presentations that couldn't be read are one group ("ask Mark for corrected files"); a picture or handout that only follows a presentation is counted with it, not listed on its own. `L<n>.buildlog.json` files are skipped quietly on one line under **Everything else** with unused ID files. The import report uses the same groups, one line each with Show details; updated pictures and handouts and older releases have their own lines. The background check's "… N of M files" now counts the same files as "Found N files" (no folders or Mac files).
- **Check for newer versions from this phone (#900).** On an Offline school, the setup page and **Manage → System → Update** have a **Check for newer versions from this phone** button ("Uses about 5 KB of your phone's data."). Only when tapped, the technician's browser reads `https://kenyalessons.org/versions.json` over the phone's own data, with no cookies and nothing about the school (the page's security policy allows that one address and nothing else outside the server; a list over 8 KB is not read), and says in plain words whether newer teaching materials or a newer app version exist, with their date and size, or "This server is up to date." It never downloads the big files; if the phone can't reach the internet it says to try again another time. `scripts/publish-teaching-materials.sh` writes the file's teaching-materials part, and the release steps in `docs/RELEASING.md` add the app part. Online schools keep the server's own checks.
- **Offline or Online school (#897).** Set up this school now asks first, with two large buttons, whether the school is **Offline** (no internet, or only now and then) or **Online**; a Site administrator can change it in **Manage → System → Features**. An Offline school hides Check online (the setup page still links to Kenya Lessons for downloading the ZIP on a phone with mobile data), the internet update source, the Donate buttons and the Technician guide's GitHub link, shows the ARES Education and Seavuria credits as plain text, and marks links to outside websites in lessons and discussions **needs internet** (Word and PDF files are unchanged). Existing servers with an account are set to Online by the migration, so nothing changes for them; a server with no account yet reads Offline until setup chooses. When the internet can't be reached, the setup page says "Last checked 3 days ago. Couldn't reach the internet today." and the Update page says "Couldn't reach the internet today." as a normal answer.
- **Off-site backup store (#898).** The Rock can hold encrypted Online school backups in separate, quota-limited folders. Operators can enrol, list and remove schools. The store accepts 90 MB rclone chunker pieces through the Cloudflare Tunnel.

- The sign-in page's lead line no longer says "and quizzes", because Maandalio does not offer quizzes yet: it now reads "Find, adapt, and download lesson plans and presentations for your classroom."

- The tab icon now shows M for Maandalio.

- **Help links (#885).** Backups, Update Maandalio, Usage, Term dates, Upload and Set up this school have a **Help** link to their Guide section, and the Guide's Manage sections have **Open in Manage**; the welcome now says "Welcome to Maandalio, <name>!", Subject-grade administrators' welcome adds Usage, and the Update page moved to `/update` (`/update-lesson3` redirects).

- **Upload password box (#888).** On a big upload, typing in **Enter your current password to replace files** is instant again: the box no longer redraws the whole report on each letter, and the report's lists are worked out once per check. The label now has a gap before its box on the upload page, in Manage and on Set up this school.

- **School guides (#868).** The Guide, User Guide and Technician guide explain school setup, browser updates and backups, and uploads from a phone or for a whole grade. The Technician guide fits phone screens, and the User Guide links to the offline manual.

- **Technician guide (#867).** Site Administrators can read `docs/OPS.md` Part 1 in the app as the **Technician guide** (`/guide/technician`), linked from the Guide, Manage → System, Backups, Update and Set up this school; after changing Part 1, run `npm run generate:technician-guide` in `app/`.

- **Usage charts (#880).** Under the usage tables, a **Charts** area shows, for a chosen subject and
  grade or the whole school: each week of this period against the one compared (lessons opened,
  downloads, unique users; weeks before counting began are left empty), the ten lessons most
  downloaded or emailed, and every lesson opened but never downloaded or emailed. Drawn with Chart.js `4.6.3` and react-chartjs-2 `6.0.0`, bundled with the
  app and loaded only when the Usage panel opens.

- **Usage in Manage (#879).** Site and Subject Administrators can compare activity across the school
  and by subject and grade, see which lessons went unused, and download the weekly counts as CSV.

- **Term dates (#878).** Maandalio now knows the Kenyan secondary-school terms for 2026 and 2027, from the Ministry of Education circulars, with no internet needed. Site Administrators can correct a term for their school in **Manage → System → Term dates** (for example an early closing): a term’s first day can change only before it starts, and an ended term’s dates are locked. Usage counts now also count different people per term. One migration (`20261215_014527_term_dates`).

- **Usage counts (#877).** Maandalio now counts, per week and with no names, how often each lesson plan, lesson and file is opened, downloaded or emailed (an email once it is sent), and how many different people were active, week by week (nightly job `usageCounts`). Nothing is shown yet. One migration (`20261214_234709_usage_counts`).

- Renamed the app to **Maandalio** across screens, emails, guides and technician messages (#875).

- **Search engines stay out by default (#873).** Every installation now asks search engines not to
  list the site: a `noindex, nofollow` header on every response, a robots meta tag on every page and
  a `/robots.txt` that disallows everything. A technician can allow listing later with
  `SEARCH_ENGINE_INDEXING=1` (see `docs/OPS.md` → "Search engines").

- **Mark's latest presentation builder (#870).** The two Specimen Collection lessons
  (3 × 40 minutes, 120 minutes in all) now build. An assessment lesson's presentation can keep its
  Summary Table slide hidden for the teacher's review after collection, and its teacher aids still
  print the right Reference Figures pages. Quiz links follow the new Biology and Physics unit
  numbers. Every cached presentation rebuilds once.

- After school setup, Getting started and the welcome show three remaining steps; Manage → System has the update row.

- **Product name in one place (#865).** The app's name now comes from one code constant (`app/src/lib/productName.ts`), so a future rename is a one-line code change; no wording changed.

- **Update ARES Lesson Plans from Manage (#849).** Site administrators on enabled school servers can update
  from a USB key, the server image, a phone or the internet. The page checks each update's ARES
  signature, shows progress through a restart and keeps the last ten results. Going back asks for
  the sign-in password and **GO BACK**, and explains which saved work will be lost.

- **Go back to the previous version (#848).** If a new version does not start, ARES Lesson Plans
  now goes back to the previous version by itself, with nothing lost, and says so: "Version X did
  not start, so ARES Lesson Plans went back to version Y. Nothing was lost." After an update that
  worked, a technician can go back on purpose until the next update with
  `go-back.sh --confirm GO-BACK`, without internet or the backup password. It first says when the
  update was made and that work saved since then will be lost. Just before each update the server
  keeps a private copy to go back to (`/var/lib/lesson3-update/go-back/`); it stays until a later
  update succeeds; only root can read it, so only an update run as root (`sudo`) keeps one, while its
  backup still runs as the school's backup login; the update, and a deliberate go-back, first check
  there is room to go back, attachments included. No restore of a backup can start while an update
  or a go-back that a power cut stopped is unfinished, and going back works on a server that has no
  administrator yet. A power cut during either is finished by running the same command again, and a
  school server does not reopen the program after a restart until it has been. A new version is
  opened to teachers only once it answers, so going back never removes work saved on it; an update
  or a go-back waits until an unfinished or running restore of a backup is finished, and no restore
  can start while one runs; a database update that hangs counts against the five minutes; and the backup page says
  plainly that going back cannot be undone. An update stopped by a power cut after its copy finishes
  from what it already saved, even with a full disk; the server's start waits for a running update;
  the room check counts attached files and disks the steps share; going back never waits for ever and
  says to call ARES (never to undo) if its check fails; and it still works when the new version changed
  how it records its files. A new version that answers but cannot be given its port (another program
  uses it) also goes back by itself; a stalled Docker command cannot keep the update from going back;
  a power cut just as going back finished no longer makes the same command try the update again; and
  a restore stopped by a power cut no longer leaves a copy of the database in the temporary folder.
- **Simpler lesson menus (#854).** Share and Presentation group actions under Download, Email and
  Discuss. Choose a format beside each file or group of files. Phones show Word under Email and
  PPTX under both Download and Email. The Share menu no longer offers JSON.
- **A tidier account menu (#857).** The menu no longer repeats "Editing access" under your type,
  since What I teach already says it; "Administrator" still shows for a subject-grade administrator.
  "Change display name" and "Log Out" line up with Messages and What I teach. The footer reads
  "Version 1.18" (or "Build …") without the product name. The Manage page's access lines are
  unchanged.
- **What do you teach? is clearer (#856).** The buttons now read **Send editing requests (N)** and
  **Skip for now**. **Message the Site Administrator** sends a short note to every Site
  Administrator about a subject or grade that isn't listed; the usual daily message limit applies.
  A teacher who can already edit every open grade sees **Continue** instead of the request
  buttons. Site Administrators no longer see **What I teach** in the account menu. Subjects with no
  Grade 10–12 subject-grade are no longer listed, in this grid or the review grid in Manage.
- **Clearer lesson update notice (#852).** When an upload updates the Official lesson plan, the
  lesson page shows who uploaded it when known and the day it changed. The notice lasts 30 days
  and points to the earlier version if it is still in Versions & details. Release labels appear
  when ARES supplied a date.
- **More room around buttons on phones (#851).** Page headings leave space before the content
  below. Stacked buttons in lesson and presentation menus, the Guide, and Manage are easier to tap
  separately.

- **Updates are signed by ARES (#847).** Every release file a server can update from now has a
  signature. The server checks it with the key it already trusts before it opens the update. A
  damaged file, or one not made by ARES, is refused with "This update is damaged or not from ARES.
  Nothing was changed." Technicians now run the installed updater: `update.sh --bundle` for an
  internet download, `update.sh --from` for an update file. The release refuses to publish
  unsigned files. Servers need the OpenSSH client (`ssh-keygen`); the installer checks it.

- **Update a school server without internet (#846).** Releases include an update file for AMD64 and
  ARM64. A technician can update an existing school server from a USB key or a file using the
  tools already installed. The update takes a local backup and keeps the previous release
  available for recovery until the next successful update.

- **Essential and Core Maths diagrams in black and white (#844).** Diagrams in Essential
  Mathematics and Core Mathematics presentations now print in black and white, as Mathematics
  already did. Cached presentations rebuild once.

- **Sign-in page wording and links (#842).** The sign-in page reads "Great lessons. Ready to teach." and
  its lead line mentions presentations and quizzes. "ARES Education" and "Seavuria" in the top bar link
  to their sites. The footer line "By ARES Education and Seavuria" is gone; the app version stays.

- **Only staff logins count as signed in (#834).** A login from any account type other than staff
  (a future student login) is treated as signed out everywhere: pages, access rules, every
  endpoint and Payload's saved admin preferences. Staff see no change. A test fails the day a
  second login type is added, so its access has to be granted on purpose.

- **Restore from the browser (#830).** A Site Administrator can restore a listed backup from
  Manage → System → Backups using the backup password and date. The page follows the restart and
  reports the result. Undo is available for 30 days, and an interrupted restore can be finished.

- **Set up backups from the browser (#829).** A Site Administrator can choose the USB drive, write
  down the suggested backup password, type it back, and get a printable recovery sheet, from
  Manage → System → Backups or the Backups step of Set up this school. A stopped setup carries on
  with the same password. School first start prepares the disk folder and the ARES key. A page
  closed while setup finished can still show the recovery sheet with the paper password.

- **Backups from Manage (#828).** Site Administrators can make and safely remove a USB copy,
  choose a backup, and check that it restores when the technician enables browser jobs. The
  school timer makes backups when they are due, even when the server is off at night.

- **Web upload limits follow-up (#819).** A large ZIP is refused before any part is sent when the
  server can't hold what it expands to: the browser reads the expanded size from the ZIP, and
  without it the server assumes the most the ZIP could expand to. A ZIP that expands past 8 GB is
  refused at once, on Upload ARES files and in Set up this school. Word and PDF documents stay in
  the ZIP until they are written, so a unit with many large documents fits in memory. The rest of
  a unit may hold at most 256 MB, counting parsed JSON at the memory it takes. JSON files are
  counted by content, not only by the `.json` name.

- **Updated credits in lesson plans and presentations (#821).** The credits recognise Kenyan teachers,
  link to SeaVuria and ARES Education, and use the words “with AI assistance”.

- **Full-grade benchmark follow-up (#794).** The web upload benchmark approves the subject and
  grade a fresh database needs before it checks and imports the grade, so it records a run. The
  full-grade test checks the process's resident memory (RSS) against 1 GB, not only V8 heap and
  buffers. The Rock run is still to be recorded in OPS, under _Benchmarks on the Rock_.

- **Check online during school setup (#800).** Site administrators can see the latest Kenya
  Lessons ZIP, its date and size, then download up to 4 GB as a teaching materials source.
  The server keeps downloading if the phone screen closes. Interrupted downloads can resume.
  When the school server is offline, technicians can use their phone's mobile data and choose
  the saved ZIP. USB-stick sources are deferred until the backup-screens helper can list them.

- **Upload a whole grade in the browser (#794).** Upload ARES files takes one ZIP up to 4 GB
  (8 GB unpacked). After the ZIP is sent, the server checks and imports it in the background,
  one unit at a time, and shows how far it has got. You can close the page and come back to the
  progress or the receipt. One large upload runs at a time. The upload stops early if the server
  is short of free space. The server folder import is now the fallback.

- **Set up this school (#799).** Site administrators can combine teaching materials already
  in Lesson3, server ZIPs and a ZIP from their phone or computer. The review chooses the newest
  copy of each item. Setup also adds teachers from CSV, prints their sign-in sheet and shows
  backup status while the server prepares lesson plans and presentations.

- **Resume large ZIP uploads (#793).** The upload tries again when the connection drops. If it
  pauses, choose **Resume** to send the remaining parts. After reopening the page, choose the same
  ZIP to resume within an hour.

- **Upload ARES files once per review (#792).** Import uses the files the server already checked,
  including large ZIPs. A review expires after an hour without activity. You can review the same
  files again without picking them again.

- **Changed presentations in an upload no longer delete anyone's work (#772).** The upload's one
  choice now covers presentations too. **Replace** keeps the presentation and starts it again at
  Official 1.0.0; the old imported versions go out of sight for a year, and people's versions and
  drafts stay, marked _Based on an older presentation_. **Add as a new version** makes it the next
  whole version. When a teacher's version is Official, the new one waits for the subject-grade
  administrator. Uploading a replaced presentation again is refused with the date it was replaced,
  by every upload route and also for presentations imported before release fingerprints. While a
  new presentation waits, a changed picture it brings is held so the teacher's Official keeps
  showing the picture it had.

- **Decide which school a copied server belongs to (#798).** A Site Administrator can sign in and
  keep the school. A technician can type the old school's code to back it up and start fresh with
  the ARES teaching materials and a new Installation ID.

- **Choose how changed lesson plans are imported (#771).** Site administrators can start again at
  Official 1.0.0 or add the next whole version. Replace starts at 1.0.0 and keeps teachers' saved
  versions marked _Based on an older plan_. The check report gives the replacement date if you
  try to upload an archived plan. When a teacher's version is Official, the new release waits for
  the subject-grade administrator.

- **Groundwork for replacing a lesson plan or presentation (#770).** A new upload can now replace
  a plan or presentation and start again at 1.0.0 (the upload screens follow in #771 and #772).
  The old ARES versions are hidden from everyone except Site administrators and deleted after a
  year. Teachers' own versions are kept. Where their numbers appear they read _Based on an older
  plan_ or _Based on an older presentation_, and they still save, combine and open as drafts. Site
  administrators get **Manage → Replaced plans and presentations**, which lists the hidden versions
  with **Open** (read-only, with downloads), **Delete now** and **Empty**. Both deletes ask for your password and keep a copy
  in Recently deleted. These are the only ways to remove a hidden version: the ordinary Delete
  refuses it, even for Site administrators. `REPLACED_ITEMS_RETENTION_DAYS` (default 365) sets the
  year.

- **Upload from a phone (#791).** _Upload lesson plans, presentations and documents_ now works at
  every width, so a technician can set up a school from a phone. Phones choose files with **Files**;
  the Folder picker and the drop box show on wider screens only. While files are sent, checked or
  imported, the page asks you to keep it open with the screen on, and keeps the screen awake where
  the browser allows (asking again if you switch away and come back).

- **First start from the ARES school image (#797).** A fresh server uses pre-loaded images and
  creates its own secrets and database. A copy of an unused server keeps the previous database
  aside and starts empty. A copy of a set-up server keeps its records and flags the hardware change.

- **Set up a new school in the browser (#796).** On a phone or computer, enter the school name,
  ARES school code and first Site Administrator's details together. Setup signs the administrator
  in and opens Manage. Site Administrators can check and correct the school code under System.

- **Room for longer presentation unit maps (#783).** Units with many lessons can use three or
  four columns. Presentations can also show a short red caption below the lesson goals. Teachers
  with editing access can change it under _About this lesson_ in the _Goals_ section.

- **The Presentation and Share menus open with a heading and grouped items (#780).** The heading
  gives the lesson plan's sub-strand name in bold, then _Lesson 3_ (or _Lesson plan_) and the version
  (_v1.0.0_). The footer _Everything here acts on…_ is gone, because messages and the forum do not act
  on the file. The Presentation menu groups its items under small labels: Edit presentation alone,
  **DOWNLOAD** (_PDF_, _PowerPoint_, _Teacher aids (.zip)_) and **SHARE** (_Email PDF…_, _Email
  PowerPoint…_, _Message a colleague_, _Start a forum discussion…_). The menu's width is unchanged.

- **Presentation downloads show their progress (#777).** PDF, PowerPoint and teacher aids show
  _Preparing…_ until the file is ready. If a download fails, the menu says why. Presentation
  emails attach files under 10 MB and send sign-in links for larger files, including files of 10 MB.

- **Upload ARES files speaks plainly (#775).** Each row now says what the file is in bold, with its
  short file name in grey (the full path is in the tooltip), and statuses read _New_, _Added_,
  _Updates the current copy_, _Already here (no change)_, _Needs your decision_ and so on. Rows that
  need something from you come first and stay open. The rest fold into one line per kind, such as
  "Presentations: 25 new", with **Show details**. The ID files become one line: "35 ID files were
  used to match the presentations to their lesson plans. The ID files are not kept." A lesson plan
  names its format only when it is older. A presentation placed by its lesson ID no longer warns
  about its folder name. Technical details (IDs, versions) sit behind **Show details**. On the
  receipt, a file that was not saved says _Not added_ and which choice or file kept it out.

- **Upload one copy of a shared presentation picture (#774).** When several folders contain the
  same picture, the upload uses it for every presentation that names it and counts it once. If
  pictures share a name but differ, the report asks you to keep one and upload again.

- **The Guide's last section is _How teachers and administrators work together_ (#767).** It was
  called Role notes. Its task card reads _Working together_. Administrators see _Manage_ as the first
  card, and every reader's cards close with _Working together_. Old `?at=role-notes` links still open it.

- **Save a draft as a new version from the bar (#760).** Lesson plans and presentations now show
  _Save as new version_ beside _Continue editing_ when you have a draft. The new version opens
  after saving, and the draft comes off _Your drafts_.

- **Lesson plan strands start closed (#759).** Each closed strand shows how many sub-strands it
  holds. This browser remembers the strands you leave open when you filter or come back later.

- **Faster first open for lesson plans (#757).** After a server update, the school’s Official lesson
  plans are prepared in the background. The same preparation runs after the first import or when a
  version becomes Official. Pages open faster and Word and PDF files are ready to download sooner.

- **Manage's personal lists, pinned (#756).** _Your saved versions_ and _Your drafts_ stay as they
  were: shown, even when empty, to everyone who can open Manage, and only people who can edit can
  open it. A new browser test checks that a Teacher without editing access, with or without a saved
  version left over, is sent from a link to those panels to Lessons. SPEC now states this rule.

- **After posting in the forum, Back to discussions instead of a reply box (#755).** A new topic or a
  reply now lands on your post with "Your post is up.", a **Back to discussions** button and an
  **Add a reply** button that opens the reply box. Opening a thread any other way, or reloading it,
  shows the reply box as before.

- **Byte check for Mark's pilot presentations (#750).** The new developer command
  `app/scripts/byte-check-decks.ts` rebuilds the decks from the unpacked package and matching lesson
  data. It reports whether each PowerPoint file matches byte for byte and lists the changed parts
  when the contents differ. Presentation builds now keep JPEG pictures as JPEGs, including supplied
  micrographs, and use the `.jpg` media extension Mark's builder uses. The deck render version is 9.

- **Presentations use Mark's newest deck builder (#749).** Lesson3's copy of the builder is now
  `p2/grade10-run` @ `e97ea246`, the one Mark's Grade 10 decks and the re-issued pilot package were
  built with: Venn and tree figures, graph histograms, faint grid lines, labels kept clear of lines,
  new text block layouts, and 16-lesson unit maps that fit above the footer. Lesson3 no longer fakes
  Mark's ID ledger; it sets the builder's own `ARES_ID_LEDGER=none`, which still checks the form of
  the plan's IDs and that a presentation was made for its lesson. The deck render version is 8, so
  saved presentation files are rebuilt with the new figures. Two faults in the new figure code are
  refused until Mark fixes them: a Venn diagram value moved into the wrong set, and a histogram's
  frequency polygon drawn outside its axes.

- **The Guide is arranged by task (#742).** `/guide` and `USER_GUIDE.md` now share seven sections in
  one order: Who can do what (open on arrival), Find and read, Teach a lesson, Adapt a lesson, Talk to
  colleagues, Manage, Role notes. Grey task cards under the intro open a section in place, and every
  task shows who can do it with one of four labels (Everyone, Editing access, Subject-grade admin,
  Site admin). New content: the files that come with a lesson, how to download and present a
  presentation (with a drawing of the Presentation menu and presenting tips), editing a presentation
  with a table of who may change what, and how presentation versions become Official, with the
  testing-period warning that a new ARES upload deletes saved versions and drafts of a changed
  presentation. A section with nothing the reader can do is hidden. Old guide links
  (`?at=editing.writing`, `?open=site-admins&at=site-admins.backups`, …) still land on the right panel.
  No app behaviour change.

- **Backup steps for the technician are in the Operations manual (#741).** The Backups section of
  the Guide (in the browser and in `USER_GUIDE.md`) no longer lists server commands. It says that
  setting up backups, making a backup by hand and recovering data need a login to the server, and
  points to Part 1 of `docs/OPS.md`. Everything a Site Administrator does in the browser stays in the
  Guide. Part 1 now also names the backup limit settings and the list command. No app behaviour change.

- **Make Official for presentation versions (#740).** A Subject-grade administrator of that subject
  and grade, or a Site administrator, viewing a saved presentation version that is not Official now
  sees **Make Official**, also in the edit mode Manage → Presentations opens it in (until there are
  unsaved changes). It asks the same question as for a lesson plan, including the offer to delete the
  previously-Official version, and the bar then reads Official. The lesson page's Make Official is
  unchanged; both now share one piece of code (`useMakeOfficial`). No server change.

- **Manage → System shows when email last failed (#737).** If the last email failed to send, the
  Email service row in Installation status needs attention and says when it failed, so a Site
  Administrator knows to approve new accounts in Users and give out reset links or codes. It goes
  back to Ready once an email is sent. It never shows an address or the error. (Adds the
  `email_outcome` table; migration `20261211_210000_email_outcome`.)

- **Email to a bad connection fails fast (#736).** Sending email now gives up after 15 seconds
  while connecting and waiting for the server's greeting, and after 15 seconds of silence mid-send,
  instead of nodemailer's 2 minutes to connect and 10 minutes of silence. A school's unreachable or
  half-dead mail server can no longer hold up the background jobs, so PDF and Word exports keep
  moving. Retry counts and which jobs send email are unchanged. No new settings.

- **The guided tour is remembered on your account (#730).** Once you finish or skip the tour (or
  the editing tour for a subject and grade), it no longer opens again when you sign in on another
  computer, phone or browser. Browsers that already remembered the tour save it to your account
  the next time you open a page. **Take the tour again** on the Guide still works.

- **Lesson page shows a request already sent (#729).** After a teacher asks for editing access
  (in **What I teach** or on a lesson page), lesson plans in that subject and grade show a greyed
  **Editing access requested** instead of the button. If the request is refused, the button comes
  back. The last step of the guided tour now points to **What I teach** in the account menu, and
  mentions the lesson page button as the other way to ask.

- **Administrators see waiting editing requests (#728).** The number by **Manage** and the banner
  on Manage now count editing requests as well as new accounts. A Site Administrator sees every
  waiting account and request; a subject-grade administrator sees the requests for their own
  subjects and grades. The banner names both, for example "1 new account and 3 editing requests
  are waiting for your approval".

- **Saved presentations show their slides (#721).** Open a saved version to browse the slides,
  read the slide text and speaker notes, and use Quick preview. When you save a new version,
  a message confirms its number.

- **Presentation PDFs follow the slideshow (#719).** The PDF leaves out the hidden teacher slides
  to match Mark's PDF. You can still find those slides in PowerPoint.

- **Slide thumbnails in the presentation editor (#720).** The slide list shows each slide’s
  title and phase colour, with a red STOP badge for checks for understanding. On narrow phones,
  the list hides thumbnails and wraps the titles so they fit without sideways scrolling.

- **Supporting documents leave out presentation pictures (#717).** On the home page, the count
  includes generated supporting documents and uploaded files such as worksheets and answer keys.
  The list appears only when there is a supporting document to download.

- **The presentation editor shows a check for understanding's question (#718).** On a
  check-for-understanding slide the editor lists the question, its options A–D and the correct
  letter as locked values, and the quick preview shows them. Nobody can change them. On part 1, the
  speaker-notes rows LOOK FOR and WHAT EACH WRONG ANSWER MEANS hold the answer key, so only
  administrators can change them; Teachers with editing access still edit the other notes. Drafts
  don't keep those two rows, like other answer keys. No database migration.

- **Lesson-plan Word files are the same bytes every time (#714).** The ARES generator is re-pinned to
  upstream `5a59f41`, and every lesson-plan Word file goes through upstream's own `normaliseOfficeZip`:
  hyperlink ids are `rIdH1`, `rIdH2`, … instead of random, and the file date is 2026-01-01 instead of
  the build time. Building the same version twice now gives the same file, as upstream's builders do.
  Renderer revision 13, so cached Word, PDF and preview files rebuild once. No database migration.

- **P2's pilot presentations (#712).** The presentation builder now comes from P2's pilot
  branch. Checks for understanding are drawn as two-part slides from ARES's question and four
  options. Every file has the same fixed date and the lesson's ARES IDs as its Keywords, so
  rebuilding gives the same file. Nobody can change a check for understanding's question or
  options, or the IDs, in the editor; its speaker notes stay editable. A lesson plan without
  ARES IDs says so in plain words instead of failing. New database migration.

- **Dependency branches run local checks (#708).** Coder setup installs changed package files with
  npm scripts disabled, then runs Lesson3's UI patch explicitly. Changes to `.npmrc` or `app/scripts/`
  still stop setup; unchanged branches keep the normal install.

- **Security and maintenance updates (#704).** Node 24.24.0 (security release: TLS, HTTP/2 and
  crypto fixes, OpenSSL 3.5.10), Payload 3.95.0 (a failed database commit now reports an error,
  scheduled-publish fixes), Gotenberg 9.13.0 (Go security fixes), nodemailer 10.6.5 (security),
  Next.js 16.5.1, and patch releases of sharp, DOMPurify, mammoth and js-yaml. No new
  database migration.

- **Ask for editing access by subject and grade (#699).** New teachers without editing access
  can tick what they teach after signing in. **What I teach** in the account menu opens the
  form again. In **Manage → Users → Pending approvals**, administrators can approve one
  teacher’s choices or approve several teachers together. Teachers receive a Message with
  the subjects and grades approved.

- **ARES presentations follow their lesson IDs (#702).** A presentation and its teacher aids can
  find the right lesson even after a title or number changes. The check names the destination and
  shows disagreements with the file or folder name. Older presentations and older plans can still
  match by title.

- **Add teachers from a file (#698).** Site administrators can add up to 500 teachers from a
  CSV and see which lines need fixing. Print the sign-in sheet for teachers to use over the
  ARES network. Each teacher uses their code once to choose a password. Accounts shows who has
  signed in and lets administrators issue a new code when needed.

- **New accounts wait for Site Administrator approval by default (#697).** This also applies
  to existing sites that already send email. To confirm new accounts by email, open
  **Manage → System → Features** and choose **Emailed link** when email is set up. Accounts
  are saved even if email delivery fails. **Manage → Users → Pending approvals** lets you
  approve selected accounts or everyone on the list in either mode. The Manage link shows
  how many accounts are waiting.

- **Recently deleted (#693).** Restore deleted lesson plans, presentations, saved versions and
  supporting files from Manage for 30 days. A restored version is Not Official. Whole lesson
  plans and presentations keep their Official version. Currently authorised users see only
  items they can restore. Backups include held items and their files.

- **A refused backup folder says which folder to change, and a failed pre-update backup stops a deploy
  clearly (#695).** When a backup folder belongs to another installation (for example after a database
  wipe), the message names the folder and the setting to change: `BACKUP_DISK_DIR` for the disk copy,
  `BACKUP_RCLONE_REMOTE` for USB or online. The folder is still never written to or pruned. If the
  pre-update backup fails, `deploy.sh` says it stopped before building or migrating and that the site
  still runs the previous version. See [a reused backup folder](OPS.md#backup-folder-another-installation).

- **Backups share supporting files at each backup place (#690).** New backups send only missing
  supporting files to an encrypted `files/` folder. Keep that folder with the backup when copying
  it to another drive. Restore checks all the files before preparing a database and still accepts
  older backups.

- **Backups use less disk space (#689).** By default, the server keeps one daily, weekly and monthly
  copy, one older monthly copy up to 183 days old, and the newest pre-update copy. USB and online
  stores keep seven daily, three weekly, three monthly and one older monthly copy, plus 90 days
  of pre-update copies. Disk backups and staging reserve at least 5 GiB by default.
  **Before updating**, set the keep settings in `.env` if you want to keep more. The first successful
  backup in each stream after updating prunes that stream to the new defaults. For example, the
  Rock's Google Drive goes from 12 monthly copies to 3 plus the older monthly copy on its next
  successful monthly backup. The settings are in [the operator guide](OPS.md#backups-encrypted-to-server-disk-and-usb-or-cloud).

- **Accept an ARES release that retires a lesson (#683).** The upload check names the lesson and
  says which files will be hidden. A Site administrator or the administrator of that subject and
  grade must tick the release. The old lesson ID stays reserved. When an Official version leaves
  out the retired lesson, its presentation and supporting files move to **Lesson removed** in Manage.

- **Quick Checks and Answer Keys follow their lesson (#684).** Include the Quick Check list from
  the same ARES release when uploading Word or PDF copies. The upload uses the lesson ID to find
  the lesson even if its number has changed.
- **Import a whole grade from a server folder (#676).** The existing `import-lessons.ts` command
  imports lesson plans, presentations, teacher aids, pictures and supporting documents one unit at a
  time. It reports refused units, asks before replacements, and queues preparation of new Official
  files. The operator guide includes the commands for the Rock and for a school USB stick.
- **Background file preparation leaves existing downloads in place (#677).** It skips lesson plans
  and presentations when temporary document storage has too little room. Teachers can still download
  files on demand. **Manage → System facts** shows when background preparation skipped files.
- **The welcome tour stays on screen until it is finished or skipped (#671).** A click or tap outside
  the tour no longer closes it, and its × is gone. **Skip tour** is now a plain button in the same
  style as **Back**. Escape still works like **Skip tour**. The tour counts as seen only when it is
  finished, skipped, left with Escape, or left by following a link inside it, so a reload part-way
  through brings it back from step 1. The administrator checklist still follows the tour once it closes.
- **Sign in and Create an account are two equal choices (#672).** The sign-in box opens with two
  tabs, **Sign in** and **Create an account**, in place of the small "Sign up" link. The email you
  typed stays when you switch tabs. A failed sign-in now says "We couldn't sign you in with that
  email and password. Check them and try again." and offers **Create an account**, with the same
  words whether or not the email has an account. `/signup` opens the **Create an account** tab.
- **Lesson-plan changes that affect presentations and supporting documents (#657).** An
  administrator sees which documents will change and why before saving a version. Presentations,
  their teacher aids and lesson files follow a moved lesson. If a lesson is removed, its documents
  are hidden. Open **Manage** and look for **Lesson removed** under **Presentations** or
  **Supporting documents** to reattach or delete them.
- **Presentation link check (review follow-up for #655).** Making a presentation version Official is
  now checked against the current Official alone, not against the version it was edited from or the
  ARES import. A text-only edit of an older version whose links match an import can no longer make
  those links Official over a changed live Official, and restoring an import's link over a changed
  Official is refused. A deck with no Official yet is allowed its first one. The slide-order check
  already refuses a swap of two identical-looking slides by their row ids; it is now pinned by a test.
- **See the real slide while editing a presentation, and save only text that fits.** Beside the
  slide editor's quick preview, _Show real slide_ sends the unsaved presentation to
  `POST /api/deck-versions/:id/real-slide?slide=<n>&planVersion=<id>`, which builds it with the real
  builder from the same inputs as a download (`readDeckBuildInputs`, now shared with
  `authorizeDeckRequest`; the stored pictures through `loadDeckArt`), converts it to PDF and returns
  the selected slide's page (the title slide for About this lesson) as a one-page PDF. In place of
  the quick preview, after "Building the real slide…", the editor lists the builder's errors and
  warnings for the whole presentation in plain words, naming the slide (`decks/buildMessages.ts`),
  for example "Slide 3 · Root hair cell: The title is too long for two lines.", and _Open the real
  slide_ opens the page in a new tab; _Back to quick preview_ returns, as does any change to the form's content (typing, Discard
  changes, Save as draft, a restored draft), which also drops a build still running. The page opens in a tab
  because the admin page's security policy (`object-src 'none'`) blocks a PDF inside it and the app
  has no PDF-to-image step. A message the table does not know is shown as the builder wrote it
  under "Other notes from the builder". The slide is named from the page the builder was drawing
  when it wrote the message (`buildDeckWithReport` now records it, through the vendored `render`
  it already wraps the way it wraps `artPath`), so two slides with the same title are told apart. It has the gate of editing that version
  (401, 404, 403), the export rate limit and a conversion slot, takes the save's body limit (413),
  and caches nothing. _Save as new version_ on a presentation now runs the same build (no PDF) and
  refuses the save with that list when it has a builder problem the version being edited does not
  already have on the same page (so a title or word edit on a slide that already overflowed is not
  refused); it builds with the lesson plan version the editor was opened with (`?planVersion=`,
  now sent with the save), else the Official one. Warnings do not block, problems the version
  already had (a picture missing from the server, even when its record survives, or a lesson
  length the builder cannot read) do not block, and Save as draft does not build. `buildDeckWithReport` returns the builder's report with the file; `buildDeck` still
  refuses a deck with errors, and a builder exception now reads "Lesson N deck failed to render:"
  like its errors. Lesson-plan editing is unchanged.

- **Email, message and discuss a presentation, like a lesson plan.** Each lesson's Presentation ▾
  menu adds, below the downloads: Email — PDF… and Email — PowerPoint… (when email is set up and
  Advanced tools is on, as for the Share menu's Email items), Message a colleague, and Start a forum
  discussion… (while the forum is on). The Share menu adds "Email all presentations — PDF (.zip)…" in
  its email group. Both use the lesson-plan email flow, its compose form, rate limits, recipient
  checks and job (`emailVersionArtifact`), through `POST /api/decks/:id/email` and
  `POST /api/lesson-plan-presentations/:planVersionId/email`, each with the same read rules as the
  matching download. A presentation file under 5 MB is attached; one of 5 MB or more is not: the
  email says it was too large and carries a sign-in link to each presentation version it was to
  hold (`EMAIL_ATTACHMENT_LIMIT_BYTES`). The link uses `ADMIN_URL`, or `SERVER_URL` when `ADMIN_URL`
  is unset or `localhost`; when neither is an address a recipient could open, nothing is sent to the
  recipient, the sender is emailed that it was not sent and why, and the job fails. A ZIP's
  presentations are rendered only until they reach that size, the ZIP is never cached by an email, and a presentation removed before sending is named as missing. Signing in now returns to
  the page a link was for: `/login?next=<path>` (this site's paths only), used by those email links
  and by the not-found page's Sign in button. Messages
  and discussion topics and replies can now reference a presentation version (`?deckVersion=` on
  `/messages` and `/discuss/new`) instead of a lesson version, never both. The server checks the
  reader may read it and writes its label, for example "Chemicals of Life · Lesson 1 presentation
  (1.0.2)"; the presentation version's author is invited to a discussion about it. Following a
  presentation reference opens the lesson plan page at that lesson with its Presentation menu open
  on that version, and stays open when the Welcome tour opens over it on a first sign-in. An
  emailed link also names the lesson plan version the file was made with (`&planVersion=`), and
  that menu's downloads use it; when that version is no longer available, the page says the
  downloads may differ from the file sent. One that
  cannot be followed is said on the page; one whose lesson the Official version no longer has links
  to the newest version that has it, and the page lands on that notice rather than on the lesson
  row the link names. When the lesson preview cannot be made, the fallback presentation list's rows
  carry the lesson anchors, so the link still lands on the open menu. Lesson-plan email, messages and
  discussions are unchanged. Migration `20261207_120000_presentation_references` adds the three
  nullable columns.

- **Presentations are edited slide by slide, and their structure is fixed.** _Edit presentation_ now
  opens a slide list on the left (first "About this lesson" for the title, one-liner, purpose, before class,
  goals, key words, safety, glance, summary and their notes, then "3 · Root hair cell" for each
  slide), the selected entry's fields in the middle, and a "Quick preview" of the slide beside them
  (above them on narrower screens; a sideways strip of slides at phone width). A slide's fields are
  grouped as "On the slide" and "Speaker notes"; text boxes grow with their text, a builder icon
  name in front of a line stays hidden and kept, and locked values show as plain text. The preview
  is a simplified HTML approximation that follows typing after a short pause. Every role may change
  the words; administrators may also change answer keys (for the Summary, its observe, learn and
  explain answers, which the builder puts in its notes) and `slides.minutes`, `unit_map_minutes`,
  `goals_minutes` and `safety.minutes`; nobody may change the rest of the structure or add, remove,
  duplicate or reorder anything. The server enforces this on every save (`deckFieldSplit`): a
  locked value that differs, or a changed list, is refused with a 403 that names the field.
  Before this, administrators could change everything, and a teacher's change to a locked value was
  silently dropped. A pure link check (`decks/linkCheck.ts`) then compares the new version with the
  one it was edited from and refuses the save if the slide count, order or phases, whether a slide
  is a check for understanding, a block's type, template, figure, picture or order, the cover
  picture, a slide's resources or quiz links, a resource's match setting (which decides whether
  it is a link on the teacher-only resources slide), or whether there is a Safety slide would
  change. Between saved versions, whose row ids differ, an unchanged slide found in another's place
  counts as a move. Making a presentation Official (or writing its Official pointer directly) runs
  the same check against the ARES import the version descends from and the current Official, and
  refuses only a version that differs from both (just the current Official when that chain is
  broken), so no version saved before this change, nor any later copy of one, can move a link,
  while a words-only edit of an Official such a version made is still accepted. Text boxes in About this lesson's
  lists are named by row ("Goals 2"), and the Quick preview scrolls when a slide holds more than
  its 16:9 box shows. Presentations can be edited at phone width, where the slide list is a sideways strip;
  lesson plans keep the wider-screen rule. At phone width the version editor's control bar is now
  `position: relative` rather than `static`: Payload's backdrop layers on the bar are absolutely
  positioned, and a static bar let them spread over the editor and block every click below it.
  Its `top` is reset to 0 so Payload's sticky offset does not draw it 56px too high.
  Builder icon names are recognised only where the builder
  reads them (catalogued names in list items and callout text), so a column heading such as
  "Claim :: …" stays editable. Drafts still keep text only. Lesson plans are unchanged.

- **Download every presentation in a lesson plan at once.** When a lesson plan version has Official
  presentations, its Share menu adds "Download all presentations — PDF (.zip)" and "Download all
  presentations — PowerPoint (.zip)" under the other download-all rows. The ZIP holds each lesson's
  presentation in lesson order, named as the single downloads are. Like the lesson exports it takes
  two steps on `/api/lesson-plan-presentations/:planVersionId?as=pdf|pptx`: a same-site `POST`
  prepares the ZIP in the artifact cache (the only step that renders or counts against the export
  limit), then a `GET` downloads it and never renders (409 if not prepared). Both follow the same
  sign-in and read rules as a single download, and the prepare uses the same rate limit and
  conversion slot. The ZIP is built one presentation at a time straight into the cache and served
  from the cache as a stream, so neither step holds every presentation in memory. A ZIP larger
  than the whole artifact cache is refused with a message to download each presentation from its
  lesson, rather than reported ready and then evicted; the cache no longer stores any entry larger
  than itself. All three share
  one deck render function and its cache. After an upload adds or changes Official presentations, or
  a presentation version is made Official (by Make official or by an administrator changing the
  Official pointer), or an upload changes a picture an Official presentation's slides use, a new
  background job (`prewarmDeckArtifacts`, migration `20261207_050000`) prepares its PowerPoint and
  PDF on the same queue, with the same limits and priority, as the lesson-plan prewarm.

- **Presentations are easy to find.** On the home page a lesson plan's row now says how many
  presentations it has, for example "9 lessons · 9 presentations" (nothing extra when it has none).
  On the lesson plan page, each lesson with a presentation has a **Presentation ▾** button at the
  right of its row; on a phone it shows a small picture of a screen. It opens a menu like Share's:
  Edit presentation (only for people who can edit that subject and grade), Download — PDF,
  Download — PowerPoint, and Download teacher aids (.zip) when there are aids. The grey line at the
  bottom names the presentation and its version. Choosing the button does not open or close the
  lesson. Presentations are no longer listed in the Share menu. If a lesson plan cannot be shown, its
  presentations are still listed under the message, each with the same button. Pressing Escape in
  this menu or the Share menu puts the keyboard back on the button that opened it.

- **Developer tool: compare two presentations by content.** `npx tsx scripts/compare-decks.ts <a> <b>`
  (two `.pptx` files or two folders) uses `compareDecks` to compare every part's uncompressed contents,
  ignoring only the build time in `docProps/core.xml` and the ZIP entry dates, so a Lesson3 deck can be
  checked against the ARES deck built from the same inputs. No change to the app.

- **Rebuilding a presentation version gives the same file.** A PowerPoint or teacher aids download
  carries the presentation version's creation date, not the build time, so rebuilding the same
  version gives identical bytes; cached decks are rebuilt once.

- **The tour's drawings are readable on a computer.** On screens 900px wide and up the welcome tour is
  wider and its drawings are drawn at the page's own size, so the menu, lesson bar, buttons and
  catalogue row read as they do on the page; the faded neighbours are lighter-faded and easier to read.
  Every step is the same size as the tallest one, so the dialog and its buttons no longer jump as you
  press Next or Back. "Want to adapt a lesson?" lays out as the lesson page does, with Request editing
  access at the left and PDF, Word and Share at the right, and "Join group discussions" ends at its menu
  with no empty strip. Phones keep the narrower dialog.

- **The tour's pictures now match the real pages.** Each drawing reuses the page's own styles, so it
  looks like the real control in the same place and order. The top menu sits at the right of a grey
  band: Lessons, Discuss, Manage, Guide, then your initials. Discuss and Manage show only when the
  real header shows them to you. The lesson bar shows Overview, Lessons and the numbers 1 to 4. The
  download row shows PDF, Word and Share at the right. The favorites screen draws a real catalogue
  row with its star. The Messages screen draws the open account menu under your initials. The first
  screen starts with a **Guided Tour:** heading. The editing tour's first screen draws Edit at the left
  and PDF, Word and Share at the right, as the lesson page does; so does the "Request editing access" row.

- **Administrators meet the tour first.** A Site administrator or subject-grade administrator who has
  not yet seen the tour on this browser gets the teacher tour before the administrator's welcome
  checklist. The checklist follows as soon as the tour closes, in the same visit, and the two are never
  on screen together. The tour's last step, "Want to adapt a lesson?", is left out for anyone who can
  already edit (administrators and Teachers with editing access), so the tour ends on Messages with
  **Start browsing**; Teachers without editing access still see that step. Administrators still do not
  get the editing-access tour. **Take the tour again** on the Guide follows the same rule.

- **The teacher welcome is a short guided tour.** It steps through seven short screens: find, open,
  download, favorites, Discuss, Messages and asking for editing access. Each screen has a drawn
  picture of the real buttons, with the one it is about highlighted. The Discuss screen is left out
  while discussions are switched off. It still shows once per account on each browser. It now has
  **Skip tour**, **Back** and **Next**, and ends with **Start browsing**. A Teacher who is given
  editing access sees a second four-screen tour on a later page load, once for each subject-grade:
  how to start editing, a version or a draft, picking up a draft, and who makes a version Official.
  Several new subject-grades get one tour that names them all. Administrators get the teacher tour
  too, before their own welcome, and never the editing-access tour (see above). **Take the tour again**
  at the top of the Guide replays the tours at
  any time. It works offline and fits a 320px phone. The first screen opens with a short
  introduction; the lesson-number picture shows three numbers on one line, the initials sit at the
  right-hand end of the drawn navigation, and the drawn buttons follow the lesson page's order (PDF,
  then Share).

- Internal clean-up: every link that opens a version in the editor is now built in one place, so a
  change to its address cannot drift between screens. No change to what teachers or technicians see.

- **Error messages are plain sentences that say what to do next.** If the connection drops, the
  reader site and Manage now say "Can't reach the server. Check your connection and try again."
  instead of the browser's own text, such as "Failed to fetch" or "Load failed". An ended session,
  a missing permission, a file that is too large and a server fault each have their own sentence.
  No message ends in a status number such as "(500)" any more. Short messages such as "Save failed"
  are now full sentences, such as "Couldn't save your changes. Please try again." When the server
  gives a specific reason, that reason is still shown. The exceptions are an ended session, which
  always says to sign in again (a wrong password at a password check still says so), and short labels
  such as "Not allowed", which give way to the permission sentence. When Manage → System features
  needs a reload before saving, its message always says so. A dropped folder that can't be read says
  to check that it is still connected. The favourite star says to check the connection when offline,
  rather than always suggesting signing in again. Sign-in and password-reset messages, Download all
  and Download as JSON, the PDF and Word buttons and the editor's PDF preview, and the Discussion
  screens have not changed.

- **The subject-grade administrator's welcome notes are reworded.** The first step's note is two
  lines: "Use Manage → Users → Roles & Access." and "Everyone else can still read and download lessons."
  The Official step says that only the administrator can make a newly edited version Official. The
  messages step says where teachers ask for editing access and where the new-message number shows. The
  Site Administrator welcome is unchanged.

- **Friendly "not found", "something went wrong" and loading pages.** A wrong link, an unknown address,
  a deleted lesson plan or a missing discussion now shows "We can't find that page." inside the normal
  site header, with **Back to lesson plans**; the page is still a 404. Signed out, a link to a lesson
  plan, a comparison or a discussion shows the same page with **Sign in**, whether or not the item
  exists, instead of going straight to the sign-in page. An unexpected server error shows "Something
  went wrong on our side." with **Try again**, which loads the page afresh, and **Back to lesson plans**,
  and never the error's details; this also covers a failure in the site header. When the lesson plans
  list, a lesson or a comparison takes longer than about a third of a second to open, grey placeholder
  bars stand in for the page. All of it works offline. The Manage pages are unchanged.

- **The browser-tab icon is now a white bold A on a rounded blue tile** (the accent blue, `#1f5fa8`). It
  is the same on every App page, including the sign-in page, and on the Manage pages and the editor. It
  replaces Payload's default light and dark favicons. The icon is served from this site, so it works
  offline. A browser that asks for `/favicon.ico` directly gets the same mark. The page titles, the header
  and the in-page logos are unchanged.

- iPhone Safari keeps the intended text size when you turn the phone. Lesson headings, Discussions
  titles and Manage text no longer grow in landscape. Pinch zoom still works.

- Small buttons, such as the catalogue and Share **PDF**/**Word** buttons, the catalogue versions
  button, Manage's **Remove** and **Mark done**, and the lesson editor's **Back**, are the same size
  on a computer and on a phone in either direction. Manage's section headers stay 44 pixels tall on
  phones.

- The lesson **Share** menu is wider. In **Download one document** each name is on the left and
  its buttons are on the right, even when a name or a presentation notice wraps. The menu stays on
  screen beside the **Share** button.

- The answer document is now called **Teacher Key** everywhere. The Guide still says it has the
  exemplar answers and is not for students. The documents and their filenames are unchanged.

- **Manage** shows each section as an **activity card**: a rounded box with a thin outline, with a small
  gap between boxes. Its arrow sits on the left of a blue, underlined label. An open section has a
  pale-blue header, and the sections inside it are indented under it with a light line between them. Each
  header is at least 44 pixels tall on every screen size. Site administrators and subject-grade
  administrators see the same design, and the order of the sections is unchanged.

- **Upload ARES files** on Manage opens its form in place, not on another page. It sits above
  **System** for Site administrators and is the last row for subject-grade administrators. A file
  you have chosen, a check in progress and the import report stay as they are when you close the row
  and open it again. The direct `/ares-upload` page still works. The row can be opened with the
  keyboard, and on a phone it is a full-width tap target at least 44 pixels tall.

- Manage's **Other files** is now **Supporting documents**, and its action is **View and delete
  supporting documents**. The collection page it opens has the same name. The import report calls
  these files **Supporting documents** too. Links and stored files are unchanged.

- **Upload ARES files** shows **Importing…** on the **Import** button while the files are saved,
  and the separate **Please wait…** line is gone during an import. Screen readers hear
  "Importing…" once. A failed import puts the button back with the files still chosen.
  **Check files** is unchanged, including its ZIP progress percentage.

- **Upload ARES files** clears the file choice after an import, so you can choose the same file
  again. The import report is a box that says how many lesson plans, presentations, teacher aids,
  pictures and other files were saved. The saved filenames are behind **View file details**.
  Files that were not saved, and any warnings, stay visible under the report.

- Manage's top-level sections are one flat white list for Site administrators and subject-grade
  administrators, with a thin line under each row and no boxes. An open section's header is pale
  blue, and its contents stay on white. Every row is a full-width tap target, at least 44 pixels
  tall on a phone. The sections and their order are unchanged, and **Upload ARES files** still
  opens its page.

- The Site administrator welcome is a short introduction to the seven setup steps, and **Go to
  Manage** is available straight away. Manage's **Getting started** panel uses the same steps and
  shows an open circle or a check mark for each one, with **Mark done** on the download and
  subject-grade administrator steps. It stays at **7 of 7 done** until someone chooses **Hide
  this**. The Discussions step is removed; the Discussions setting itself is unchanged.

- If the site cannot start, visitors see **This site isn't ready yet**. A deploy that fails its
  readiness check prints the startup refusal from the app log or the last 20 app log lines.

- Site administrators can bring back a hidden Getting started panel with **Review setup items** on
  Manage while checklist items remain.

- **Upload ARES files** groups the check results by file kind and shows the lesson plan format.
  It tells you which copies are already here and identical. The **Import** button shows how many
  files it will import or why it is unavailable. **Manage → System → Features** lists the tools
  the **Advanced tools** switch shows and where to find them.

- **Upload ARES files** accepts lesson plans in format 1.2.0, alongside 1.0.0 and 1.1.0.
  Permanent IDs keep plans and lessons identifiable when upstream changes their numbers.
  An identical upload can save the IDs on the existing version. **Download as JSON** includes
  the IDs in format 1.2.0 when the saved version has them for all lessons.

- **Upload ARES files** keeps your selection visible and puts the file counts and **Import** above
  the check results. If the upload refuses your sign-in, it tells you how to retry and records
  details to help trace the refusal without logging your sign-in token.

- Manage shows **Your saved versions** and **Your drafts** under **Presentations** even when they
  are empty. Administrators can delete individual versions they are allowed to remove. Site
  administrators can also find presentations that need an Official version.

- Presentations, their saved versions and supporting files now have worldwide IDs for future
  sharing between schools. Presentation versions keep their history when a parent is deleted.
  Supporting files uploaded or replaced from now on record a hash of the stored bytes.

- Manage has one **Upload ARES files** row, separate saved versions and drafts for **Lesson plans**
  and **Presentations**, and an **Other files** section for stored documents. Site administrators
  can delete a presentation with all its versions and drafts. Approving a replacement in the
  combined upload now requires your current password.

- **Upload ARES files** checks lesson plans, decks, teacher aids, pictures and supporting files
  together from a ZIP, a folder or individual files. Decks match by lesson titles. The report
  shows each destination and warns before replacing anything, with separate approval for decks
  that would lose work saved by a person. A whole release can use one ZIP up to 256 MB. Large ZIPs
  are sent in parts through the public site.

- Deployments can set `LESSON3_HTTP_PORT` to publish and check a different host port, so a second
  instance can deploy from its own directory without a Compose override file.
- Site administrators on a new installation get a welcome checklist, with progress shared in
  Manage. Newly appointed subject-grade administrators get a short welcome for each new grant.
  The site remembers which welcomes each account has read.

- Word and PDF downloads go ahead of documents waiting to be prepared for newly added lessons.
  If the site is still preparing those documents, the download explains the wait.
- A lesson page’s **Slides** line says “These slides were made for …” when the lesson plan has since
  changed that lesson’s title. The slides still download. Decks made before this change show nothing.
- Backups never write the unencrypted database to disk. The dump is encrypted as `pg_dump` makes it, so
  a crash or power cut during a backup leaves only ciphertext. The backup file format is unchanged, so
  existing backups still restore. Backups now also need the `age-keygen` tool on the server, which the
  OPS age install already includes.
- Signed-in users can download **Slides** as PowerPoint or PDF from a lesson page’s
  **Share → Download one document** list.
- Administrators can upload lesson decks and their pictures from Manage. A new deck starts at
  Official 1.0.0. An unchanged upload keeps all versions. During beta, a changed spec replaces the
  deck and its versions. The upload form warns before the administrator uploads.
- A deck re-upload with a changed picture now removes the picture it replaces, file included, once
  the upload has saved. Before, each changed re-upload left the old picture in storage.
- Site administrators can import ARES supporting files from a ZIP or folder. The report shows
  which lesson or sub-strand each file matches, which copies are already here, and which files
  could not be matched. The same check is available from the command line.
- Every lesson plan now has a Compact Teacher Guide and a blank Student Summary Table. Open
  _Share → Download one document_ for Word or PDF. Both also come with _Download all_ (render version 12).
- ARES lesson plans in the new format (contract R1, `schemaVersion` 1.1.0) now upload, beside the
  1.0.0 format. Final Explanation rubrics print Kenya's four CBE levels (Exceeds, Meets, Approaches,
  Below Expectations); older plans show a blank fourth column until ARES re-releases them.
  Administrators can edit the new level. One migration (`20261126_160433_rubric_below_expectations`);
  every cached document regenerates once (render version 11). Download as JSON writes 1.1.0.

### Tooling

- `scripts/bench-full-grade.sh` measures synthetic grade import, presentation preparation, storage and Manage on an isolated Rock stack (#678).
- `app/scripts/make-full-grade.ts` generates repeatable ARES lesson plans, presentations, teacher aids and pictures in a folder and optional ZIP for load tests (#675).

## v1.16 (2026-11-25)

- Gotenberg 9.9.3 (security): a conversion that overruns its timeout can no longer answer another request.
- Payload 3.94.2 (security fixes to access checks), DOMPurify 3.5.0 (security), nodemailer 10.6.1.
- Payload 3.94.0 (bug fixes, including document-lock checks inside the request's transaction).
- Security updates: Node 24.22.3 (HTTP/2, TLS and HTTP fixes) and Postgres 16.16. No database
  reindex is needed. Also DOMPurify 3.4.18, nodemailer 10.6.0, postcss 8.5.33, Playwright 1.65.1.

## v1.15 (2026-11-11)

- Gotenberg 9.4.0 (LibreOffice-only base, both image types). A LibreOffice process killed after a
  conversion timeout now restarts at once instead of on the next request, so the PDF service recovers
  sooner. Documents that set no page size now default to A4 again; lesson plans set their own size.
- nodemailer 10.5.0, which includes two moderate security fixes from 10.4.1 (GHSA-3q53-mvfw-q9v8,
  GHSA-2g53-87p2-4qq8: recipient domains could be read differently from how another parser reads
  them), plus email header encoding fixes.

- Phone fixes found before the tag (PR #502):
  - the lesson page's Share menu opens leftwards, so it stays on screen;
  - catalogue cards with a versions chip line up under the plan name;
  - the Role notes chart shows the subject-grade groups as siblings under the Site administrator.

- The Guide's Role notes, and `USER_GUIDE.md`, open with a chart of what each role can do (PR #494).
- Interface refinement (plan `docs/PLAN-interface-refinement-2026-11-10-revised.md`, six PRs):
  - the brand mark on both headers, and the app version in the avatar menu;
  - a two-column sign-in page reading "Good lessons. Ready to teach.", with the forum line only
    when the forum is on;
  - the catalogue: Grades 10–12 always offered, an All lesson plans / My favorites switch, open
    strand groups, one "pick up where you left off" row;
  - the lesson page, matching the agreed preview:
    - a grey subject · grade label and "Lesson version 1.0.0 · Official";
    - "Details" (or "Versions & details" for editors with a choice);
    - PDF as the filled action, with download arrows on PDF and Word;
    - "Back to lesson plans";
  - each lesson in its own collapsed section;
  - phones in portrait drop "Request editing access", so PDF and Share keep one row;
  - Share's "Discuss this version" is now "Start a forum discussion…";
  - an empty inbox suggests New message only when there is someone to write to;
  - the Welcome dialog mentions My favorites.

  No migration, endpoint or export change.

## v1.14 (2026-11-10)

- Gotenberg 9.3.0, replacing 8.40.0 (the last 8.x release) in both PDF converter images: the internet
  server's image with Microsoft fonts and the school servers' LibreOffice-only image. Lesson3's
  conversion request is unchanged. Compared on 12 lesson-plan documents (440 pages per image type),
  the PDFs are pixel-identical to 8.40.0; conversion was about 25% faster on a Mac. On the Rock,
  214 of 215 further pages were identical (one continued table row 2 px taller) and large plans
  converted 15–20% faster. Before merge, the custom font image was rebased onto the LibreOffice-only
  variant: Chromium and font-download tools are absent from the runtime, the arm64 image is 43%
  smaller, and unused download, webhook and PDF routes/stages are disabled in both deployments. A
  fresh comparison using the current enriched JSON inputs is pixel-identical across 24 document pairs
  / 462 page pairs; the exact hardened image also built on the Rock and matched its pre-hardening image
  across all 231 custom-font pages. The live stack was untouched.
- Next.js 16.4.6, nodemailer 10.4.0, and build-only vite 7.3.8 and nanoid 3.3.20.

## v1.13 (2026-11-06)

- Next.js 16.4.5, the November 3 security release (of its advisories only self-hosted cache
  poisoning plausibly applied to Lesson3). Next now drops `Content-Length` on route-handler
  responses such as PDF downloads; the file itself is unchanged.
- Gotenberg 8.40.0 (the last 8.x release): fixes QPDF password option injection, widens the
  private-address deny list, and brings LibreOffice 26.8.2 with a fix for the converter not answering
  after a restart.
- Node 24.22.2, nodemailer 10.3.1, `@playwright/test` 1.65.0, graphql 16.15.0. Every image stays
  pinned by digest.
- Payload 3.93.0. Passwords still hash at 600,000 iterations. The typing-speed patch was re-derived
  for the new bundle and measured on the Rock: 40 ms median per key, the same as before.
- Password reset at schools with no email: the reset link a Site administrator makes in Manage →
  Users → Accounts is also shown as a QR code, so the person scans it with their phone on the school
  Wi-Fi instead of retyping it. The code is drawn in the browser (`uqr` 0.1.3, MIT, no dependencies);
  the link never leaves the page. A link that names `localhost` shows an explanation instead, since a
  phone cannot open it.
- Reset links made in Manage, and their QR codes, use the address the administrator's browser is
  using (for example `ares.local`), not the configured `ADMIN_URL`. School servers have no fixed
  address and cloned servers share the master's setting, so the browser's address is the one known
  to work on that network.
- Manage → System → Installation status has a new row, **Address in emailed links** (`ADMIN_URL`).
  It is marked for attention only when the site sends email and the address is unset or `localhost`.
- Without email, _Forgot password?_ no longer shows an email box that did nothing there.
- **Short reset code** for people at a laptop with no phone: _Reveal reset link_ also shows a code
  like `K7QM-3XPA`. The person enters their email and the code on _Forgot password?_ and continues to
  the usual "choose a new password" page. The code lasts 15 minutes, works once and stops after 5
  wrong tries, and only with the link it was issued beside (once that link is used or a newer
  reset replaces it, the code is dead); only a keyed hash is stored. New public endpoint `POST /api/users/redeem-reset-code`
  (uniform failures, 400 ms floor, per-client limit `RATE_LIMIT_RESET_CODE_CLIENT_*`) and migration
  `20261101_002353_reset_code` (three hidden columns on `users`).

## v1.12 (2026-10-29)

- Worldwide identity, part 2 (PR #488). Nothing changes on screen or in exports. Messages, forum
  topics and forum replies now get a worldwide id, as people, lesson plans and versions already did.
  People, saved versions, messages and forum posts record which installation made them. A saved
  version records its whole ancestry by worldwide key (an ARES release's fingerprint, otherwise the
  ancestor's id), so the ancestry survives when a parent is deleted. The copy reset
  (`scripts/reset-installation-id.ts`) now gives a copied database new ids for everything, not only a
  new Installation ID, and refuses while the app is running. One migration
  (`20261029_102600_worldwide_ids_part2`) fills in the new fields on existing data.

## v1.11 (2026-10-29)

- The line under the name on the sign-in page (and the site description) is now "Find, edit and print
  lesson plans.", naming editing, which the v1.10 line left out.
- `graphql-scalars` is pinned to 2.0.1 through an `overrides` entry, clearing the new high advisory
  GHSA-x8rm-f576-gq67 that failed `audit:prod`. It comes in through `@payloadcms/graphql`; GraphQL is
  disabled in this app, so the advisory was not reachable, but the gate is fail-closed.
- Fixes from the 2026-10-28 correctness audit (PR #485):
  - A teacher's save that leaves out the sub-strand overview (or any other administrator-owned part)
    now keeps the source's copy instead of creating a version without it. Malformed rows in a save
    are refused with 403 instead of failing with 500.
  - Re-importing a plan whose sub-strand id has spaces around it now adds a version to the same plan
    instead of creating a duplicate plan. Existing padded plans are matched too.
  - A password made only of spaces is refused at sign-up, reset and change; sign-in never accepted it.
  - An upload naming a new subject longer than 200 characters is refused up front, instead of being
    offered for approval and then refused.
  - Two people exporting the same version at once now share one export job instead of one getting a
    400 error.
  - A PDF converter that stalls partway through its reply is reported as a converter failure (502).
  - Text typed while an expired session is signing out stays on screen, as unsaved work should.
  - A second link inserted straight after the first lands where the cursor is.
  - **Copy link** for a reset link explains how to copy by hand on a plain-HTTP school address.
  - The edit-recovery panel is no longer confused by text containing `data-match-type`.
  - The hidden ARES fields (`outputDir`, a lesson's `substrand` and `aresKeywords`) can no longer be
    changed by anyone, administrators included, as SPEC §5 already said.

- Known limit: if both draft saving and sign-in renewal fail when the sign-in expires, text that
  has not been saved can still be lost. This remaining case is recorded in SPEC §5.
- Maintenance updates: Payload 3.92.1, Sentry 10.78.0, nodemailer 10.2.1, PostCSS 8.5.32 and
  Gotenberg 8.39.0. The updated PDF converter produced the same page images as the previous one
  for all 220 pages in the 12-document comparison.
- The Guide no longer promises an email for every message. You get one only when it is your only
  unread message, and only up to a daily limit, so check **Messages** for unread notes.
- The Guide no longer lists ARES keywords among the lesson settings an administrator can change; they
  are kept exactly as ARES supplied them.
- Technician instructions match the current scripts: Rock setup uses `scripts/create-env.sh` and
  `scripts/deploy.sh`, and the local-server and go-live checklists are in the right order.
- A new installation stops waiting for the app after five minutes, even if the server stops
  answering mid-request, and then shows the logs. Before, one stalled request could make it wait
  much longer.
- Uploading several lesson plans at once makes fewer database reads. Nothing else changes.
- Internal clean-up after a review of the whole codebase; no change to what teachers or technicians
  see.

## v1.10 (2026-10-27)

- The public name is **ARES Lesson Plans** again (not "Lesson Plan Editor"), with "Find, download and
  print lesson plans." under it on the sign-in page. Most teachers come to find and print lessons, not
  to edit them.
- A server set up before disk backups existed no longer fails every backup after updating. While the
  standard disk folder (`/var/lib/lesson3-backups`) does not exist, the backup skips the disk copy with
  a note, the USB or online copy still runs, and **Manage → System → Backups** shows **Disk backup:
  None set up**. A folder someone chose, or one that has already held a backup, still has to work.
  (Found when the Rock's v1.09 deploy stopped on it.)
- Upgrading: the updater never changes a value already in `.env`, so an existing server keeps its old
  email sender name. Change `EMAIL_FROM_NAME` to `ARES Lesson Plans` there by hand. To turn the disk
  copy on, create the folder (`sudo install -d -m 0700 -o <user> -g <user> /var/lib/lesson3-backups`).

## v1.09 (2026-10-27)

- The installer's closing message now points to the school backup setup (ARES's public key, then
  `scripts/setup-school-backups.sh`). In v1.08 it still told technicians to make their own key on a
  laptop, the older manual method.
- The technician manuals (`DEPLOYMENT.md`, `OPS.md`) are rewritten in plain steps for school
  technicians: a list of terms, what each step does and what you should see, and what to do when a
  message appears. `OPS.md` now starts with a part for the school technician; the operator's
  technical reference follows it.

## v1.08 (2026-10-27)

- The app's public name is **Lesson Plan Editor**. The Guide and technician manuals now separate
  installation, lesson uploads, program updates, automatic backups and recovery, with plainer steps
  for Kenyan high school teachers.
- ARES lesson uploads track release names and dates, skip repeated and older releases, and show which
  lessons will become Official before you confirm. A teacher's Official stays for the subject-grade
  administrator to review. Release labels, Official-update notices and administrator messages help
  explain what changed; long upload messages keep the existing 5,000-character limit.
- Site administrators can set the school name in Manage. It appears on sign-in and the school's
  headings without changing the generated lesson documents.
- School backups can save independently to the server disk and to USB or cloud. Setup creates a
  password-locked school recovery key, schedules backups, checks the first backup by restoring it,
  and shows a recovery sheet. Interrupted setup resumes with the same key. Manage reports each copy
  separately. Program updates now accept a working disk-only backup and retain the current backup
  records with their recovery files. Whole-machine recovery remains **Not yet tested**.
- Sign-in protection separates budgets for existing accounts and unknown addresses, so attempts
  against invented accounts cannot spend the existing-account budget. Restore and undo clear cached
  exports so downloaded files match the restored data.
- This release includes two database migrations (lesson releases and school name). Use the normal
  updater/deploy procedure so a backup is taken before migrations. Before deploying an internet-facing
  installation, follow the trusted-proxy configuration in [SIGN-IN-PROTECTION.md](SIGN-IN-PROTECTION.md).

- Manage and the lesson editor now use exactly the same text, border and grey shades as the rest of
  the site. The difference is slight: text is a very dark grey instead of pure black, borders are a
  touch lighter, and shaded areas take a faint cool tint. No database migration.

## v1.07 (2026-10-25)

- Every page is now light. Manage and the lesson editor used to switch to dark colours on a device
  set to dark mode, while the rest of the site stayed light. No database migration.
- The account menu in Manage and the lesson editor now looks the same as on the rest of the site: the
  same grey menu, blue Messages and "Change display name" links, and avatar colour. The top navigation
  and the menu are styled in one shared place, so they can't drift apart again. No database migration.
- Dialogs look the same everywhere. In Manage and the editor they get the rounder corners and
  bolder title of the rest of the site; on the rest of the site, text boxes in dialogs match the
  buttons beside them and show a clear blue outline when selected. No database migration.
- Favoriting a lesson version with an id that is not a real id (0, a negative number, a fraction,
  text) now answers with a clear 400 error instead of a server error. No database migration (#454).

## v1.06 (2026-10-25)

- Pages load less code: minification is back on, so the browser downloads about 0.87 MB of
  JavaScript instead of 1.61 MB (gzipped), and the server bundle shrinks from 54 MB to 18 MB. Server
  error messages still come through intact, and typing speed on the Rock is unchanged. React moves to
  19.3.1, Next.js to 16.4.3, and `zod` to 4.6.7, which clears the one high audit advisory. No
  database migration (#449).

- Payload moves from 3.91.0 to 3.92.0, with its five companion packages. The `undici` override is
  no longer needed (Payload pins 7.30.1 itself). The faster-typing patch carries over unchanged, and
  typing on the Rock is as fast as in v1.05 (40–48 ms per key). No database migration (#448).

## v1.05 (2026-10-25)

- Editing locks can no longer be faked. Only the editing form creates a lock, Take over only hands it
  to the person taking it, and locking applies only to versions, plans, subjects and subject grades.
  Deleting a version or plan that someone has open now says "Someone is editing this right now. Try
  again in a few minutes." One database migration, which runs on deploy and removes only
  short-lived lock records (#442, audit F-C22-002).
- Uploads now reject an ARES file carrying an unknown key named after a built-in object property
  (`constructor`, `toString`, `valueOf`, `hasOwnProperty`), like any other unexpected key. These
  names used to pass the contract gate unchecked (audit F-C40-001).
- Favoriting a lesson version that does not exist answers 404 instead of a generic 500 (audit
  F-C24-001).
- Developer scripts: `scripts/dev-seed.sh` can be re-run (it failed with an email validation error),
  and `scripts/dev-server.sh` passes `RENDER_TIMINGS` through to the app.

## v1.04 (2026-10-24)

- ⚑ **Security: Payload's hidden job-statistics record is closed to the API** (audit F-C22-001).
  Any signed-in user could previously overwrite it and stop the background job queue (exports,
  emailed exports, password-reset emails, draft expiry). Now only Site Administrators can read it and
  nobody can write it over the API; the scheduler is unaffected. docs/OPS.md gains a recovery note,
  "Background jobs stopped: reset the scheduler's statistics" (#439).

- Typing in the lesson editor is faster on large plans: about 64 ms → 16–24 ms per key on a fast
  laptop, and 200 ms → 32 ms on a CPU four times slower (176–184 ms → 40 ms on the Rock). Lesson row
  labels still follow a title as it is typed. The change is a guarded install-time patch to Payload's
  admin bundle; no data, schema or generated documents change (#436).

- Manage → Lesson plans now opens with **Your saved versions** (your own numbered versions, your
  Officials included) and **Your drafts** for every role. The older versions list is now the
  administrators' cleanup queue. Teachers land on Your saved versions; drafts never auto-open and
  show a count (#434).

- The lesson reading page has a **Show details / Hide details** disclosure for every signed-in reader
  in Standard mode. A framework phase must be chosen explicitly, and Save now names the incomplete
  field, reveals it and keeps the unsaved work instead of failing with an unnamed error (#435).

- Forum and Messages: lesson references open in a new tab. The pin dialog says "Pin this
  discussion", and the delete dialog says "Delete entire thread and all replies" with "This cannot be
  undone." The five in-app yes/no dialogs show two equal buttons, Cancel first (#433).

- Dependency security: `undici` 7.30.1 and `happy-dom` 21.0.4 pinned by override to clear new
  high-severity advisories (#438).

No database migration since v1.03. Payload stays on 3.91.0.

## v1.03 (2026-10-22)

- Node 24 LTS moves from 24.22.0 to the 24.22.1 security patch. Production, browser tests and restore
  probes use the same patch, pinned by multi-architecture image digest. Development requires
  Node >=24.22.1 <25. No application packages or database schema change.

- Generated documents now name "SeaVuria and ARES Education" in the copyright block and lesson
  footer, matching upstream ARES. Stored lesson versions are unchanged. Renderer revision 10
  makes DOCX/PDF downloads and HTML previews regenerate automatically.

- Lessons uses grade checkboxes and a subject dropdown below the search bar. Select multiple grades,
  or All; search and subject filtering work together. Shared links with an unavailable subject or
  grade fall back to All for that filter.

- Uploading lesson bundles now offers to create missing subjects and grades with explicit Site
  Administrator approval. Case/spacing variants are refused; similar subject names require a decision.
  Approved taxonomy and lesson plans are written in the same transaction (#431).

- Added an Apple Silicon Mac trial-installation guide, including a disposable Linux tools container
  for the backup/restore drill.

## v1.02 (2026-10-22)

- ⚑ **Manage → System → Backups (Site Administrators; operators).** A new box states what the backup
  records show, one fact at a time, each up to date, needing attention, or unknown. There is no
  overall "Protected":
  - whether the newest routine backup is within the school's agreed limit, judged by when its data
    was taken, not when it was uploaded;
  - how many of the last 7 days had one;
  - whether the last attempt succeeded, and if not, why (for example, "the backup drive is not
    connected");
  - the agreed recovery time, who recovers, and where the private key is kept;
  - a restore that is still provisional;
  - **"Full recovery: Not yet tested"**, until a recovery onto another machine has been shown to work.

  The three backup rows left _Installation status_. `scripts/backup-db.sh` now keeps one record per
  stream, `out/ops/backup/<stream>.json`, including the last failure and a short history, and never
  runs two backups at once. ⚑ **New, optional server settings:** `BACKUP_MAX_DATA_LOSS`,
  `RECOVERY_TARGET_TIME`, `BACKUP_RECOVERY_CONTACT`, `BACKUP_KEY_HELD_BY`. Each school's limits read
  "Not agreed" until they are set. See docs/OPS.md.

- The browser test runner moves from Playwright 1.58.2 to 1.64.1 (Chromium 156). CI's browser tests now
  reach the app by a test-only hostname, because the new Chromium forces the bare hostname `app` onto
  HTTPS. Nothing changes for users or operators.

## v1.01 (2026-10-21)

- ⚑ **Restoring over the live database is now staged and reversible (operators).** The same command,
  `scripts/restore-db.sh --from … --into lesson3 --force-prod`, now restores into a separate database
  first, checks it (row counts, schema compatibility with the installed software, a lesson rendered to
  DOCX and PDF), asks for a typed confirmation, stops the app and swaps the databases in one step. The
  previous database is kept aside, never dropped. The restore stays **provisional** until the operator
  signs in, opens and exports a lesson and runs `--confirm`; `--undo` puts the previous database back
  (after first backing up any work saved since), and `--discard-previous` removes it. `--status` says
  what to do next, and `--resume` completes or reverses an interrupted run. Before, the live database
  was dropped before anything was checked. See docs/OPS.md (#426).

- Drafts: text typed while the editor was still checking for an earlier draft is now saved about
  8 seconds after the check finishes. Before, it waited for the next keystroke or for the window to
  lose focus.

- Dependency patch updates: fast-uri 3.1.9, which fixes four URI-parsing advisories that Lesson3's
  code does not reach, plus Vitest 4.1.12, PostCSS 8.5.31 and ESLint 9.39.5. Nothing changes for users
  or operators.

## v1.00 (2026-10-21)

- Node 24 LTS moves from 24.21.0 to 24.22.0, and both Node images are now pinned by multi-architecture
  digest like Postgres and Gotenberg. The generator's YAML reader moves to js-yaml 5.5.0, matching the
  ARES generator's 5.x line. Generated DOCX for three ARES sub-strands is unchanged, and their PDFs keep
  the same page counts.

- Dependency patch updates within the versions already in use: React 19.2.9, Sentry 10.76.2, jsdom
  28.1.0 and nodemailer 10.1.7. The server's security-header code now uses Next.js 16's `proxy`
  convention in place of the deprecated `middleware` file, and runs on Node.js. Nothing changes for
  users or operators (#422, #423).

- Grades are limited to 1–12. "+ Grade" in Manage → Subjects and grades offers only the missing grades,
  and grades outside 1–12 are refused. Account rows show name and email on one line (#421).

- Insert link keeps ARES tracker addresses as copied, so visits through them are counted again
  (previously the tracker part was removed). Navigation state starting `?prev` is now removed from
  any ARES address, which fixes Kolibri links copied as `ares.local/kolibri/…`, and `127.0.0.1` is
  stored as `ares.local` like `localhost`.

- The Welcome dialog now appears once per account, instead of on every page until "Don't show this
  again" was ticked. The checkbox is gone.

- Standard and Advanced tools. Lesson3 now starts in **Standard**, which shows the everyday tools only.
  ⚑ **Existing installations also switch to Standard on update.** A Site Administrator can switch on
  **Advanced tools** in Manage → System → Features to bring back Combine versions and Show details
  (in the editor's new **More** menu) and Download as JSON and Email all (in the lesson page's Share
  menu). Nobody's permissions change, and Insert link is always shown.

- Insert link: long Kolibri addresses are shortened automatically (their navigation part is removed),
  and an ARES address copied on the ARES machine itself (`localhost`) is stored as `ares.local`. The
  dialog and help now say to copy the address from the browser's address bar on the ARES page.

## v0.99 (2026-10-20)

- Manage warns Site Administrators when the server's clock and their own device's differ by more than
  an hour, as can happen on an offline school server after a power cut.

- Groundwork for a future network of schools: every lesson plan, version and person gets a permanent
  worldwide id, ARES uploads get a release fingerprint, and each installation an id, shown under
  Manage → System. Nothing changes for teachers.

- Sign-up on a site without email (offline school servers): the form explains that the school's Site
  Administrator approves new accounts, signing in early says the account is waiting for approval,
  and Manage shows administrators how many accounts are waiting, with a link to approve them.

## v0.98 (2026-10-19)

- Update both PDF converter images to Gotenberg 8.38.0 / LibreOffice 26.8.1.1 with pinned
  multi-architecture digests. Arial remains installed in the custom image. Representative PDFs
  retain identical rendering, page geometry and links across the update.

- Restoring an ordinary draft can suggest a newer ARES release sharing earlier history with the
  teacher's version. The hint prefers a newer ingested release, then newer descendants of the
  draft's version by numeric version number; sibling teacher versions are excluded. The prompt
  distinguishes an ARES release from a version that builds on the draft's starting version. Save first, then explicitly choose Combine; Official remains unchanged.

- Re-ingested ARES releases record their preceding release so teacher edits and a newer release
  share ancestry. Combine can retain the sole changed resource map while bringing prose together;
  incompatible protected edits and ambiguous lesson correspondence still refuse. An audited,
  metadata-only migration backfills unambiguous legacy release chains and descendant lineage.
  Its rollback deliberately preserves these compatible links and succeeds. Opposite-side
  administrator and resource changes have their own accurate refusal.

- Insert link skips PDF listing on installations without a configured folder. Configured pickers
  show a busy indicator immediately, cancel requests when closed, and ignore late responses after
  reopening. Web addresses stay usable while PDFs load or fail. Framework labels are shared across
  fields and help, and pasted addresses are parsed once before ARES normalization.

- Ordinary Save as new version now rechecks its source under the plan lock, as Combine does.
  Concurrent source deletion returns the existing version-not-found response instead of a server
  error. Revoked editing access takes precedence, and failed saves commit no new version.
  Both ordinary and Combine saves explain that the deleted source’s text remains on screen for copying.

- Insert link labels now refuse extra parenthesized links and leading bullet/table markers with
  an explanation. Labelled links gain spacing where needed. Moving to another form control clears
  the insertion target; clicking Insert link or pressing Enter/Space on it keeps the chosen field.

- PDF folders now require sign-in unless the operator explicitly sets `PDF_LIBRARY_PUBLIC=1`.
  An inherited `PDF_LIBRARY_DIR` no longer publishes private files during upgrade. Explore and
  authenticated listing remain independent. Wire tests cover both publication modes on isolated
  fixture stacks; the runbook no longer directs fixture-writing suites at live installations.

- Restoring an ordinary draft can suggest a newer descendant to combine with. Save the draft as a
  version, then choose Combine with that version to open the existing review. Guidance is optional;
  the save remains an ordinary Not Official version and leaves Official unchanged.

- Combine save failures now identify which parent is unavailable directly in the server response.
  The screen keeps the current text and draft rules without making follow-up parent requests;
  when both versions are unavailable, it reports the editing source first. Editing access revoked
  during the save is refused before checking whether either parent has disappeared.

- Insert link review fixes verify resolved tracker origins, match exact ARES base ports/path prefixes,
  and retain normalized HTTP/HTTPS URLs. Public PDFs stream after signature checks and oversized
  files return 404. CI wire coverage requires the committed PDF fixture via the test-only Compose
  override rather than skipping the anonymous download case.

- Insert link accepts HTTP/HTTPS ARES addresses in the four framework columns, with an optional
  label, and stores recognized ARES/tracker addresses as `http://ares.local…`. The button is hidden
  during Combine review. Both guides and Help explain the workflow; the dialog carries the approved
  New feature note.
- The optional Rock PDF folder is disabled in fresh-install templates. When configured, direct PDF
  links open without signing in independently of Explore; the list remains authenticated and file
  safety checks stay in place. Plan A+ document-time address rewriting remains separate.

- Restoring an unfinished combination keeps the other version when the comparison is only briefly
  unavailable (for example after many requests): it offers _Retry combination_ instead of turning
  the draft into an ordinary one.

- The editor's _Back_ button is readable in dark mode again (its text had turned near-white on its
  light background, so it looked blank on phones and computers set to dark mode).

- Combine recovery fixes: retry failed comparisons/application, keep prose backups independent of
  optional metadata validation, rate-limit restore comparisons with an ordinary-draft fallback, and
  preserve both-parent provenance after unrelated save errors. Ordinary drafts store SQL NULL.
  Version-number lists are narrow and permission-gated; restoring an older ordinary draft explains
  cancellation of the newly selected combination.

- Combine versions screen: pick and review versions, keep automatic prose changes, and settle
  remaining fields with version-labelled choices or your own text. The editor switches to the
  required starting version and saves a Not Official result without deleting either parent.
  Unfinished combinations resume from private drafts with validated parent metadata. Deleting the
  editing source still deletes its draft; an open editor keeps text on screen for copying.

- Security: Next.js 16.4.0 → 16.4.2, which fixes a denial-of-service advisory for apps with Server
  Actions (GHSA-p3m5-59mp-jv5r). Payload 3.90.2 → 3.91.0, and patch updates to `dompurify`, `acorn`,
  `mammoth`, `postcss`, `prettier` and `nodemailer`; one moderate advisory (`fast-copy`) cleared.

- Combine versions backend (phase 3a): saves can record a second parent while preserving both input
  versions. Delete-proof ancestry finds shared versions past deleted intermediates, with deterministic
  selection and a bounded history that evicts old ids while keeping future saves available. Includes
  a schema migration and backfill; the Combine screen is
  a subsequent change.

- The draft prompt's middle button is now _Exit edit mode_: it leaves the editor and keeps the draft
  for next time (previously _Decide later_, where typing replaced the draft). The administrator
  warning on _Save as draft_ is shorter.

- Further authorization audit: native account changes, Official promotions and version deletions
  re-check authority after their lock waits. Save re-checks both editing and structural/deletion
  permissions before committing, rolling back the version and draft changes if authority was lost.
  Post-lock checks also reject sessions revoked while the request waited.

- Follow-up audit fixes: administrative requests refuse callers whose email verification was revoked
  while waiting; saves without a checked recovery token preserve the source version and its drafts.
  Combine refuses ambiguous row correspondence, handles large paragraph insertions without a stack
  overflow, and bounds total document and merge work, returning conflicts when the allowance runs out.

- Security and reliability fixes from the post-`1572d9d` audit: account actions re-check that the
  caller is still a Site Administrator after waiting on a lock, and role changes re-check the
  caller's current roles the same way; a failed check for an earlier draft
  no longer lets the editor overwrite that draft; the draft warning on delete can no longer leave Save
  stuck; and the restore drill accepts a backup of a new installation with no lesson plans yet.

- Drafts: the editor's buttons are now _Save as new version_, _Save as draft_ and _Discard changes_.
  _Save as draft_ keeps changes privately without a new version, confirms they are saved, and closes
  the editor; _Discard changes_ (formerly Cancel) now really deletes the draft after asking. Edit
  reads _Continue editing_ when you have a draft. The **Manage** tab lists _Your Drafts_ with their
  kept-until date (30 days), _Continue editing_ and _Discard_. Deleting a version warns when it would
  discard someone's draft (a count only, shown to people who may delete it). "Draft" now means this
  private, unnumbered work; numbered saves stay "versions". No migration. SPEC §5 "Drafts";
  DECISIONS 2026-10-17.
- The editor's button row wraps instead of running off the screen on a 1280px laptop.
- The browser test suite passes again (90/90): its sign-in pre-dismisses the Welcome dialog, which a
  new test still covers, and the subject/grade tests drive the new checkbox grid.
- Combine versions, phase 2: the engine that works out what combining two versions produces, and a
  read-only preview endpoint (`GET /api/lesson-bundle-versions/:id/combine-preview?with=:id`). No
  screen yet; nothing is written. SPEC §6.

## v0.97 (2026-10-16)

- Backup recovery guidance for Site Administrators is clearer: Manage reports backup status only, and
  the Guide explains the manual backup and listing commands and when recovery needs ARES (#396). The
  redundant editing-access help link is removed from the lesson toolbar (#392).

## v0.96 (2026-10-12)

- Retire the completed one-off v0.95 publication job; future releases use the normal tag publisher.

- Subject/grade forms and the upload chooser fit narrow phone screens, while preserving the compact
  desktop form layout and dropdown width limits. Forum lesson references use the same phone tap areas
  as Messages.

- Manage distinguishes deleting a plan and all its versions from deleting individual non-Official
  versions. The existing recovery panel is named Set an Official version and comes last;
  System puts Features before Installation status.
  Subjects and grades replaces Curriculum, and upload instructions explain the required setup.
- Saved-version choices explicitly say "Add reference" with the shared blue outline style; dates
  and authors sit beneath the buttons to keep them compact on phones.
- Login and the Guide footer show the installed application version automatically. Unlabelled production builds explicitly
  report that their version is unavailable.

## v0.95 (2026-10-12)

- Messages and Discussions share version-reference display and batched lookups. Messages retain the
  referenced version's label after deletion, including in replies, and offer Compare changes while
  both versions exist. Whole-lesson links remain supported. The database migration labels surviving
  references; references already lost before upgrading cannot be recovered. Invalid version handoffs
  are explained when composing instead of silently becoming whole-lesson links.
- Discussion topics and replies wait for a lesson version to be selected or the reference picker to
  be explicitly cancelled, preventing a slow version lookup from silently dropping the lesson link.

- Release images build on native amd64 and ARM runners. The deployment bundle verifies that its
  pinned app and migration image digests support both architectures.

## v0.94 (2026-10-12)

### Upgrade note for nginx deployments

Set `proxy_read_timeout 300s;` to allow large first-time ZIP imports to finish. The default 60-second
timeout can return a 504 while the import continues; re-uploading unchanged files safely skips them.
Allow request bodies of at least `201m` with `client_max_body_size`; an existing `252m` limit is sufficient.
These are reverse-proxy settings for installations using nginx. See [OPS.md](OPS.md).

### Discussions

- **Discuss** brings teachers together around lesson-plan changes, questions and improvements. Topics
  show latest activity, chronological replies, title-only search, saved-version references, and a blue
  dot for unread posts in discussions you participate in. **Discuss this version** and **Post about
  these changes** attach the version automatically. Existing app accounts and permissions apply.
- Discussions are **on by default**. Site Administrators can switch them off in **Manage → System →
  Features**, with a password-confirmed Save. Discussions are kept while off; administrators retain a
  moderation-only view through **Moderate discussions** beside the switch.
- Administrators can pin a suggested welcome topic explaining how to share lesson improvements and
  ask questions. They can redact titles or posts and delete entire threads, each after confirmation.
  Redaction cannot be undone; existing backups keep the text until they age out.
- The in-app Guide follows the forum switch; the complete `USER_GUIDE.md` includes the new workflows.
- Messages and Discussions share form fields, page headers and presentation styles. Compose panels
  use the same soft grey background; the opening discussion post remains grey and replies white.
  Unread topic rows retain their blue border, and field hints remain separate from accessible names.
- Ordinary soft navigations check the forum switch and unread state without repeating the whole page
  render. Back and Forward refresh cached pages so lesson actions and moderated posts stay current.

### ZIP lesson-plan uploads

Site Administrators can upload ZIP archives of ARES JSON lesson plans, including nested folders.
Valid files import even when neighbours are malformed; the report lists imports, rejections with
reasons and skipped files. Unchanged files are skipped when re-uploading a corrected archive;
changed content for existing sub-strands becomes a Not Official major revision.
The developer CLI retains its all-or-nothing batch behavior. Archives stay in memory; input count
and compressed/expanded sizes are bounded.
ZIP limits accommodate a measured full ARES export, while counting actual central-directory records
even when names repeat or an archive understates its entry count.

### Saved-version links

- Lesson and comparison pages explain when an explicitly requested version is unavailable instead
  of silently displaying another version. Older Messages links whose version relationship was
  cleared on deletion still need a separate fix.

## v0.93 (2026-10-09)

### Documents

- **Tables in lesson-plan columns are readable.** A Markdown table in one of the four lesson-framework columns
  (learner experience, teacher moves, sensemaking, formative assessment) now prints full-width in a row of its
  own under that phase, with "(table below)" left in the column, instead of squeezed into it. A single `|x| = 3`
  line is now ordinary text, not a one-row table. Known gap: a one-line, header-only table (Quadratic
  Equations, two places) prints literally. All cached documents are regenerated (render version 9). Upstream
  generator `f83db61` (Mark Knittel). See DECISIONS 2026-10-08.

### Next.js security update

- Next.js and its matching ESLint configuration move from 16.3.6 to 16.4.0, the upstream fix for six advisories
  affecting 16.0.0–16.3.7 (SSG/ISR cache poisoning and cross-user content substitution, Draft Mode content
  leaking through a `use cache` fill, image-optimisation SSRF, and two information disclosures). 16.4.0 is
  within Payload 3.90.2's supported range; no override was needed. No schema migration. See DECISIONS 2026-10-08.
- Turns off production minification (`experimental.turbopackMinify: false`) because Next.js 16.4.0's minifier
  leaves Payload's error classes unnamed, which made server messages such as "N lesson plan(s) still use this
  subject grade" reach the Manage page as "An unknown error occurred.". Cost: larger JavaScript bundles (client
  ~0.8 → ~1.5 MB gzipped). A wire-level test now checks the built app returns the real messages. Remove the
  setting when Next.js or Payload fixes the naming.

## v0.92 (2026-10-07)

### Documents

- **Tables render in more places.** A Markdown table in a Final Explanation's _instructions_, a lesson's
  overview, or any of the four lesson-framework columns now prints as a real table instead of raw `| a | b |`
  text. Five assessments (Chemicals of Life, Acids and Bases, Statistics I, Linear Motion, Properties of
  Waves) were affected; they are corrected on the next export. Where such a field also contains a web
  address, the address stays visible but is not clickable. Prompts are also kept with their answer box at
  a page break. All cached documents are regenerated (render version 8). Upstream generator `b3743ff`
  (Mark Knittel). See DECISIONS 2026-10-07 (the `b3743ff` entry).

## v0.91 (2026-10-07)

> `v0.90` was tagged on 2026-10-06 but never published (its image build hung and no release bundle was
> built), so its changes are included here. Install from `v0.91`.

### Ingest

- Accept ARES lesson plans whose `video`/`reading` resource slots are `null` ("no suitable resource
  found"). These uploaded as an HTTP 500 and blocked over half of the current Grade 10/11 files. The
  null is stored as an empty group and restored on export; uploaded resources are otherwise validated
  exactly as before, and populated resources are unchanged. See DECISIONS 2026-10-05.

### Documents

- **Student document and teacher key.** The Final Explanation is now two documents from the same data: the
  student version has blank answer space and **no exemplar answers**; a new **Teacher key — not for students**
  has the exemplars. Previously the single "Student Assessment Document" printed the answers. The key follows
  existing read access and travels with Download all and Email all. Existing downloads of the Final explanation
  change content (answers removed).
- Every document now carries the CC BY-NC 4.0 attribution block (once after the overview or at the end) and a
  short footer after every lesson, rendered by the upstream generator. Final Explanation tables render as tables.
  A resource slot with no match prints "No closely matching video/reading in the ARES library" with its search
  link and search terms. Printed page counts change. See DECISIONS 2026-10-07.

### Dependencies

- Clear the production audit gate, which began failing on newly published advisories in `undici`,
  `fast-uri`, `nodemailer`, `braces` and `source-map-js`. Moves five overrides (`undici`, `fast-uri`,
  `nodemailer` to 10.x, `sass` to 1.79.6, which also removes the unpatchable `braces` chain, and
  `source-map-js`). See DECISIONS 2026-10-05.
- Bump `sharp` to 0.35.5 (`@img/sharp-libvips` 1.3.4, libvips 8.18.7) for a new high advisory in its librsvg component, which
  had turned `audit:prod` red on `main`. See DECISIONS 2026-10-07.

## v0.89 (2026-09-25)

### Teacher guide

- Replace the flat guide with a role-aware tutorial organized around common teacher and administrator
  tasks. Overview text stays visible to everyone; walkthroughs appear when the reader has the
  relevant access.
- Keep the guide text-first and use simpler language for Kenyan teachers. The complete offline
  reference remains in `USER_GUIDE.md`.

### Node 24 maintenance

- Update `@types/node` to match the supported Node 24 runtime and refresh its lockfile dependency.
- Move GitHub Actions to Node-24-native pinned releases and Ubuntu 24.04, avoiding unplanned runner
  changes.

### GitHub Actions runtime maintenance

- Release publishing moves to the Node-24-native major releases of Docker's QEMU, Buildx, registry
  login, and build/push actions, pinned to immutable commit SHAs.
- CI checkout is pinned to the same immutable Node-24-native Checkout v6 commit already proven by
  release publishing.
- CI and release jobs explicitly use Ubuntu 24.04 instead of inheriting GitHub's scheduled
  `ubuntu-latest` move to Ubuntu 26.04. This changes no application dependency, container base image,
  release bundle, or deployment procedure.

## v0.88 (2026-09-23)

### Conservative patch dependency maintenance

- Runtime utilities move within their current release lines: Acorn 8.16.0 to 8.18.0, DOMPurify
  3.4.14 to 3.4.16, JSZip 3.10.1 to 3.10.2, and Mammoth 1.12.1 to 1.12.3.
- Test and build tooling receives patch-only updates: Testing Library DOM 10.4.2, Testing Library
  React 16.3.3, PostCSS 8.5.28, Prettier 3.9.9, and tsx 4.23.15. The forced PostCSS version stays
  aligned with the direct development dependency while its Nano ID security override remains pinned.
- React, Sass, Payload, Next.js, Drizzle ORM, the ARES document generator, and application behavior
  are unchanged in this maintenance set. Drizzle 0.45.3 is deliberately deferred because Payload
  3.90.2 uses 0.45.2 across its typed database boundary.

### Payload 3.90.2 maintenance

- Payload and all directly installed first-party Payload packages move together from 3.90.1 to
  3.90.2. The patch includes admin URL, auth redirect, route-matching, restore-view, and Next-wrapper
  corrections, so the existing browser and routing gates remain part of acceptance.
- Regenerating Payload types and the admin import map produces no changes, and the release adds no
  schema migration.
- No unrelated application, document-generation, React, or test-tooling dependency is refreshed in
  this change.

## v0.87 (2026-09-23)

### Next.js ImageResponse security patch

- Next.js and its matching ESLint configuration move from 16.3.5 to 16.3.6, the upstream fix for
  critical advisory GHSA-vcvr-r3jv-pc5j (`next/og` `ImageResponse` remote code execution).
- Lesson3 has no direct `next/og` or `ImageResponse` use, but Next.js is the application framework and
  remains patched rather than relying on that narrower current usage as a permanent security boundary.
- No other dependency is refreshed in this change; routine framework, document, and tooling updates
  remain separately reviewable.

## v0.86 (2026-09-20)

### User guidance and phone layout corrections

- The in-app guide and standalone user guide now explain first-administrator setup, the absence of
  default credentials, account creation and verification without email, the value of a tested second
  Site Administrator, and what the backup-recovery status does and does not prove.
- The two donation links once again inherit the shared button layout, vertically centering their text.
- Manage → System facts stack their explanations and status values at phone width, preventing long
  backup-recovery text from being squeezed into an unreadable column.

## v0.85 (2026-09-19)

### Vendored generator license and grade labels

- The upstream `markknit/cbe-generation-system` repository is now MIT-licensed. Lesson3 preserves
  its upstream `2026 markknit` copyright and complete MIT text beside the three byte-verbatim vendored
  generator files.
- `NOTICE`, the README, external-dependency documentation, and vendor provenance now distinguish the
  two matching MIT grants without misattributing upstream code to Lesson3. Lesson-plan content rights
  remain a separate question.
- The minimal production image now ships both copyright and permission notices explicitly; a
  packaging check pins the copies and prevents the standalone build from silently dropping them.
- The vendored generator is re-pinned to upstream commit `a546ee3`. Final Explanation and Summary
  Table documents now use the required `META.grade` instead of labeling every grade as Grade 10;
  missing grade metadata fails explicitly rather than producing a plausible but incorrect document.
- Grade 10 output remains content-identical to the approved generator documents. The shared renderer
  cache identity advances to version 6 so existing non-Grade-10 DOCX, PDF, and HTML artifacts cannot
  hide the corrected labels.
- The DOCX fidelity gate now distinguishes the upstream oracle's 140 resource relationships from a
  later Lesson3 prose hyperlink. It proves those 140 against the oracle and all 141 against the
  current input, restoring meaningful 4/4 and 6/6 gates without rewriting the approved document.

### First-user bootstrap sends no verification email

- Payload's native first-register operation is now told not to send its otherwise automatic
  verification message. The operation already verifies and signs in the first Site Administrator,
  so the message was redundant and contradicted the no-email installation contract.
- The suppression is limited to Payload's trusted in-process first-register create. Ordinary public
  signup and other user-creation paths retain their existing verification-email behavior.
- The published `v0.85` online bundle was installed from scratch as an isolated deployment: checksum
  verification, image pulls, database initialization, the complete migration chain, health checks,
  first-user creation, credential login, authenticated admin access, and rejection of a second
  first-register request all passed. The app log contained no attempted verification-email send.
- Installer output, the README quick start, and the deployment runbook now state that no default
  credentials exist and give the technician the complete first-login, credential-recording, and
  second-administrator verification procedure.

## v0.84 (2026-09-19)

### Payload, Node, and Gotenberg security maintenance

- Payload and all first-party Payload packages move from 3.88.0 to 3.90.1 for the upstream critical
  security release. Generated types and a reversible migration add Payload's new nullable
  `users.reset_password_requested_at` auth field.
- Node 24 LTS moves from 24.19.0 to 24.21.0 in Docker, `.nvmrc`, and runtime policy. Gotenberg moves
  from 8.36.0 to 8.37.0 under new multi-architecture digest pins in both deployment paths.
- The migration passed empty-database, populated forward, rollback, and reapply checks. DOCX output
  reproduces the pre-upgrade Physics 4.1 baseline; representative Gotenberg 8.36/8.37 PDF renders keep
  the same page counts and geometry with no visible reflow.
- Local gates pass: unit 1127/1127, integration 236/236, HTTP 217/217, Chromium 51/51, contract 16/16,
  ingest 25/25, typecheck, lint, format, production build, deployment scripts, release bundle, and the
  high-severity production audit threshold. Full details are in
  [`DEPENDENCY-REVIEW-2026-09-19.md`](DEPENDENCY-REVIEW-2026-09-19.md).

### Trusted server-side user creates are no longer throttled

- Signup rate limiting now distinguishes trusted server-side user creation from anonymous
  self-registration, instead of treating every create without a signed-in user as a public signup.
  Open self-registration is throttled exactly as before.
- Initial setup is covered by the same rule, so the separate first-register exemption added on
  2026-09-18 is no longer needed and has been removed.
- The test-only signup headroom that existed to work around the old behaviour is gone.
- A production HTTP test proves request body, query, and header values named `overrideAccess` cannot
  forge the in-process trust signal or escape the signup cap.

### Complete no-email account operations and safer releases

- Site Administrators can reach the native user-create form from Manage → Users → Accounts, making the
  documented later-account workflow discoverable. Commissioning now calls for a tested second Site
  Administrator.
- A dry-run-first operator script can mint a one-hour password-reset link for an existing verified,
  enabled Site Administrator when no administrator can sign in and email is unavailable. It cannot
  create, promote, verify, or re-enable an account, and stores no bootstrap password in `.env`.
- Container publication no longer moves an independent `latest` alias from each matrix job. Immutable
  version tags and the checksummed, digest-pinned GitHub Release bundle are the supported release unit.
- The production dependency audit remains fail-closed but now runs after all behavioral suites, so an
  advisory-service outage cannot suppress integration, HTTP, and browser results.
- Deployment documentation now matches the installer's warning-only hostname resolution check and no
  longer states an unresolved font-redistribution question as settled law.

### Email-free first administrator setup

- A fresh local installation now turns `/login` into a one-time Site Administrator setup form. It
  uses Payload's transactional first-register operation, which verifies and signs in user #1 without
  requiring a working inbox or outbound mail.
- Ordinary signup is refused while the database is empty, closing the path that previously created an
  unverified Site Administrator who could not sign in. After initial setup, normal signup and email
  verification are unchanged.
- Concurrent setup requests are serialized at the database boundary: exactly one can create user #1;
  a request that loses the race receives 403 instead of an auto-verified second account.
- Payload's stock `/admin/create-first-user` URL redirects to the supported `/login` setup form, so
  installers cannot accidentally take a second, misleading bootstrap path.
- Initial setup is exempt from the signup rate limit while the installation has no accounts, so
  mistyping the setup form cannot lock a technician out of their own address for 24 hours on a box
  with no second administrator. The exemption closes permanently once setup succeeds.
- Installer output, the README, and the local/public deployment runbooks now identify the supported
  bootstrap path and state that it needs no SMTP server or reachable inbox.

## Unreleased — audit corrections (2026-09-12)

- Save locks native content and structural controls before taking its snapshot, through recovery
  preparation and navigation. Failed saves unlock without clearing unsaved work.
- The delayed entry-collapse timer respects the first user input, so it cannot close a lesson the
  teacher has already opened and started editing.
- Account unlock is explicitly Site-Administrator-only. Personal favorites are explicitly scoped to
  the current user, even for Site administrators; senders cannot create recipient read receipts.
- Bundle updates retain the original rollback files and backup evidence across retries, and record
  the new VERSION only after readiness. Release publishing resumes an existing draft.
- New prose links encode parenthesis delimiters; existing balanced-parenthesis URLs now become real
  document hyperlinks. Renderer cache identity advances so old artifacts do not hide the fix.
- Compatible security dependency pins and stale current-status documentation are refreshed; prose
  mapping parity and targeted save/auth/update/release regressions are added.

## Unreleased — editor panels, phone fixes, and Word by email

The version editor now opens compact on every visit. Payload gives a stored per-user preference
precedence over a field's `initCollapsed`, so a panel a teacher had once expanded reopened expanded
forever; three panels carried that defect. Each visit now starts collapsed while Show All, Collapse
All and individual toggles stay usable for the rest of the visit, and the jump chips open a panel
reliably even when it has not yet been rendered. The editor's control bar fits three rows instead of
four on a phone, an array's own name no longer renders smaller than the buttons that act on it, and
the summary table's driving question wraps instead of running off the edge.

Phone reading and sharing improved. Generated tables wrap instead of clipping unless they are genuinely
wide, page titles scale with the screen, the favourite control sits in a stable place at a readable
size, and the "Preparing document…" notice is legible. Share now offers **Email all — Word** and
**Email all — PDF**, mirroring the two download entries; emailing had silently sent Word only, though
the endpoint had always accepted either format. On a phone the Word _downloads_ are gone — reading and
printing are the PDF's job, and Word travels by email — while every larger screen, Windows tablets
included, is unchanged. Downloading a Word document no longer navigates the page it was requested from.

The editor also drops Payload's stock "Copy Field / Paste Field" menu from array headers — a
CMS-developer control that meant nothing to a teacher, and whose paste action replaced a whole array in
one click.

One reported defect is **not** fixed and is recorded in `docs/DECISIONS.md` 2026-08-29: after viewing a
generated Word document on a phone, the browser's Back button lands on the login page despite the
session still being valid.

## Unreleased — checksummed GitHub deployment bundles and maintenance updates

Lesson3 now has a local-server release path that does not build source on the destination. A version
tag on protected `main` builds AMD64 and ARM64 application and migration images in GitHub Actions,
publishes them to GHCR with provenance and SBOM attestations, and attaches a small checksummed
deployment bundle to the GitHub Release. The bundle pins the application images by tag and manifest
digest, generates independent installation secrets, migrates before starting the app, and requires an
encrypted pre-migration backup for normal updates. The README and deployment guide provide the
copyable `curl`, checksum, installation, verification, backup, update, and recovery procedure. PR
#301 passed the protected-main review and CI gate. No release has been published yet; the first tag
and a clean installation from the resulting GitHub assets remain.

The release refreshes PostgreSQL from the moving `16-alpine` tag to PostgreSQL 16.15 pinned by
multi-architecture digest and updates the local Gotenberg sidecar to a smaller, pinned 8.36.0
LibreOffice-only image. Application maintenance includes Payload 3.88.0, Next.js 16.3.2, React
19.2.8, GraphQL 16.14.2, TypeScript 5.9.3, the matching `eslint-config-next` 16.3.2, and compatible
patch-level helpers. TypeScript 5.9's
stricter Fetch types exposed two Node `Buffer` response assumptions; DOCX download and PDF preview
now make one bounded byte copy at the response boundary, with no generator or document-format change.

The full local gate passed: unit 999/999, PostgreSQL integration 224/224, production HTTP 200/200,
all 47 Chromium cases, contract 16/16, deployment-sidecar 8/8, backup/status 53/53, typecheck, lint,
formatting, production and release-image builds, empty-database migrations on PostgreSQL 16.15,
release-bundle validation, and the production audit threshold. The HTTP suite exercised real DOCX
and Gotenberg PDF bytes. Five known moderate findings remain in Payload's Drizzle/esbuild tooling
chain; there are no high or critical production-audit findings.

## 2026-08-25 — plan taxonomy is immutable, and the editor opens on the lessons (MERGED #297)

**A lesson plan's subject and grade are now fixed when it is uploaded** — for everyone, Site
Administrators and trusted Local API scripts included. Moving a plan changes who can reach it while
every immutable version still carries the ingest relationship, so it is categorisation and RBAC
identity rather than editable content. The remedy for a wrong value is to delete the plan and upload
it again; an exceptional in-place repair needs an explicit migration. That remedy is safe by
construction, not convention: ingest matches an existing plan on subject-grade AND substrand id
together, so a re-upload under a different grade creates a NEW plan and never tries to move one.

An earlier guard (#291) refused a move only when it would desync the Official-version pointer, so a
plan with no pointer stayed movable. The unusable relationship control is now hidden rather than shown
greyed, and the SubjectGrade delete guard stopped suggesting "move them to another subject grade" — an
affordance that no longer exists.

**The version editor also opens on the lesson content.** Administrator-only identity — the document
title, META and the sub-strand overview — moved into one collapsed panel, _Plan and sub-strand
details_. Teachers never saw META or the overview (a role condition already hid both); what they had
was a disabled title field, now gone. The panel is a Payload `collapsible`, which carries no name and
therefore no data key: the regenerated types show a key reorder and nothing else, so no migration and
no render-version bump. No generator field was deleted, renamed, derived or revalued.

## 2026-08-25 — edit recovery is in the Guide, and the changelog is caught up (MERGED #296; DEPLOYED)

`USER_GUIDE.md` and the in-app `/guide` now document edit recovery, which had no user-facing
explanation at all: the automatic backup and its notice, that the capture is per-user and never applied
automatically, that the panel lists only what differs from the saved version, the word-by-word
colours, the three named labels, and the stale-capture case where work can be read and copied but not
put back. Five new parity claims hold the two surfaces together.

This file had also drifted from 2026-08-15, leaving roughly seventy merged PRs out of the
delivered-product history. #223–#295 are now all recorded; the six backfilled entries are marked as
such and were reconstructed from the contemporaneous handoff blocks rather than from `git log`.

## 2026-08-25 — the restore preview shows every change it would make (MERGED #295; DEPLOYED)

The unsaved-changes panel could hide the one change that destroys work. A recovered capture writes a
captured empty value **through**, clearing the field — but the panel dropped empty values before
comparing, so it could say "Nothing in these changes differs from the saved version" and then delete a
paragraph. Cleared fields are now listed, and each listed change is shown word by word using the same
red/green vocabulary as version compare.

A change the diff engine cannot draw is now **named** rather than rendered as a blank row, and the
three statements are distinguished because they mean different things: _Emptied_ where the field would
be cleared, _Paragraph breaks changed_ where only the line breaks moved (real — `\n` is a paragraph in
the editor's grammar, and the generated document changes), and _Spacing only_ where nothing visible
differs. Dialog buttons also joined the app's button system by construction: the shared `Modal` emits
its own scope class, replacing a per-button opt-in that had been silently forgotten twice.

⚑ **The lesson, recorded because it repeated three times in one feature.** Each defect was a convenient
signal mistaken for the thing it resembled — truthiness for "will this be applied", annotation-presence
for "did anything meaningful change", and the captured value alone for "what is this change". All three
read correctly right up until they didn't. **When a tool's output is used as evidence for a claim,
check that the tool is measuring the claim.** Five review rounds; the last three defects were found by
human review after the tests were already green. Reasoning: `docs/DECISIONS.md` 2026-08-23.

## 2026-08-23 — the editor stopped offering what it would not honour (MERGED #286–#294; DEPLOYED)

Eight product PRs and a handoff, deployed to the Rock at `7193160`. The through-line is the editor
promising things it could not deliver.

- **The editor no longer offers edits the system drops (#291).** A teacher could change a biology
  lesson plan's subject to chemistry, or its grade, in a form that would then reject the write.
  Closed the invariant hole (it was reachable by simply omitting `officialVersion` from the payload)
  and hid three fields that are stored faithfully but editable by nobody. SPEC §5 gained a tier for
  that category.
- **The unsaved-changes dialog shows the change, not the document (#292, #293).** It had been listing
  the entire lesson plan, because a capture is a full snapshot; it now lists only fields that differ
  and shows each one as a word-level red/green diff, reusing the version-compare engine.
- **Dialogs look like the app (#289, #290, #287, #288).** The shared `Modal` is portalled to
  `document.body` — a `transform` on Payload's document-controls wrapper had been trapping
  `position: fixed`, laying every control-bar dialog out inside a ~235px strip below 1024px. The
  control bar also now names the version you are editing, and the recovery notice stopped rendering
  as a one-word-per-line vertical column.
- **Prettier across the repo, with a CI gate (#286)** so formatting cannot drift again.

No migrations. No generator or compare format-version change, so no export or comparison artifact was
invalidated.

> ⚑ **The six entries below were BACKFILLED on 2026-08-25**, covering #223–#285. This file had gone
> unmaintained from 2026-08-15, and the gap was flagged rather than quietly filled until an operator
> asked for it. They are reconstructed from the **contemporaneous handoff blocks** in
> `docs/NEXT-SESSION.md` — written at the time, not from `git log` archaeology — so they are shorter
> and less specific than an entry written at ship time. Where a detail was not in the record it was
> left out rather than guessed. Treat `docs/DECISIONS.md` and the handoffs as authoritative for this
> window; the lesson is in the entry for 2026-08-25.

## 2026-08-23 — compare finds the change (MERGED #284; DEPLOYED)

Version compare already coloured removals red and additions green, but on a forty-page bundle a
two-word edit was unfindable and the page could not say how much had changed. It now splits both
versions into the generator's own logical areas — a lesson's Section A–E tables, the sub-strand
overview, the differentiation table, and the corresponding areas of the Final Explanation and Summary
Table — pairs them by key, and renders each pair as one row. It opens on a **Changes only** view with a
count of the changed areas and a clickable index.

Three properties a later change must not undo, each pinned by a test: the split happens **before**
diffing (HtmlDiff rewrites the markup it annotates, so no header pattern matches its output);
`changed` comes from comparing **source HTML**, never from counting annotations (a paragraph split
emits none); and the diff cache is versioned independently of the render cache. Reasoning:
`docs/DECISIONS.md` 2026-08-23.

## 2026-08-22 — backups are proven recoverable, not just configured (MERGED #271–#283; DEPLOYED)

The backup story moved from "a script exists" to "a restore has been done and the app can say so".
Manage → System reports **verified** backup status read from a status file the backup script writes,
with compose as the only thing joining the two paths — a rename in either would have reported
"Unknown" forever, so a parity test now pins the app's read path to the script's write path.

`scripts/backup-db.sh` gained a **second age recipient**, so a school running offline can recover
without ARES holding the only key. The restore drill was run end to end and passed — and the drill's
own verification was found unable to fail, which was fixed first, because a green check that cannot go
red is worse than no check.

Also in this window: the project's code was licensed **MIT**, with a `NOTICE` for the parts MIT cannot
cover (the vendored ARES generator, and Gotenberg's own terms); link insertion arrived in the editor;
and the Guide was corrected to say that a teacher on an installation with no email is not locked out —
a Site administrator can create a reset link and hand it over directly.

## 2026-08-21 — the System panel, and two things that were not true (MERGED #260–#270; DEPLOYED)

Manage gained a **System** panel: the global facts about a deployment — version, database, backup
status, feature switches — in one place a Site administrator can read without shell access.

Two corrections matter more than the feature. **The Save endpoint became the sole writer of
system-settings** (#268): other paths could reach that document, which made a settings write an
unaudited side channel. And the vocabulary was fixed once, properly (#269): **there is no Editor user
type.** There are three user types — Teacher, Subject-grade administrator, Site administrator — and a
teacher who can edit holds _editing access_, a per-subject-grade capability, not a fourth account
class. The user-facing surface was cleaned and is now guarded; the stored identifiers (`'editor'`,
`isEditorFor`, the `assign-editor` route) deliberately keep their names, because renaming a stored enum
and a URL buys nothing.

## 2026-08-20 — a Subject Administrator may hand over, not take away (MERGED #258, #259; DEPLOYED)

**D6a is asymmetric, and deliberately so.** A Subject-grade administrator may hand administration to
somebody who _already_ holds editing access in that subject-grade — which, given the one-per-subject
-grade limit and the auto-demote cascade, demotes the actor in the same transaction — and may **not**
remove an administrator, their own row included. Vacating is Site-Admin-only, and a Site administrator
is the only route back.

Enforced server-side in `enforceAssignmentScope`, covering the generic `PATCH /api/users/:id` and not
only the dedicated routes. Forward-only: grants written under the previous symmetric behaviour stay
valid. Assignment rows now carry system-written `grantedBy`/`grantedAt`, so an irreversible handover
has an answer in the data — a null means _unknown_, never _nobody_. ⚑ Do not "restore" the symmetric
rule on the strength of an older comment: SPEC §8 is canonical and `docs/DECISIONS.md` 2026-08-20 has
the reasoning.

## 2026-08-17 — the Manage redesign, in five parts (MERGED #239–#246; DEPLOYED)

Manage became an accordion of focused panels instead of one long page: the shell (#239), a lazily
loaded **Users** panel (#241), **Subjects** and **Subject grades** (#244), and **Roles & Access**
(#245), which is where editing access is granted and revoked.

Alongside it, three account controls a Site administrator previously had no UI for (#240): **disable
sign-in** for an account without deleting it, a **last-administrator guard** so the final Site
administrator cannot lock everyone out, and **admin-generated reset links** for installations with no
outbound email. Roles & Access also shows email addresses to Subject administrators — a deliberate,
narrow carve-out from the usual rule (SPEC §8, amended 2026-08-02), because an administrator has to
tell two identical display names apart before granting access.

## 2026-08-15 — a field-split hole, three request ceilings, and the deps wrapper (MERGED #223–#238; DEPLOYED)

**The security fix is the reason this entry exists.** Field-level permissions kept a teacher with
editing access out of admin-only _fields_, but not out of whole content _groups_: a crafted write could
delete an entire group past the field split (#227). Closed, with wire-level tests.

Also: request bodies gained ceilings that are read from one place and pinned against drift (#226,
#229), so a large payload is refused rather than parsed. Infrastructure faults stopped being laundered
into domain answers (#232) — a failing database read had been surfacing as "not found", which is the
same class of lie as a green check that cannot fail.

And the tooling: `scripts/in-deps.sh` became the one place that knows how to run a command in the
pinned dependency container (#230, #233), replacing a `docker run` incantation hand-copied into CI,
three docs and two scripts — each copy carrying traps, including the cwd trap AGENTS.md calls "the
trap that destroyed a working day".

## 2026-08-15 — public discovery, phase 1 (MERGED #216/#217/#219/#220; DEPLOYED)

The boundary and the data model for an optional public lesson library. **Nothing is public yet:**
`PUBLIC_LIBRARY_ENABLED` is unset, every existing plan backfilled to `private`, and the anonymous
resolver has no route consuming it. What shipped is the part that has to be right before a surface
exists at all.

`PUBLIC_LIBRARY_ENABLED=1` decides whether a deployment serves a public library. Off — the default,
and what every offline school installation runs — means absent: no Explore action on `/login`, and 404
from every public route, enforced server-side. Only the literal string `1` enables it, because `false`
and `0` are truthy strings in JS and a loose check would publish a school's corpus on a typo. Setting
it without `SERVER_URL` refuses to boot, since share cards and the printed footer need an absolute
base and degrade silently on exactly the pages built to travel.

Lesson plans gained `visibility` (private/unlisted/listed) and a unique `publicSlug`, Site-Admin-only.
Publication and Official stay independent in both directions: approving a version never publishes it,
and a published plan is served only at its current Official version — so an editor's retained working
copy cannot reach the public even though any authenticated user may read it. That is why the public
path is a narrow resolver rather than relaxed collection access: "Official only" cannot be expressed
as a permission, because Official is a trust marker. A slug is frozen once published, which makes a
forwarded link permanent by construction and removes any need for a redirect table.

Also fixed, as a prerequisite: the Official-pointer delete guard could decide from a stale read. A
plain `SELECT` under READ COMMITTED does not block on an uncommitted `UPDATE`, so a version could be
deleted while a promotion of that same version was in flight, and `ON DELETE SET NULL` then nulled the
pointer — destroying an approved snapshot and dropping the plan out of the library.

Verified in production 2026-08-15: `/` → 307, `/login` → 200 with no console errors, `/explore` → 404,
and both content collections 403 to anonymous callers. Reasoning: `docs/DECISIONS.md` 2026-08-14.

## 2026-08-15 — three row locks could silently hold nothing (MERGED #221; DEPLOYED)

`ingest`, `hooks/userRoles` and `endpoints/userAssignments` each hand-rolled a `SELECT … FOR UPDATE`
and each fell back to the connection pool when the transaction session could not be resolved. A row
lock on a pooled connection is released the instant the statement returns, so all three could hold
nothing while their callers proceeded believing a read-then-write was serialised. Replaced by one
`lockRows` helper that fails closed, locks the whole set in a single round trip, and makes the
ascending-order deadlock guard universal. Two unit tests had asserted the pool fallback as correct
behaviour, one calling it a "harmless no-op lock"; both now assert the refusal.

Cleaned up in #224 (no product change, so no separate entry): the consolidation had moved the code
but left the explanation copied at four former call sites, so four comments — including `txDb.ts`'s
own header — described code the same commit deleted. `lockLessonPlan` was inlined and its 46-line
race narrative moved to the call site, on the reasoning that the person most likely to delete the
lock is the one reading that line. `docs/DECISIONS.md` 2026-08-15 records what was deferred, and
proves that "≤1 Subject Admin per subject-grade" cannot be expressed as a Postgres constraint.

## 2026-08-15 — local development runs in the pinned container (MERGED #222)

`.claude/launch.json` had been unable to start since the Node 24 migration: `devEngines` rejects every
npm invocation on a host whose Node major isn't 24, and `npm ci` — the only way to populate
`node_modules` and bypass npm — is blocked by the same gate. `scripts/dev-server.sh` and
`scripts/dev-seed.sh` run in the `lesson3-deps` image instead, so both work on any host with Docker.
The seed step had the identical breakage and is fixed too; it joins the Postgres container's network
namespace so the seed script's loopback guard is satisfied honestly rather than argued past.

## 2026-08-12 — Node 24 Docker migration (MERGED #214; DEPLOYED)

Moved every shipped/tested Docker stage and both `.nvmrc` files from Node 22.23.2 to Node 24.19.0.
Local npm rejects non-24 majors but accepts supported 24.x patches; the unused Volta pin is gone.
The ARM64 Alpine production image now explicitly traces sharp's libvips shared library and proves a
real one-pixel render during the final image build, preventing a build-green/runtime-dead image.

Verification on native ARM64: the full production and Chromium images build; the migrated standalone
app starts; and the exact pushed commit also builds and renders through sharp on the Rock 5B itself.
The complete migration chain applies to a fresh database; 558 unit, 158 integration, 132 HTTP/authz,
and 25 browser tests pass; and both DOCX fidelity gates remain byte/content green. Two latent E2E
false-greens exposed by the new runtime were corrected: an intermediate-state race and fixture emails
that exhausted their own real signup quota. Merged onto `main` after a real amd64 GitHub Actions run
(the one architecture native ARM64 verification couldn't cover) went green in 11 minutes. See
`docs/DECISIONS.md` 2026-08-12 for the CI-trigger issue hit while landing this — the original PR
never got a CI run after being retargeted onto `main` and had to be replayed onto a fresh branch.

## 2026-08-12 — full audit remediation (MERGED #210; DEPLOYED)

Closed out a full external code audit (security, concurrency, resource-cleanup, and performance
findings across ~31k lines). Security: the Payload boot guard now fails closed on any DB error except
the expected pre-schema condition; the first-user-to-Site-Admin race is closed with a transaction-
scoped Postgres advisory lock; DOMPurify bumped to 3.4.13 with the render-cache version bumped to
match. Data integrity: `SubjectGrade` partial updates (PATCH with only one of `subject`/`grade`) no
longer skip the duplicate check or drop the other field, with real concurrent-write integration
coverage; cached JSON (preview/diff/export) is now schema-validated instead of trusted via unchecked
casts. Concurrency/resources: export-job dedup is DB-enforced via a partial unique index instead of a
racy application-level scan; failed artifact cache writes no longer leak temp files. Performance: the
catalogue's full-corpus version scan became a single `GROUP BY`; curriculum grouping's O(N²) lookup
became a map. Cleanup: `node_modules` had 265 Finder-style duplicate directories from the
Documents→Developer move, breaking `tsc`; ESLint now enforces zero warnings (was 100).

## 2026-08-09 — edit recovery, cleanup round 2 (MERGED #207; DEPLOYED)

Two real defects in code that was already live, found in a four-angle review pass. **The capture
request's deadline stopped at the response headers** — `fetch` resolves as soon as headers arrive, so a
stalled response body was unbounded, holding the single-flight guard forever and blocking the user's
save. **Two of the four recovery requests (`start`, `discard`) had no deadline at all** — `start` is the
worse one: if it never settles the debounce never schedules a capture, so the session silently takes no
backups while the indicator sits on "starting".

Also fixed: blur and visibilitychange were re-sending content the server already had on every alt-tab
(only the pre-expiry flush had the `isSafe()` short-circuit), and the restore prompt was rebuilding the
whole ~600 KB document on every render while open, including the renders the restore itself causes.

Deployed the same day, alongside #196 (an unrelated stale chore, rebased in) and #206 (documentation).
No migration. Verified: app healthy, and the read-only edit-recovery cascade probe green on the
redeployed image.

## 2026-08-08 — edit recovery deployed to production

PR 1 (server, #198) and PR 2 (client, #204) went live together, along with #205 (Payload 3.87.1 +
scoped nanoid pins, clearing three HIGH advisories). Verified: pre-migration snapshot taken, migration
ran clean, app healthy, `edit_recovery` table and cascade queries confirmed against real rows, and an
operator typed into the largest plan in the corpus (13 lessons, the one that used to 500 on a single
keystroke) and saw the indicator confirm the backup instead of a server error.

## 2026-08-07 — large lesson plans became editable again (MERGED #204)

⚑ **A pre-existing defect, unrelated to edit recovery**, found while spiking the restore path. Typing
one character into a large plan 500'd: Payload posts the whole form state through a Next.js Server
Action, whose default ceiling is 1 MiB, and the largest plan in the corpus produces ~1.5 MB. Saving
was never affected. What failed was Payload's own form-state sync, so field validation and conditional
logic silently stopped updating while the teacher typed — invisible without the console open.

Verified as an A/B on the plan the original measurement used: default → `500 POST`; with the raised
limit → no server errors. The value is derived from the document ceiling the save path already
accepts, so a document this system will store cannot become one it refuses to edit; a unit test pins
that relationship. Reasoning: `app/src/lib/serverActionBodyLimit.ts`.

## 2026-08-07 — edit recovery, PR 2: the client half (MERGED #204; deployed 2026-08-08)

On `feat/edit-recovery-client-capture`. ⚑ **Carries NO migration** — PR 1's is the only one this
feature needs — so its deploy is an ordinary app deploy. Unlike PR 1 this one IS user-visible.

**What a teacher gets.** Unsaved prose is captured while they type (debounced, plus on blur and ahead
of session expiry), with an indicator beside Save that says so — including when it has FAILED, because
a promise you cannot verify is worth nothing. Coming back to a plan with unsaved work from an earlier
session offers it back: shown in full, attributed to the lesson it came from, and applied only if they
press Restore. A capture whose source has moved since, or whose field shape has changed, is offered to
read and copy but never applied — its row ids may no longer mean what they meant.

**And the screen now clears at session expiry**, which it did not before: an idle tab used to leave the
previous teacher's document on a shared school machine with a dead session. It clears only when every
open editor confirms its unsaved work is stored; anything unproven leaves the work legible, because
the text on screen is then the last copy.

**Status:** merged, deploy pending. Verified on the merge commit — 545 unit tests across 63 files,
156/156 integration, 132/132 wire, 11/11 browser cases, `tsc` and ESLint clean, `audit:prod` green. Per-case acceptance status is
`docs/DESIGN-working-drafts.md` §7 — cases 1, 2, 3 and 11 are unclaimed there, with reasons.

⚑ **One finding is wider than this PR and is NOT fixed:** the editor's "view mode" does not make prose
fields read-only, because Payload's `useField()` ignores `useForm().disabled`. Nothing here depends on
it, but do not believe "the form is locked" elsewhere. DECISIONS 2026-08-07 (i).

## 2026-08-06 — edit recovery, PR 1: the server half (MERGED)

Merged from `feat/edit-recovery-server` (squash). ⚑ **Carries a migration** — a deploy must run
`migrate`, unlike the recent docs-only batches.

⚑ **UI-inert until PR 2 (client) ships — which is NOT runtime-inert.** No client sends a recovery
token, so every save takes the no-token path and retires nothing, no capture is ever started, and
nothing a user can reach changed on merge. But the server half is live: the six recovery endpoints are
mounted, the expiry task is scheduled, and the version-delete and user-delete hooks now query
`edit_recovery` on every delete. That is the optional-token contract doing its job — the server landed
without a flag day — and it is also why the migration is mandatory rather than merely tidy.

**DEPLOYED AND VERIFIED ON THE ROCK (2026-08-07).** Migration applied; `edit_recovery` present with
its compound unique index; health unchanged; corpus intact at 85 plans; the expiry task enqueued
itself on schedule. The check that mattered — a real version deleted through Payload with a seeded
capture attached, confirming the cascade REMOVES rows rather than merely querying them — passed via
`scripts/verify-edit-recovery-cascade.ts`, added for exactly this purpose.

- **The `edit-recovery` collection** — closed on all four operations for every role including Site
  Admin, compound unique on `(user, sourceVersion)`, both parent cascades plus the transitive
  plan→version→recovery path. DB-proven.
- **The projection** — `projectCapture` / `applyCapture`, importing the prose whitelists from
  `hooks/fieldSplit` so the save boundary and the capture boundary cannot drift apart, plus
  `normaliseProseValue` for code units the jsonb column cannot carry (unpaired surrogates and U+0000 —
  either of which previously made `capture` throw instead of returning a result).
- **The fencing kernel, all four statements** — `start` (only insert/reactivate path, a total no-op on
  resume), `capture` (CAS UPDATE, never an insert), `retire` (one transition, four callers, three
  precondition shapes, with a real transaction-rollback test), `expireCaptures` (select + per-row CAS),
  and `expireEditRecoveryTask` carrying a schedule so it actually runs.
- **`src/lib/txDb.ts`** — the drizzle primitives extracted from the feature module, failing closed when
  a `transactionID` has no resolvable session.
- **SPEC amendment**: retirement advances the **revision**, not the generation. The normative text said
  "revision/generation", which would have double-advanced across a retire-then-reactivate cycle and
  contradicted matrix case 22.

- **The six operations across four URL paths**, the `recovery` rate-limit bucket, and the migration.
  (Design §2's table lists five rows because it bundles metadata and cleanup, and `/:id/recovery`
  carries POST, GET and DELETE; the wire-authz rule counts OPERATIONS.) The body guards live in
  `endpoints/recoveryParse.ts` rather than inline, so they are unit testable without a database or a
  served app — the same split, for the same reason, as `previewParse.ts`.
- **A raw-body ceiling before `req.json()`.** Rate limiting bounds how OFTEN an authenticated editor
  may post, not how large a single post may be, so an oversized `Content-Length` is refused before the
  body is materialised. It is deliberately not the kernel's 512 KB storage cap — see the
  `MAX_RECOVERY_BODY_BYTES` docblock for the sizing, and DECISIONS 2026-08-06 for why.
- **Regression coverage for four fixes that shipped without any**, each watched failing against a
  deliberately reverted fix before being kept: the malformed-`document` guard and the body ceiling
  (`tests/unit/recoveryParse.spec.ts`), tombstones absent from the admin metadata view and `bytes`
  banded against the real serialised size (`tests/int/editRecoveryMetadata.int.spec.ts`), and the
  rollback's statement order (`tests/unit/editRecoveryMigrationOrder.spec.ts`).
- **The admin `bytes` figure is documented as APPROXIMATE.** `octet_length(content::text)` is the
  right quantity where `pg_column_size` was the wrong one, but jsonb renders its text in Postgres's
  canonical form — a space after every `:` and `,` — so it is consistently a few percent above the
  compact `JSON.stringify` the 512 KB cap measures. The docblock said "the SAME quantity"; it no
  longer does.

- **Save-as-new retirement — the fourth and last `retire` caller.** `versionEdit.ts` now retires the
  caller's capture inside the save's own transaction, after the candidate is created and BEFORE the
  optional source delete (whose cascade would otherwise remove the row the precondition needs). The
  recovery token is a SEPARATE multipart field, never a key in the bundle, so admin raw-document
  editing cannot persist recovery metadata as lesson content. It is OPTIONAL — no token means the
  pre-existing save behaviour and no retirement, which is what lets the server land before the client
  — while a half-token is a 400 rather than a silent no-op. A retirement conflict is a 409 that is
  **never retried**, unlike a semver conflict: the token is fixed at request time, so a retry re-runs
  an identical, identically-failing precondition. (It would not destroy the newer capture — the CAS
  keeps refusing it. Retrying is pointless work, not a data-loss path.)

- **`audit:prod` unblocked without a dependency change.** The gate went red on a branch that does not
  touch the lockfile: GHSA-5p4m-2wfm-xmqj was newly published against `js-yaml` 4.0.0-4.3.0 and the
  `overrides` block pinned exactly 4.3.0. Bumped to the patched 4.3.1 — one line, three in the
  lockfile. The 5 remaining moderates (`esbuild` via `drizzle-kit`, no upstream fix, a dev-server
  issue in a tool the served app never runs) are why the gate is `--audit-level=high`. ⚑ Never
  `npm audit fix --force` here: it proposes downgrading Payload to 2.x.

⚑ **Per-case acceptance status lives in `docs/DESIGN-working-drafts.md` §7 and nowhere else** — a
suite total is not a case list. This entry deliberately quotes no case numbers: the first draft of it
declared that rule and then enumerated the cases in the next sentence, which is precisely the second
copy the rule exists to prevent.

## 2026-08-05 — env templates reconciled behind a test; edit recovery approved for build

Merged to `main` from `chore/env-template-parity` (squash). No deploy required — see below.

- **Both `.env.example` templates reconciled, and the sync made mechanical.** The root template — the
  file a Compose operator copies — declared **5 of the 58** variables the app reads. The consequential
  omission was `ARTIFACT_CACHE_DIR`: unset, the cache falls back to a path the non-root container cannot
  write, and every export job fails with `EACCES` while the client polls a `202` forever, so a fresh
  correctly-followed install was broken on arrival. `app/.env.example` was a verbatim copy of the Compose
  file, pointing host-local dev at `postgres:5432` and carrying Compose-only `POSTGRES_PASSWORD`. Both
  now exist for their own consumer, pinned by `tests/unit/envTemplateParity.spec.ts` (7 assertions,
  AST-based). This reverses the Codex #5 deferral of 2026-07-06 — the deferral is what produced the
  broken install.
- **A CI blocker fixed that this branch introduced and a cleanup review caught.** `test:unit` runs in a
  container mounting only `app/`, where the root template is invisible; the spec would have failed every
  CI run. CI now bind-mounts the root `.env.example` alone at `LESSON3_REPO_ROOT`, with `--network none`
  — an interim fix mounted the entire workspace, exposing `.git` and its persisted checkout token to the
  test container, and was replaced before merge.
- **`IdleLogout`'s docstring claimed a redirect that never happens.** `logOut()` performs no navigation
  (verified in installed `@payloadcms/ui` 3.85.1); the destroying path is Payload's own
  `forceLogOutTimeout`. That one false clause had already sent a reviewer to the wrong mechanism.
- **Edit recovery (formerly "working drafts") reconciled and APPROVED for implementation** — no code yet.
  Normative rules in `SPEC.md` §5/§13, implementation design and a 30-case acceptance matrix in
  `docs/DESIGN-working-drafts.md`, reasoning in `DECISIONS.md`. Five provisions of the July draft did not
  survive review against the code (top-level content keys, hard deletion, last-write-wins, a staleness
  check that cannot fire, and an unqualified durability promise). `draft` is now a **reserved word**
  (SPEC §13) — it already means an unofficial _saved version_, so the feature is "edit recovery".
  `AGENTS.md`'s native-nested-fields rule is narrowed to the content of record, admitting one documented
  JSON exception.

No product behaviour changed: documentation, two config templates, one new unit test, one CI mount, one
corrected docstring. Unit **394/394**; tsc clean; eslint 0 errors; prettier clean on all changed TS;
`git diff --check` clean.

## 2026-08-03 — two manifest/test inconsistencies from the Node bump

- **The `as never` cast was fixed on the reviewed line and left on its twin.** The previous pass
  normalised the UPDATE case and left an identical `toId(sg.subject as never)` in the CREATE case two
  functions away — the flagged line got fixed, the problem did not. Both now share one typed
  `fixtureSubjectId()` helper.
- **`package-lock.json` still recorded `engines.node: >=22.17.0`** while `package.json` said
  `>=22.23.2`. Harmless to `npm ci` and to production, but the committed manifests disagreed.
  Regenerated: a clean one-line change, no dependency churn, and `npm ci` verified from the new
  lockfile.

⚑ **Recorded as a follow-up, not done here: `toId` is typed too narrowly for how widely it is used.**
`toId(x as never)` appears ~30 times under `src/` because the helper accepts one relationship shape
(`number | SubjectGrade`) and is called on many (`Subject`, `LessonPlan`, `User`, …). Each cast
silences a genuine type mismatch. The real fix is to generalise the helper to `number | { id: number }`
— but it is a shared authz helper, so that belongs in its own change with its own review, not smuggled
in via a test.

tsc clean; unit **365/365**; int **5/5** on the taxonomy spec; lint 0 errors; `audit:prod` exit 0;
`npm ci` clean.

## 2026-08-03 — Node 22.23.2: the npm undici bump did not fix the runtime

⚑ **Correction to the previous entry, which overstated the severity.** It said "four new HIGH
advisories". The real split is **two high and four medium**: `undici` GHSA-4cwx-7wf7-3272 (high) plus
four medium `undici` advisories, and `fast-uri` GHSA-7p8r-x3mc-p8w7 (high). npm's audit summary counts
affected _packages_ with severity propagated up the dependency chain (`undici`, `fast-uri`, `ajv`,
`payload` → "4 high"), which is not an advisory count. The chosen patch versions were still correct.

⚑ **And the npm bump did not fix the path that matters.** `undici` ships twice: the npm package, and a
copy **embedded in Node** that backs global `fetch`. The Rock's container ran **Node 22.17.0 with
embedded undici 6.21.2**, and `src/generator/docxToPdf.ts` calls global `fetch` — so the npm bump to
7.29.0 left that call on 6.21.2, inside the `<6.28.0` advisory range. Fixed by moving every Node pin
**22.17.0 → 22.23.2** (`.nvmrc`, `app/.nvmrc`, `app/Dockerfile` base + e2e stages, `engines`, volta,
`AGENTS.md`); verified `node:22.23.2-alpine` embeds **undici 6.28.0**, and that the app image's base
stage reports it. 22.23.2 is the newest 22.x LTS and is itself a security release.

Exploitability here was limited — the call targets the trusted Gotenberg sidecar with no cookies,
retries or attacker-controlled origin — but "limited" is not "patched", and the fix is a pin bump.

**Tests made honest:**

- The rejected-update case asserted only `grade`. It now captures the whole row before and compares
  `grade`, `subject` **and** `displayName` after — `displayName` is rebuilt by `beforeChange`, which
  runs _after_ `beforeValidate`, so "the guard threw but the derived title already moved" is a shape
  worth excluding rather than assuming.
- `toId(sg.subject as never)` dropped the cast. `toId` is typed for a subject-_grade_ reference
  (`number | SubjectGrade`); this is a _subject_ reference (`number | Subject`) — structurally
  different, which is precisely what `as never` hid. Normalised inline, the same way the collection
  hook narrows that field, rather than widening a shared authz helper to suit a test.

## 2026-08-03 — the deploy check now compares the same thing on both sides

- **The "durable" deploy check was asymmetric.** It compared "newest commit touching `app/`" locally
  against "repository HEAD" on the Rock — different questions, so a docs-only merge the Rock pulls
  reports a **false mismatch**. Demonstrated on real history: #181 (app code) and #183 (docs only)
  share the app tree `bc97756…` while their SHAs differ. Now `git rev-parse HEAD:app` on both sides —
  a content hash of `app/`, symmetric by construction and immune to docs commits. (Note
  `git rev-parse --short HEAD -- app` does _not_ work: the pathspec is ignored.)
- **A test name that overclaimed is now true.** "still allows a legitimate move" only did a successful
  _create_ plus a rejected update — the guard could have been rejecting every update and it would have
  passed. It now performs a real update and checks `displayName` follows.
- **…and that exposed a hole:** deleting the guard's self-exclusion left even the strengthened test
  green, because a move to a _free_ grade finds no clash. The case it protects is **re-saving a row
  unchanged** (it collides with itself) — i.e. an operator pressing Save. Now covered, and it fails
  when the exclusion is removed.
- `docs/NEXT-SESSION.md` credited the duplicate-error fix to #186; it was #187.

tsc clean; unit **365/365**; int **5/5** on the taxonomy spec; lint 0 errors; sass compiles.

## 2026-08-03 — the duplicate-subject-grade error is readable, and the handoff stops naming a SHA

- **Creating a duplicate subject-grade said "Something went wrong."** The guard blocked correctly but
  threw a bare `Error`, which Payload returns as a generic 500 — so the one hook that exists to give an
  operator a readable message instead of an opaque constraint violation was itself opaque, for its whole
  life. Now an `APIError(…, 400)`: the form shows **"Grade 10 already exists for that subject."**
  Pinned by two integration cases asserting the status _and_ the string, since the guard's blocking
  behaviour is identical either way and no behavioural test could see the difference.
- **The reported "stale subject" on that form is still unreproduced** across three navigation paths and
  was not patched speculatively — but the above is the likely cause: a save that fails with no
  explanation, on a form that (correctly) keeps what you typed, reads as a value that is stuck.
- **`docs/NEXT-SESSION.md` no longer names a deployed SHA.** It had gone stale twice that way and was
  three deploys out of date; it now carries the one-line command that checks the real answer.

tsc clean; unit **365/365**; int **5/5** on the taxonomy spec; lint 0 errors; sass compiles.

## 2026-08-03 — CodeRabbit follow-up: pin the email predicate, reject a refactor that changed behaviour

CodeRabbit's review of #184 landed after that PR merged. Verdicts on all six findings:

- **Taken — the email predicate is now pinned per role.** `buildEditorGroups` gates on two independent
  conditions (build-groups-at-all, and select-the-email-column). Every role clearing the first clears
  the second today, so the "no email" branch was unreachable and untested; a widened gate would have
  made it live having never run. Verified by narrowing the predicate: three tests fail.
- **Taken — per-row accessible names** on Remove/Add (already shipped in #185).
- **Rejected with a demonstration — the single-pass `Map` refactor.** A `Map` keeps the last value for
  a duplicate key, and a same-subject-grade `subjectAdmin`+`editor` pair is reachable via the demote
  path (`access/index.ts:119` documents it). With rows ordered `[editor, subjectAdmin]` an editor
  silently vanishes from the list. The CPU it saves is ~0 (measured 2.0 ms at 60 × 300).
- **Rejected — "narrow the email to Site Admins only".** That is the operator's decision, in SPEC §8
  and CLAUDE.md. The finding's premise (`SPEC.md` "not present in this repo") was false.
- **Rejected — two stylelint findings.** Stylelint is not configured here: no config, no script, not in
  CI. Those are the bot's own defaults, not this project's gate.
- …but the `calc()` wrap it flagged **was** genuinely hard to read (prettier had split `(rows - 1)`
  right after the `-`). Re-wrapped, arithmetic unchanged, and prettier preserves the new form.

tsc clean; unit **365/365**; int **10/10** on the access spec; lint 0 errors; sass compiles.

## 2026-08-02 — audit fixes: the launch config is actually shipped, and the email boundary is tested

- **`.claude/launch.json` is now TRACKED.** The previous entry claimed to fix it; `.gitignore`
  excluded it, so a clean clone still could not follow `AGENTS.md`. The reason it was ignored — a
  machine-specific absolute path — is exactly what the fix removed, so the rule is gone.
  `docs/NEXT-SESSION.md` no longer describes the dead path either.
- **The email carve-out has a per-role integration test** (`tests/int/editorGroupsAccess.int.spec.ts`,
  9 cases, run against a real database). This required extracting the boundary: `buildEditorGroups`
  (`app/src/lib/editorGroups.ts`) now owns the role gate, the trusted query and the client projection
  as one unit — inside the React server component it was an emergent property of several conditions
  sharing one general-purpose `isAdmin`, and untestable. Covers: Teacher and Editor get nothing and
  trigger **no query at all**; Subject and Site Admin get addresses; a caller-scoped `users` read
  still strips other people's emails while showing self; the whole grantable roster is disclosed to a
  Subject Admin (pinned so SPEC §8 and the code cannot drift apart again).
- **The freshness token is required again.** `toWidgetUser` accepted `updatedAt?: unknown`, so an
  omitted value became the string `"undefined"` — a token that never matches, making the stale-page
  409 guard fail _open_. Now typed `string`.
- `EditorsGroup` was declared in two places (it type-checked, since the shapes matched); now declared
  once in `lib/` and re-exported.

tsc clean; unit **363/363**; int **9/9** for the new spec; lint 0 errors; sass compiles. Re-verified in
a browser after the extraction — rendering unchanged.

## 2026-08-02 — /simplify: the remove dialog identifies people too, and SPEC §8's bound is corrected

Four-angle cleanup pass over the density/email work. Two behaviour changes, one document correction:

- **The remove confirmation and its toasts now identify people the way the grant picker does.** The
  argument for showing addresses is that granting access is an authorization decision and a name is
  not an identifier — and revoking is the same decision, yet `Remove editing access for <name>?` read
  identically for two people sharing a display name. A shared `personLabel` now serves the picker, the
  confirmation and both toasts.
- **SPEC §8's bound was factually wrong and is corrected.** It said the carve-out reached only the
  administrator's own subject-grades. True of the current-editors list; false of the grant picker,
  which must list every grantable user — so a Subject Administrator sees every non-Site-Admin address.
  Inherent to a grant picker, but a materially wider exposure than the sentence implied.
- **The email carve-out is gated on a named `mayIdentifyGrantCandidates` predicate**, beside
  `emailReadAccess` in `access/index.ts`, instead of on the general-purpose `isAdmin` that also picks
  copy strings and the author column.
- **The mobile row override now wins on specificity, not source order** — it was `(0-1-0)` against
  `(0-1-0)` and worked only by sitting later in the file; hoisting it would have silently restored the
  full-width-Remove layout on phones.
- **The visual spec compiles the SCSS** (`sass`, already installed) instead of scanning it as text,
  retiring a bespoke comment-stripper and a guard that asserted on authoring syntax rather than the
  cascade. "Sass compiles" is now part of `test:unit`.
- Admin compact buttons gained the `min-width` the frontend has (#180's both-dimensions finding, lost
  on the port); a dead `font-size` outranked by `.muted` removed; `WidgetUser` moved into `lib/`.

Known and deliberately deferred: adding `email` grew the Manage RSC payload ~54% (measured 1.34 MB →
2.06 MB at 60 subject-grades × 300 users) because `addable` is materialized per group. Sending the
roster once with id lists measures 20× smaller and fixes pre-existing bloat — to be done with the
deferred roster-pagination work, not as a cleanup. ~40 KB at current scale.

tsc clean; unit **363/363**; lint 0 errors; sass compiles. Re-verified in a browser as Site Admin and
Subject Admin at 1280 and 390.

## 2026-08-02 — Manage gets denser, and Editing access shows who people are

Operator report: "the manage page has too much white space … once we have a lot of editors that will
be very unwieldy", plus "should probably show the entire email address".

- **The editors list is 40% shorter.** Each row was **71px** — 16px of padding either side of a 38px
  control, to show one name. Rows carrying a single line now use tighter padding, and Remove takes
  the button system's **compact** density. Measured: **71px → 43px** per editor.
- **The admin surface finally implements compact.** `--app-btn-compact-*` has existed since #169
  for "in-row furniture … where a page-level 38px control repeated six times per row would swamp the
  list", but only the frontend ever implemented it — which is exactly why this list had a 38px
  Remove on every row. Restated inside the ≤640px block so it still reaches 44px on a phone
  (verified 26px at 1280, 44px at 390): the #179 trap, on the surface that had not hit it yet.
- **Empty subject-grades cost one row, not four.** "No one has editing access." now shares the Add
  row instead of stacking above it: **104px → 70px** per empty group. With a full curriculum most
  groups are empty, so this is the shape that decides whether the section is scannable.
- **Each person's email is shown beside their name, and in the grant picker** — a name alone is a
  poor thing to grant editing access on, and two people can share one. Shown to **Subject
  Administrators as well as Site Administrators** for their own subject-grades: granting editing
  access is an authorization decision, so withholding the only identifier the system holds made the
  privacy rule safe at the cost of making the authorization act unsafe. Recorded as a **bounded
  SPEC §8 carve-out** — `emailReadAccess` is unchanged, so every other surface still withholds
  addresses. Editors and Teachers see no part of this section.
  - The **picker** matters more than the rows: the rows are where a mistake is noticed afterwards,
    the picker is where it is made. Pinned by a test asserting no two selectable options read alike.
  - At 390px the list had rendered a **full-width Remove under every name** (98px per editor, a
    destructive control with more weight than anything else on the page). One-line rows now stay
    horizontal: **98 → 61px**. Found by screenshot — the geometry table passed, because every
    control still met its 44px target.
- **`.claude/launch.json` fixed** (pre-existing): it pinned a `node@22` path that no longer exists on
  this Mac, so the one launch config `AGENTS.md` points developers at could not start. Now plain
  `npx next dev`, verified by starting it. Its claim that node 25 breaks `next dev` was false; that
  remains true only of the Payload CLI.
- **New tests:** `editorsWidget.spec.tsx` and `uploadBundles.spec.tsx` (the upload stale-results fix
  previously had only manual verification). Both confirmed to fail against the defects they describe.

Verified in a browser as **both** roles: a Subject Administrator's page source contains zero other
users' addresses (RSC payload included), only their own. Editing-access section 490px, page
4509 → 4165px. tsc clean; unit 351/351; lint 0 errors.

## 2026-08-02 — Manage's controls all become standard buttons

Operator report: "Delete selected" was not a standard button, nor was Upload — "review all buttons
like that and make them consistent." An audit of every control on Manage found **six** outside the
system, all rendering at 29.08px / 16px / 3px against the system's 38px / 15px / 6px, plus four
unstyled `<select>`s at 31.19px. `Remove` read as bare text beside a bordered `Delete`.

- **Delete selected, Editors Remove, Editors Add and Upload** join the shared admin button block.
  Upload needed a class (`.lp-manage__upload`) first — it was an inline-styled `<div>`, and a
  control cannot join a system it is invisible to.
- **Manage's controls now opt in with `.lp-btn`.** The first cut of this fix extended a list of
  container scopes; a `/simplify` pass showed that list had grown to one entry per control across
  _three_ rules, and that the third had been left un-extended in the same commit that documented the
  rule. One class replaces all of it. The version editor keeps its container scope, where the
  original "don't restyle Payload's in-form buttons" constraint genuinely applies.
- **The Editors picker and the delete-plans search** take the button system's geometry while keeping
  native `<select>`/input appearance — the same rule this PR applied to the frontend's compare
  pickers, now stated once per surface instead of invented twice.
- **The native file input stays outside, deliberately** — restyling it means giving up the OS
  control's keyboard and screen-reader behaviour. Documented so the next audit reads it as a
  decision.

Result: **one geometry across 16 of 17 controls** at desktop, and **all 16 at 44px** at 390px with
no overflow. The version editor's seven controls are unchanged.

Guarded by tests asserting that the geometry block and the ≤640px touch block list the _same_
scopes — the drift that let these controls sit outside the system since 2026-07-31. The guards were
confirmed to fail against the pre-fix stylesheet, and one of them caught a duplicate rule the fix
itself had introduced.

## 2026-08-02 — Guide and Compare join the visual system; `PageHeader` extracted

**PR 2b** of [`docs/DESIGN-visual-system-2026-07-31.md`](DESIGN-visual-system-2026-07-31.md) — the
last two frontend pages rendering outside the shared system. Presentation only: no authorization,
schema, endpoint or migration change. App-level deploy, **no migration**.

- **The Guide's page title was 22.4px/600** where every other page title is 30px/700. The shared
  treatment had been scoped `.lesson-heading h1`, reaching only the two pages that used that class,
  so the Guide declared its own. Rescoped to `.page-heading h1`; `.guide h1` deleted. Section
  headings, kicker, TOC and all spacing now come from the type and spacing scales.
- **The two compare version pickers were ~30px tall on a phone** — measured 30.59px at 390px. They
  belonged to no system: not `.btn`, and absent from the ≤640px 44px list, so nothing lifted them to
  the project's target. They now take the button system's geometry (38px desktop / 44px at ≤640,
  shared radius and type) while keeping native `<select>` appearance.
- **`PageHeader` extracted** ([`app/src/components/PageHeader.tsx`](../app/src/components/PageHeader.tsx)),
  deferred by PR 1 until a second page was in scope. Three callers: Guide, Compare, lesson page. It
  retired a duplicate — `.lesson-heading` / `.lesson-heading__actions` had rule bodies byte-identical
  to the `.page-heading` pair, and two pages applied both.
- **The guide TOC's anchor clearance is derived, not hand-typed.** `scroll-margin-top` was two magic
  numbers tied to the sticky bar's rendered height; retokenising the bar would have broken anchor
  landing silently. Both now derive from the tokens that build the bar (the #155 seam rule).

Verified in a browser at **390 / 550 / 700 / 1280** across the Guide, Compare, the lesson page and
the catalogue, with computed-geometry tables and screenshots: the lesson page measured
byte-identical before and after the `PageHeader` swap, TOC clearance 7.8–8.2px at every width, and
no horizontal overflow anywhere. Retokenising snapped four Guide spacing values to the scale
(20 → 24px, 20 → 16px, 7.2 → 8px, 12.8 → 12px) — small, deliberate, and recorded rather than
described as a pure restatement. The Compare fixture was a second version created through the real
edit-and-save workflow. `tsc` clean; unit **343/343** (11 new, each confirmed to FAIL against the
unfixed stylesheet); lint 0 errors; sass compiles.

## 2026-07-31 — narrow-screen editing explains itself; a local stack to verify UI before shipping

- **#172 (deployed)** — **PR B**, completing the wider-screen-affordance arc from #163 and finishing
  [`docs/DESIGN-button-system-2026-07-30.md`](DESIGN-button-system-2026-07-30.md) §4. Edit renders at
  every width; below 640px pressing it opens a dialog — _"Editing needs a wider screen. You can still
  view this lesson here. To edit, rotate your device, widen the window, or open the lesson on a larger
  screen."_ — instead of unlocking the form (version editor) or navigating to it (lesson page). The
  copy leads with what still WORKS; the previous wording named only the remedy. The standing notice is
  removed from both surfaces along with the ≤640px rules that hid Edit, which retires the overlap class
  #165/#166/#167 each patched — that text was what competed for space in the narrow bar. The check runs
  at PRESS time (reading `window` during render breaks SSR); the once-on-mount guard is unchanged, so
  the guard decides the mode and the dialog explains it.
- **#173** — a local stack, so UI can be browser-verified BEFORE it ships. `docker-compose.local.yml`
  publishes Postgres on `127.0.0.1:55432`, opt-in via `-f` and deliberately not named
  `docker-compose.override.yml` (Compose auto-loads that on every invocation, including
  `scripts/deploy.sh`, which would publish the database on the Rock). `scripts/seed-local-dev.ts`
  seeds four role logins and one browsable lesson plan, and refuses any non-localhost `DATABASE_URI` —
  a guard now unit-tested, since it is what stops known-password accounts reaching a shared database.
  Commands and traps: `AGENTS.md` → Local stack. No app code; runs nowhere but a developer's machine.
- **#174** — `app/.dockerignore`. The builder stage's `COPY . .` had no exclusions, so any `app/.env`
  (which holds `PAYLOAD_SECRET` and the DB password) was baked into an image layer. Nothing leaked —
  the Rock has no `app/.env` — but that was luck, and #173 made a local one likely.

**#172 is the first UI change on this project verified in a browser before merge** rather than after
deploy. Across #169–#173, five defects were caught by a reviewer or by looking at a phone, and none by
the unit suite, `tsc` or eslint.

## 2026-07-30 — one button system across the app and the version editor (deployed)

The lesson page and the version editor rendered **nine** independently-authored button treatments.
`.page-back` was the only control with shared tokens; everything else was styled where it was
invented. Plan and reasoning: [`docs/DESIGN-button-system-2026-07-30.md`](DESIGN-button-system-2026-07-30.md).

The root defect: **`.btn` never declared `background`**, so `<button class="btn">` inherited the UA
`buttonface` gray while `<a class="btn">` stayed transparent — one class, two renderings.

- **#169** — `--app-back-*` generalised into `--app-btn-*`, shared by both stylesheets in px (the
  admin root is 15px vs the frontend's 16px). Four emphases (standard / primary / quiet / danger) on
  two densities (page-level / compact); emphasis carries meaning, so a filled **accent** background
  and weight 600 mean primary. Every state specified, not just default and hover: keyboard focus
  gains an offset ring _on top of_ the fill, and disabled/busy are stated explicitly instead of with
  `opacity`. `.compare-link`, `.versions-chip`, `.page-back` and `.btn-doc` collapse onto `.btn`.
  Favorite becomes an ordinary outlined button whose star fills when selected. Back reads "Back"
  everywhere with the destination in `aria-label`. Official/Not Official stop being pills and become
  status text in bold ink on both surfaces. Payload's own Buttons are re-pointed at the shared tokens
  by overriding its custom properties, scoped to `.lesson-controls-wrap` so native form controls are
  untouched.
- **#170** — subject/grade filters join as `.btn.btn--quiet`, with a new `.is-active`
  **selected-in-a-set** state that fills (D4's "blue means selected", expressed rather than
  overridden). Deliberately distinct from Favorite's toggled star: a filter set's selection is the
  point, whereas Favorite is one optional switch among more consequential actions. Also fixed a
  mobile nav bug — `.app-header` and `.app-nav` shared an `align-items: flex-start` rule, correct for
  the header (a column there) but wrong for the nav (a row), which top-aligned ~22px text links
  against the 44px avatar; and the labelled Favorite rendering at 1.35rem on phones, where a second
  `.fav-toggle` copy inside `@media` beat `.btn` on source order.

Presentation only throughout — no authorization, schema, endpoint or migration change. The
narrow-screen Edit dialog is deliberately **not** in this batch; it remains PR B.

## 2026-07-29 — narrow-width view-only editor: overlap fixes (deployed)

Follow-ups to the wider-screen-affordance feature below, from showing the ≤640px editor at all (the
Payload admin editor was never made mobile-responsive). All CSS-only, no migration.

- **#165** — the "editing needs a wider screen" notice wraps onto its own full-width row instead of
  collapsing into a one-word-per-line column beside the viewing buttons. Also pinned the
  "an edit already underway is not cancelled on resize" contract with a jsdom test, and fixed a SPEC
  markdown-lint nit.
- **#166** — the in-form jump nav (a desktop editing aid) is hidden at ≤640px, where editing is
  unavailable; it had been overlapping the form fields.
- **#167** — the editor control bar takes its natural height below Payload's mid-break (≤1024px):
  Payload pins `.doc-controls__controls-wrapper` to a fixed one-row height there, which crammed the
  multi-row bar and overlapped the first field. Also covers an unmaximised <1024px editing laptop.

## 2026-07-29 — editing is a wider-screen affordance; 640px or narrower is view-only (deployed)

- At **640px or narrower**, lesson-content editing is unavailable: the lesson page's **Edit** button,
  the version editor's **Edit / Save / Cancel**, and the `?edit=1` deep link are hidden and replaced
  by a short notice that names the remedy ("rotate, widen the window, or open on a larger screen") —
  an explanation, not a silently missing button. Primary editing surface is laptops (1280×800,
  editable even unmaximised); phones are view-only.
- Progressive disclosure only — **not** an authorization boundary. Server RBAC is untouched, no
  endpoint gets a viewport check, and a landscape phone / "request desktop site" simply gets the
  cramped editor. **Make Official, Delete**, previews, Share, messaging, favorites, version history,
  user administration and everything else stay at every width.
- Behaviour: new edit intent is neutralised on initial load (a once-on-mount guard); an edit session
  already underway is not cancelled by a resize, so narrowing the window mid-edit keeps Save. No
  schema or data migration.

## 2026-07-29 — "Editor" reframed as editing access (presentation only; #160 merged, deploy pending)

- The user model now shows **three types** — Teacher, Subject-grade administrator, Site administrator
  (sentence case). "Editor" is no longer a type: a user whose only grant is `editor` shows as
  **Teacher** with a separate **"Editing access: …"** line; a subject admin's own scope shows under
  **"Administrator: …"**. Authorization, schema, endpoints, and the stored `editor` value are
  unchanged.
- The type + scope lines are resolved once in `lib/accessScopes.ts` and shared by the user menu and
  the Manage page, so the two surfaces can't drift. Site admins show one "All subjects and grades"
  line on both; a subject-grade you administer is never double-listed under editing access.
- Management copy, the request-editing email, the in-app guide (`#editors` anchor kept),
  `USER_GUIDE.md`, and `SPEC.md` §5/§8 were reworded to match. `payload-types.ts` regenerated for the
  one changed field description.
- No schema or data migration.

## 2026-07-29 — editor: drop the redundant description, Back onto the title row (#159; deploy pending)

- Removed the version editor's collection description ("Save button writes your edits as a new
  version…") — the same rule already lives in the **Editing help** modal, so the passive banner
  duplicated it. Regenerated `payload-types.ts`; the label test now asserts the description is gone.
- Moved **← Back to lesson** onto the "Editing: <title>" row at the top right; the
  Save/Cancel/preview/help buttons drop to the row beneath it. Matches the frontend's
  Back-next-to-title placement and removes the lonely wrapped row.
- No schema or data migration.

## 2026-07-29 — Back-button consistency follow-up (#158)

- Unified the Back control's appearance with shared fixed-size/font tokens: the frontend uses one
  `PageBackLink` component and the version editor a plain `<a>` carrying the same `.page-back`
  styling, so both look identical across the 16px frontend and 15px Payload roots.
- Navigation is the fastest correct one per surface: frontend Back uses Next `Link` for soft
  client-side navigation (no full reload); the editor's Back crosses root layouts — a full reload
  either way — so it stays a plain `<a>` rather than routing a guaranteed reload through `next/link`.
- Standardized placement at the top right. On lesson pages, Back now sits to the right of
  **Favorite/Favorited**.
- Moved the Guide's Back control from the footer to the top-right heading.
- Applied the same control to password recovery's **Back to sign in**. Close-tab preview guidance is
  the only workflow-specific exception.
- Approved the separate user-model language design: **Teacher**, **Subject-grade administrator**,
  and **Site administrator**, with editing access shown on its own scoped line. No authorization or
  schema change.

## 2026-07-28 — plain-language editor and consistent navigation (#157; deploy pending)

- Removed the repeated technical writing note from roughly forty fields and added one accessible
  **Editing help** dialog.
- Renamed technical editor headings (`META`, `UNIT`, `SLO`, and related labels) in teacher-facing
  language. Renamed Title to **Document title** and removed descriptions that explained internal
  storage rather than the teacher's task.
- Simplified the remaining People and Curriculum administration descriptions in the same plain-language
  pass.
- Hid system-numbered lesson and summary rows; their row headings already show the number.
- Renamed the editor previews **Quick preview ↗** and **Formatted PDF ↗**, with explicit new-tab
  guidance and a return-to-edits banner in the HTML preview.
- Made **Back to lesson plans** / **Back to lesson** prominent, consistently styled, top-right page
  actions on the lesson, comparison, and editor pages. Preview tabs deliberately have no Back link,
  which protects unsaved work in the original editor tab.
- Updated the in-app Guide and `USER_GUIDE.md`.
- A full code audit plus a four-angle `/simplify` pass followed: honest Modal-backdrop docs, a
  corrected toolbar comment, one de-duplicated `role="status"` announcement (the button already
  carries the "preparing" state), and a unified `.lesson-heading__actions` Back-button layout on the
  comparison page. `payload-types.ts` was regenerated on Node 22 so it is byte-clean generator output.
- No schema or data migration.

## 2026-07-28 — editor verification and permission correction (#154, #155)

- Live browser verification completed for the current-section indicator, collapsed lesson rows,
  Final Explanation / Summary Table tracking, focus behavior, mobile layout, and all three editing
  roles.
- Fixed a 6px toolbar/scroll-margin mismatch that caused a clicked lesson chip to highlight its
  neighbor. The script now reads the CSS value instead of duplicating it.
- The details sidebar now starts hidden, widening the editing column.
- The Edit button now appears only when the signed-in user can edit that subject-grade.

## 2026-07-25–27 — editor usability batch, first release (#150–#153)

- Added the active lesson/section indicator and collapsed lesson, phase, section, rubric, and summary
  rows by default.
- Cleared only obsolete stored collapse preferences so existing test accounts received the new
  default; other preferences and ownership were preserved.
- Hardened the deployment path: sidecar provenance is checked, Arial installation retries and is
  verified, and the deploy script has automated branch coverage.
- Corrected the preference cleanup to use Payload's Local API properly (`user` is an operation option,
  not document data).

## 2026-07-21 — security and runtime hardening (#128–#142)

- Made the browser end-to-end suite a CI gate.
- Made every unread message reachable so the unread badge can return to zero.
- Moved best-effort job enqueues outside the caller's transaction, preventing a failed enqueue from
  silently rolling back the primary write.
- Closed the forgot-password timing oracle with a fixed response-time floor.
- Fixed blocked-popup handling in both PDF-preview paths.
- Restored compile-time and runtime checks on detached job inputs.
- Treat orphaned artifact pre-warms as benign no-ops and closed the delete-between-reads race.
- Updated `sharp` to clear the applicable libvips security findings.

## 2026-07-20–21 — audit remediation and live resource cutover (#114, #119–#126)

- Added `/lessons` → `/` and `/manage` → `/admin` redirects while preserving lesson-detail routes.
- Denied direct caller creation of pointerless lesson plans.
- Removed a destructive legacy end-to-end fixture and an invalid PDF pixel gate.
- Moved the versions panel onto the shared accessible modal.
- Closed forgot-password account-existence leaks server-side and corrected mixed-case/padded address
  delivery.
- Made PDF preview stay busy until conversion actually finishes.
- Verified the Rock corpus: 42 plans, 42 Official 1.0.0 versions, 384 Official lessons, 1,950 resource
  rows, and zero unsafe URLs.

## 2026-07-19 — definitive ARES resource links (#108–#111)

- Adopted the definitive ARES JSON 1.0.0 lesson-level resource contract.
- Stored each lesson's five resource phases as native child rows, avoiding PostgreSQL's 100-argument
  reconstruction limit while keeping the external ARES shape unchanged.
- Preserved system-managed resource data when a Subject Administrator duplicates a lesson.
- Added contract, ingest, round-trip, HTTP, generator, hyperlink, and migration coverage.

## 2026-06-24–25 — Official-version model completed

- Backfilled the legacy corpus into `lesson-plans` plus immutable
  `lesson-bundle-versions`, with one Official pointer per plan.
- Moved teacher reading, preview, editing, comparison, export, and Make Official flows onto versions.
- Save now creates a new Not-Official version; existing versions are immutable.
- Retired the legacy `lesson-bundles` collection and its duplicate generator/endpoints.
- Split export into state-changing POST preparation and idempotent GET serving.

## 2026-06-22–24 — editor, library, PDF, and asynchronous export

- Added unsaved content preview, teacher reading view, array row labels, and editor field-level
  boundaries.
- Added PDF generation by converting the approved generated DOCX through the local Gotenberg office
  engine—no parallel renderer.
- Added artifact caching, background export jobs, concurrency limits, rate limits, and locked-down job
  administration.
- Rebuilt the library as a strand-first curriculum view and added the role-aware Manage dashboard.
- Unified login/navigation and simplified teacher downloads to Word/PDF with inline resources.

## 2026-06-17–22 — ARES contract and generated-document completeness

- Established the ARES 1.0.0 data contract and promoted contract drift from warning to hard ingest
  failure.
- Modelled the complete Sub-strand Overview fields and verified stored-data round trips.
- Added safe `.js`/`.json` extraction that parses data without executing uploaded code.
- Added the repeatable DOCX round-trip/fidelity gates.

## 2026-06-09–16 — foundation and first usable application

- Created the Payload CMS / Next.js / PostgreSQL application with role-based access control.
- Vendored and connected the byte-pristine ARES DOCX generator.
- Added safe ingest, native nested lesson fields, publishing/completeness rules, browser upload,
  content preview, DOCX export, branding, and idle sign-out.
- Proved the initial Biology lesson path from ingest through database storage to regenerated DOCX.
