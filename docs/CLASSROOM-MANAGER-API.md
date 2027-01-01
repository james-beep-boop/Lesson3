# Classroom Navigator and Content Manager: the contract (version 1)

**Status: proposed, 2026-12-21. Waiting for Mark's comments.** Built so far: favorites for
presentation versions (issue 1048), sign-in (section 4, issue 1088), the staff list (section 8, issue
1089), the school key (section 7, issue 1090), lesson content (section 5, issues 1091 and 1092), a
teacher's own notes (section 6, issue 1093) and notes for later (section 6a, issue 1294). This document
answers issue 1080 and follows the agreed design discussed in issue 1040.

Classroom Navigator and Content Manager (this repository, "Lesson3") run on the same school server.
Teachers sign in once, with their Content Manager account. Classroom Navigator keeps its own ARES
lessons and reads eligible Official versions from Content Manager (section 5).

Every address below starts with `/api/v1/classroom/` unless it says otherwise. Lesson3 covers these
addresses with tests. Additions to `v1` keep existing requests working. A breaking change needs
notice to Classroom Navigator and a `v2` beside `v1`.

## 1. Who owns what

| | Content Manager (Lesson3) | Classroom Navigator |
| --- | --- | --- |
| Staff accounts and sign-in | Owns them: staff list, passwords, approval, roles, password reset | Uses Content Manager's sign-in; keeps no passwords |
| Students | Never sees them | Owns them, with permanent student IDs |
| Lesson content | Owns it, who may edit it, and which version is Official | Uses an eligible Official version or keeps its ARES copy (section 5) |
| Uploads of new ARES releases | Owns them | Nothing |
| Classes and teaching | Nothing | Classes, class lists, certifications, PRE/POST tests and results |
| Backups | Its own data | Its own data |
| Use reporting | Counts use of its content for the ARES Android app | Its own reports |

## 2. Words and numbers

- **Official.** Each lesson plan and each presentation has exactly one Official version at every
  school. Content Manager shows that version by default. Classroom Navigator uses it when it matches
  the latest ARES release at the school or carries the school's curation approval (section 5).
  When an upload brings a new ARES release, the Site administrator confirms on the upload review
  which versions become Official.
- **Version numbers** follow Semantic Versioning (`MAJOR.MINOR.PATCH`). An ARES upload starts at
  `1.0.0`; a teacher's saved edit adds to the last number (`1.0.0` → `1.0.1`); a new ARES release
  either starts again at `1.0.0` ("Replace") or takes the next major (`2.0.0`, "Add as a new
  version"). Classroom Navigator must not compare version numbers to decide what is newer. It uses
  the change tags in section 5.
- **Permanent IDs.** Every unit has an ARES unit ID (`ARES-U-…`) and every lesson an ARES lesson ID
  (`ARES-L-…`). They never change when a lesson or sub-strand is renumbered or renamed. Classroom
  Navigator links everything to these IDs, never to numbers or titles.
- **People** are identified by their permanent Content Manager person ID (`id` below, a UUID). Email
  is each person's unique sign-in name, but it can change, so Classroom Navigator stores the person
  ID.
- **Draft** means only a person's private, unsaved work in Content Manager. Classroom Navigator
  never sees drafts. A numbered save is a **version**.

## 3. Addresses: one host name for both apps

- Content Manager listens on port `3001`. Classroom Navigator is at `/cbe/` on port `80` of the same
  server.
- **The browser shares a sign-in between apps on the same host name, whatever the port.**
  `ares.local:3001` and `ares.local/cbe/` share one sign-in. `10.42.0.1:3001` and `ares.local/cbe/` do
  not: the browser treats them as different sites.
- So Content Manager always sends a teacher to Classroom Navigator on **the host name the teacher
  used**: someone who opened `http://10.42.0.1:3001` goes to `http://10.42.0.1/cbe/`, and someone
  who opened `http://ares.local:3001` goes to `http://ares.local/cbe/`. The sign-in is then always
  shared, whichever address a school uses.
- Classroom Navigator links to Content Manager the same way: same scheme and host name as its own
  page, port `3001`.
- Content Manager's sign-in cookie is `payload-token`: host-only, path `/`, `HttpOnly`,
  `SameSite=Lax`, and `Secure` only when the school serves Content Manager over HTTPS.

## 4. Sign-in

### 4.1 Starting from Content Manager (the usual way)

1. The teacher opens the Boresha Learning sign-in page, `/login`, and enters their email and
   password.
2. Under **Sign in and go to:** the teacher chooses **Classroom Navigator** or **Content Manager**.
   Both buttons have the same style and size, with Classroom Navigator first.
   - The choice appears while **Classroom Navigator is installed on this server** is on (Manage →
     System). It is on by default. With it off, the teacher sees one **Sign in** button.
   - The browser remembers the last button pressed. Pressing Enter uses that choice, or Content
     Manager if there is no saved choice. `?then=classroom` makes Enter choose Classroom Navigator
     for that visit.
3. After successful sign-in, the Classroom Navigator button goes through `/login?then=classroom`.
   The server checks the setting and that the account is set up, then sends the browser to `/cbe/`
   on the same scheme and host name (section 3). The Content Manager button keeps the checked
   sign-in return path.
4. A teacher choosing their first password can choose either app under **Confirm and go to:**.
   If they chose Classroom Navigator at sign-in and must replace a temporary password, pressing
   Enter on the password screen keeps that choice.
   If the teaching grid is due, they complete or skip it before going to the app they chose.

### 4.1a Going to Classroom Navigator from inside Content Manager

A signed-in person can also go to Classroom Navigator at any time from the menu under their avatar
(top right). A blue button, centred, reading **Go to Classroom Navigator**, sits just below their
name and email and above **Change display name**. It opens `/cbe/` on the same scheme and host name
(section 3), so the sign-in is already shared. It appears only when **Classroom
Navigator is installed on this server** is on, and is greyed out until the person has finished
setting up their account.

### 4.2 Starting from Classroom Navigator

Classroom Navigator's **Sign in** button is a plain link to Content Manager:

```
http://<same host>:3001/login?then=classroom
```

`then=classroom` makes Enter choose Classroom Navigator for that visit. The hand-off always uses
`/cbe/` on the same host. Account setup, password reset and approval messages use the shared
sign-in pages.

### 4.3 "Who is this?"

Classroom Navigator's server reads the browser's `payload-token` cookie from the request it received
and asks Content Manager on the same machine:

```
GET http://localhost:3001/api/v1/classroom/me
Cookie: payload-token=<the value from the browser>
```

Signed in:

```json
200
{
  "id": "6f1c2a8e-3b0d-4c1e-9a77-0d2b5c3e4f10",
  "name": "Jane Wanjiku",
  "email": "jane.wanjiku@example.org",
  "siteAdministrator": false,
  "sessionExpiresAt": "2026-12-21T14:05:00Z"
}
```

These are the only fields. `siteAdministrator: true` means a Classroom Navigator administrator;
everyone else, Subject administrators included, is a teacher there.

Not signed in, signed out, expired or disabled: `401 {"error": "not_signed_in"}`. Classroom
Navigator treats every `401` the same way: show its **Sign in** button.

### 4.4 Staying signed in ("still here")

Content Manager signs a browser out after 2 hours without activity. While a Classroom Navigator page
is open and in use (for example while slides are shown), Classroom Navigator's server calls, at most
every 15 minutes:

```
POST http://localhost:3001/api/users/refresh-token
Cookie: payload-token=<value>
```

This is Payload's own endpoint. Its answer carries a `Set-Cookie: payload-token=…` header with the
renewed sign-in; **Classroom Navigator passes that header back to the browser unchanged**, so both
apps keep the same, renewed sign-in.

### 4.5 Signing out

- Classroom Navigator's **Sign out** calls `POST http://localhost:3001/api/users/logout` with the
  cookie, passes the answer's `Set-Cookie` header (which clears the cookie) back to the browser, then
  shows its signed-out page.
- Signing out in Content Manager clears the same cookie. Classroom Navigator sees `401` the next
  time it asks who this is.

### 4.6 If Content Manager is briefly unreachable

- Sign-ins are stored in Content Manager's database, so restarting Content Manager signs nobody out.
- Classroom Navigator may keep the answer to "who is this?" for up to **5 minutes** and keep a
  lesson that is already on screen running if Content Manager does not answer during that time.
  After 5 minutes without an answer it should ask the teacher to sign in again once Content Manager
  is back.

## 5. Reading lesson content

For each lesson plan and presentation, Classroom Navigator shows the version from Content Manager
when `matchesAresRelease` or `approvedByCuration` is `true`. Otherwise, it keeps the ARES version
it already has. The endpoints still report and serve the school's Official versions.

### 5.1 Who can read

- **The signed-in person** (cookie, as in 4.3): sees exactly what they see in Content Manager. For
  the addresses in this section that is the Official content of every subject-grade.
- **The school key** (section 7): Official content of every subject-grade, and the staff list. Used
  for work done when nobody is signed in.

Either is accepted on every address in section 5. Teacher notes (section 6) need the signed-in
teacher; the key is refused there.

### 5.2 What is current

```
GET /api/v1/classroom/current
```

```json
200
{
  "generatedAt": "2026-12-21T12:00:00Z",
  "units": [
    {
      "unitId": "ARES-U-7KQ2M9XA",
      "subject": "Biology",
      "grade": 10,
      "substrand": "2.1",
      "title": "Cell Structure",
      "lessonPlan": {
        "version": "2.0.0",
        "versionId": 142,
        "tag": "\"lp-4f2a91c0\"",
        "matchesAresRelease": true,
        "approvedByCuration": false,
        "aresRelease": { "fingerprint": "ares-content-v1:sha256:…", "date": "2026-12-21" },
        "documents": ["lessonSequence", "compactTeacherGuide", "summaryTable", "studentSummaryTable", "finalExplanation", "teacherKey"]
      },
      "lessons": [
        {
          "lessonId": "ARES-L-3HD8PQ2Z",
          "number": 1,
          "title": "Parts of a cell",
          "presentation": {
            "version": "1.0.0",
            "versionId": 218,
            "tag": "\"pr-9b01de77\"",
            "matchesAresRelease": false,
            "approvedByCuration": true,
            "aresRelease": null,
            "ready": true,
            "hasAids": true,
            "checks": [
              { "cfuId": "C1", "slide": 13, "pdfPage": 10 },
              { "cfuId": "C1", "slide": 14, "pdfPage": 11 }
            ]
          }
        }
      ]
    }
  ]
}
```

- `tag` is a short text that changes whenever anything that goes into those files changes: a new
  Official version, a new picture, or a change in how Content Manager builds the files. **Compare
  tags for equality only.** If a tag differs from the one Classroom Navigator last used, its copy is
  out of date. Keep the quotation marks in the tag when comparing it with the `ETag` header.
- `versionId` is Content Manager's permanent numeric ID for that version at this school. An ARES
  replacement can reuse the `version` label and gets a new `versionId`. Each presentation tag
  covers both its presentation version and the lesson plan version used to build the file.
- `matchesAresRelease` is `true` when the Official version is the newest ARES import that has a
  release fingerprint and has not been replaced. It is `false` for a local edit, an Official version
  without a release fingerprint, or when a newer import is waiting. Content Manager only knows about
  releases uploaded at this school.
- `approvedByCuration` is `true` when the Official version is marked **Approved by the curation
  committee** by a Site administrator, and `false` otherwise. Setting or removing the mark takes
  effect on the next read.
- `aresRelease` is an object with the stored ARES `fingerprint` and `date` for an Official version
  with ARES release provenance. `date` is a calendar date (`YYYY-MM-DD`) or `null` when unknown.
  `aresRelease` is `null` for local versions and old imports without a stored fingerprint.
- Units and lessons without permanent ARES IDs are omitted.
- `presentation` is `null` for a lesson with no Official presentation.
- `hasAids` is `true` for every presentation: a lesson without handouts still has its teacher notes.
- `ready` is `true` when the PowerPoint and PDF are both prepared. Download requests can prepare a
  missing file.
- `checks` is `null` when `ready` is `false`. When `ready` is `true`, the list has one entry per part
  of each check for understanding, in slide order, or is empty if there are no checks with ARES IDs.
  Both parts share the same `cfuId` (such as `C1`). Use `lessonId` + `cfuId` to identify the check.
  `slide` is the PowerPoint slide number, counting hidden teacher slides. `pdfPage` is the page in
  the PDF, which leaves out hidden slides. Both numbers start at 1 and come from the same build as
  the files.
- `documents` lists the lesson-plan documents this unit has. `finalExplanation` and `teacherKey`
  appear only when the unit has a final assessment, `summaryTable` only when it has a summary table.

### 5.3 Downloads

| What | Address | Answer |
| --- | --- | --- |
| Lesson-plan document | `GET /api/v1/classroom/units/{unitId}/documents/{document}?format=docx` or `pdf` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` or `application/pdf` |
| Presentation | `GET /api/v1/classroom/lessons/{lessonId}/presentation?format=pptx` or `pdf` | `application/vnd.openxmlformats-officedocument.presentationml.presentation` or `application/pdf` |
| Teacher aids | `GET /api/v1/classroom/lessons/{lessonId}/aids` | `application/zip` |

`{document}` is one of the names in `documents` (5.2). Every successful file download answers with an
`ETag` header equal to the current `tag`, and a `Content-Disposition` file name.

**Not ready yet:**

```
202 Accepted
Retry-After: 20
{"state": "preparing", "retryAfterSeconds": 20}
```

Content Manager starts preparing the file and Classroom Navigator asks again after the given number
of seconds. A file response always contains the complete file, including any required reference
figures in an aids ZIP.

If preparation fails or Content Manager cannot keep the complete file in its cache, it answers
`503 {"error": "preparation_failed"}` with `Retry-After`. Wait that many seconds before retrying the
same download. A failed build pauses new work on that file for up to one minute. A complete file
that becomes available during that pause can still be downloaded.

**Other errors:** `401` not signed in or bad key; `404 {"error": "not_found"}` no such unit, lesson,
document or Official presentation; `400 {"error": "bad_request"}` a missing or invalid
`format`, or an unknown document name; `503 {"error": "busy"}` with `Retry-After` when the server is overloaded.

Classroom Navigator does **not** read Content Manager's prepared-files folder on disk. Files there
are removed when space runs short and renamed when Content Manager's output changes.

## 6. A teacher's own notes

A Teacher with editing access keeps their own notes by editing a presentation's speaker notes, saving
a new version and starring it as their **favorite** (one favorite per presentation per person).
Classroom Navigator can show the teacher's notes beside the **Official** deck when it uses that
deck under the rule in section 5.

```
GET /api/v1/classroom/lessons/{lessonId}/my-notes
Cookie: payload-token=<value>
```

```json
200
{
  "lessonId": "ARES-L-3HD8PQ2Z",
  "officialVersion": "1.0.4",
  "favoriteVersion": "1.0.2",
  "writtenForOlderVersion": true,
  "slides": [
    { "slide": 1, "pdfPage": 1, "notes": "PURPOSE OF THIS LESSON\n• Collect ideas…" },
    { "slide": 2, "pdfPage": null, "notes": "TEACHER ONLY — HIDDEN SLIDE\n\nHOW TO USE…" }
  ]
}
```

- `notes` is plain text, exactly as the speaker notes read in that version's PowerPoint: `\n` starts a
  new line. Text only, no separate file.
- `slide` and `pdfPage` are positions in the **Official** deck, so the notes line up with what is on
  screen. They line up because nobody can add, remove or reorder slides. `pdfPage` is `null` for a
  hidden teacher slide, which the PDF leaves out.
- `writtenForOlderVersion` is `true` when the favorite was saved from an older version than today's
  Official. Show the notes with a line such as "Your notes were written for an older version of this
  presentation." It is also `true` if a new ARES release changed the number of slides. Then `slides`
  still has every slide of the favorite, and `pdfPage` is `null` for one the Official deck does not
  have.
- No favorite, or a teacher without editing access: `200 {"lessonId": "…", "favoriteVersion": null}`.
- The school key is refused here (`403 {"error": "teacher_only"}`).
- Not signed in: `401 {"error": "not_signed_in"}`. No such lesson, or no Official presentation:
  `404 {"error": "not_found"}`.
- The first request after a change can take a few seconds while Content Manager prepares the notes.
  As in 5.3, it can answer `503 {"error": "busy"}` or `503 {"error": "preparation_failed"}` with
  `Retry-After`. It also answers `busy` if the Official version changed while the notes were being
  prepared; the next request gets the notes for the new one. There is no `202` here.

## 6a. Notes for later

**Status: proposed 2026-12-23 in markknit/cbe-coordination-system#369, revised the same day after
Mark's review. Built in Content Manager (issue 1294).** Classroom Navigator's button is
markknit/cbe-coordination-system#370. Exact version IDs for slide and lesson notes are C3 (issue
1375), for the first update after the school image.

During a lesson a teacher can tap **Note for later** in Classroom Navigator to jot a quick note
about the slide on screen, or about the whole lesson. The note goes to that teacher's private
**Notes for later** list in Content Manager, where they can finish it and post it to the forum.
Nobody else sees a note until the teacher posts it, and notes that are never posted are never
counted. The same notes can be made inside Content Manager. These are different from the speaker
notes in section 6.

Classroom Navigator sends slide notes once it can match the file on screen to a catalogue entry
from Content Manager (section 5). Match the file's `ETag` to `presentation.tag` in that entry.
Keep both version IDs from that answer with the cached file and any queued slide note. A later
catalogue answer can list a different file with the same display version.

```
POST /api/v1/classroom/lessons/{lessonId}/feedback-notes
Cookie: payload-token=<value>
Content-Type: application/json
```

```json
{
  "noteId": "9f2c4e1a7b3d48c6a0e5f17b2d9c3e84",
  "about": "slide",
  "presentationVersion": "1.0.0",
  "presentationVersionId": 218,
  "lessonPlanVersionId": 142,
  "slide": 8,
  "tags": ["unclear"],
  "text": "The arrows on this diagram point the wrong way.",
  "writtenAt": "2027-02-10T08:41:00Z"
}
```

- `noteId`: made by Classroom Navigator, 16 to 64 characters of `A-Z`, `a-z`, `0-9` and `-`, new for
  every note. Sending the same `noteId` again for the same teacher saves nothing new and answers `200`
  with the note already saved, so a resend can never save a note twice. Content Manager remembers
  every `noteId` it has saved, also after the teacher has posted the note to the forum or deleted
  it: a late resend then still answers `200`, and never brings a deleted note back or makes a second
  copy of a posted one.
- `about`: `"slide"` or `"lesson"`.
  - `"slide"` needs `presentationVersion` (the version shown, from `presentation.version` in 5.2)
    and `slide` (the PowerPoint slide number, as in 5.2 `checks`, counting hidden slides).
    Send `presentationVersionId` and `lessonPlanVersionId` together, as numbers from
    `presentation.versionId` and `lessonPlan.versionId` in the matching catalogue answer. Content
    Manager uses that exact presentation and the layout from that plan, including its resources
    slide. The teacher must still be able to read both versions. Older requests may omit both IDs and
    use the label and time rules below. With only one ID, the missing field is `invalid`.
    Content Manager's own pages count only the presentation's own slides. It turns the number
    sent into its own, so the note can show a lower number for the same slide. A note about one of the
    added slides is saved for the presentation and shows the number sent ("written for slide 1 of
    version 1.0.0").
  - `"lesson"` is about the whole lesson. Send `lessonPlanVersionId` to attach the note to the lesson
    in that exact plan version. A supplied `lessonPlanVersion` label must agree with the ID. Older
    requests can still send just `lessonPlanVersion` (from `lessonPlan.version` in 5.2). A request
    without either plan field uses today's Official plan. Use the `original…` fields below to keep
    a slide reference on a whole-lesson note.
  - A `"lesson"` note may also carry `originalPresentationVersion` and `originalSlide`: the slide it
    was first written about, when that presentation version had gone (`409 version_gone` below).
    Content Manager shows them with the note ("written for slide 5 of version 1.0.4") but never
    counts them for any slide.
- `tags`: up to 3 of `"mistake"`, `"unclear"`, `"too-long"`, `"idea"`. May be empty.
- `text`: plain text, up to 500 characters, counting spaces at the start and end. A note needs text or
  at least one tag. The note box should say: "Please don't write students' names or ID numbers."
- `writtenAt`: **required**, when the teacher saved the note in Classroom Navigator. It is shown
  with the note. For a request that sends only a version label, Content Manager uses this time to tell
  versions with the same number apart. A new ARES release can start again at `1.0.0` ("Replace",
  section 2). If the version with the label sent was created **after** `writtenAt`, Content Manager
  answers `409 version_gone`. When the time is in the future, Content Manager saves the note with the
  time it received it.

Answers:

| Status | Body | What Classroom Navigator does |
| --- | --- | --- |
| `201` | `{"noteId": "…", "savedAt": "…"}` | Saved. Forget the note. |
| `200` | the same | Already saved by an earlier send. Forget the note. |
| `400` | `{"error": "invalid", "field": "slide"}` | Something in the note is wrong (`field` says what), such as a slide beyond the end of the file or a label that disagrees with the given version ID. Don't resend. |
| `401` | `{"error": "not_signed_in"}` | Keep the note. Send it the next time the same teacher is signed in. |
| `403` | `{"error": "teacher_only"}` | The request carried the school key. Notes only go with a teacher's own sign-in. |
| `403` | `{"error": "notes_off"}` | The school has turned the forum off, and notes with it. Keep the note and try again another day, or tell the teacher. |
| `404` | `{"error": "not_found"}` | No such lesson, or a slide note using the old label-only request for a lesson without a presentation. Don't resend. |
| `409` | `{"error": "version_gone"}` | Content Manager could not use the requested version or establish the slide layout. Follow the fallback below. |
| `409` | `{"error": "too_many_notes"}` | The teacher has 200 unposted notes waiting. Tell them to post or delete some in Content Manager, and keep the note. |

A browser page on another website or port is refused, and nothing is saved: with
`401 {"error": "not_signed_in"}` when Content Manager has already ignored its sign-in cookie, as it does
at a school with `SERVER_URL` set, and with `403 {"error": "forbidden"}` otherwise. A call from Classroom
Navigator's server, which sends neither `Origin` nor `Sec-Fetch-Site`, is never refused for this reason.

`409 version_gone` covers a version that is missing, replaced, outside the lesson, or closed to
the signed-in teacher. For a slide note, resend it as a whole-lesson note with a new `noteId`. Put
the original label and slide number in `originalPresentationVersion` and `originalSlide` and omit
the slide fields and exact version IDs so the note goes on today's Official lesson plan. For a
whole-lesson note that got `version_gone`, resend with a new `noteId` and omit both
`lessonPlanVersionId` and `lessonPlanVersion`.

For older requests that send a version label without IDs, `409 version_gone` also covers cases
where Content Manager cannot tell what the teacher saw:

- For a `"slide"` note, when the lesson plan changed and the slide may have another number now. The
  PowerPoint is built from the presentation and from the Official lesson plan, whose ARES resources get a
  slide of their own. So the lesson plans that were Official while this presentation version could be
  shown must all have that slide, or all be without it.
- When a newer version with the same number was deleted. Content Manager remembers a deleted version for
  30 days, so a note held longer is not saved on a version from before the latest ARES release, or for a
  slide if the Official lesson plan has changed since the note was written.
- For a `"slide"` note, when the lesson plan changed after this presentation version was made, and an
  Official version of that lesson plan has since been deleted for good. Content Manager can then no
  longer tell which slides the PowerPoint had.
- A deleted version keeps its number while it is in Recently deleted: no new version in that round takes
  it. Once the deleted version is deleted for good, its number can be used again, and a note on the
  deleted version is then `version_gone`.

Anything else (`5xx`, no answer): keep the note and send it again later, with the same `noteId`.

**Holding notes.** Classroom Navigator keeps unsent notes on its own server, against the teacher's
Content Manager person ID, and sends them the next time that teacher is signed in to both, after
checking with "who is this?" (4.3) that the same person is signed in. It never stores the teacher's
sign-in cookie. When the answer is `400` or `404` it does not resend, but shows the teacher the
note's text so that it is not lost without them knowing. Every teacher can make notes, with or
without editing access.

## 7. The school key

- **Getting it.** Classroom Navigator's admin page has a **Connect to Content Manager** button.
  While a Site administrator is signed in, Classroom Navigator's server calls
  `POST http://127.0.0.1:13001/api/v1/classroom/key` with their cookie. Content Manager answers
  `201 {"key": "<secret>", "createdAt": "…"}` once. Calling it again replaces the old key.
  `401 {"error": "not_signed_in"}` without a sign-in; `403 {"error": "forbidden"}` for anyone who is
  not a Site administrator; `403 {"error": "not_from_server"}` from anywhere but the server itself.
  Classroom Navigator stores the key on the server, readable only by its own service account.
- **Using it.** Every request carries Payload's standard API-key header:

  ```
  Authorization: classroom-keys API-Key <secret>
  ```

- **Where it works.** Only on requests from the school server itself, and only on section 5 and the
  staff list (section 8). It can never sign in, change anything, or read anyone's versions or notes.
  Every other address answers `401 {"error": "not_signed_in"}` to a request that carries a key, except
  that sections 6 and 6a say `403`. A request that carries a key is judged by the key alone: a cookie sent
  with it is ignored, so send one or the other.
- **"From the school server itself."** Making the key, and every request that carries it, goes to a
  port of its own: `http://127.0.0.1:13001`. Content Manager publishes that port on the server's
  loopback address only, so nothing on the school network can reach it. (On a server where Content
  Manager's own port is not `3001`, it is `1` followed by that port.) On any other port the answer
  is `403 {"error": "not_from_server"}`, for a good key and a bad one alike. The same answer comes
  on this port when the call did not start on the server:
  1. The caller must be the server: a loopback address, or the gateway of Content Manager's Docker
     network, which is where Docker says a call to a loopback port comes from. Behind a proxy listed
     in Content Manager's trusted-proxy setting (`AUTH_TRUSTED_PROXY_CIDRS`) it is the address that
     proxy names. No proxy should ever be pointed at this port.
  2. Every address in `X-Forwarded-For`, if there is one, must be the server too, and there must be no
     `Forwarded`, `Via`, `X-Real-IP` or `CF-Connecting-IP` header. Do not pass on the browser's headers.
  3. `Host` must be `127.0.0.1`, `localhost` or `[::1]`, with or without a port.

  Calls with a person's cookie only (sections 4, 5, 6, 6a and 8) work on port `3001` as written there. They
  also work on this port, so Classroom Navigator's server may use it for every call it makes.
- **Revoking.** A Site administrator can revoke or replace it in Content Manager (Manage → System).
  From that moment every request with the old key gets `401`, including one that was already on its
  way. Treat it like any other `401`: stop, and ask a Site administrator to press **Connect to
  Content Manager** again.
- **After a backup is restored** in Content Manager, a key that was revoked or replaced since that
  backup stays refused. The current key goes on working if the backup holds it. If it does not,
  every request gets `401`: press **Connect to Content Manager** again. A server set up as a new
  school from a copy (**Start fresh**) has no key.

## 8. Staff

```
GET /api/v1/classroom/staff
```

With a Site administrator signed in, or the school key:

```json
200
{
  "staff": [
    { "id": "6f1c2a8e-…", "name": "Jane Wanjiku", "email": "jane.wanjiku@example.org", "siteAdministrator": false, "active": true }
  ]
}
```

A teacher (not a Site administrator) gets `403`. `active` is `false` for an account that cannot sign
in (not yet approved or turned off).

**People who leave.** When an account is deleted, Content Manager keeps its name against its
permanent ID.

```
GET /api/v1/classroom/staff/{id}
```

answers `{"id": "…", "name": "Jane Wanjiku", "deleted": true}` for a deleted person, so Classroom
Navigator can still show who certified a lesson or ran a test. It keeps its own records for them
unchanged.

**Adding people offline.** Every teacher has an email address, used as their sign-in name; Content
Manager never needs to send mail to it. Email confirmation is off by default, and a Site
administrator adds teachers by typing them in or from a CSV or Excel file, then prints a sign-in
sheet with a one-time code for each (Manage → Users → Add people). No placeholder IDs are needed.

## 9. What Classroom Navigator changes

1. Replace its staff sign-in with the **Sign in** link (4.2), "who is this?" (4.3), the keep-alive
   (4.4) and Content Manager's sign-out (4.5). Retire its own staff accounts, setup codes and
   password reset.
2. Store the Content Manager person ID against classes, certifications and results; read names from
   the staff list (section 8).
3. Add **Connect to Content Manager** (section 7) and keep the key on the server only.
4. Read lesson content only through section 5, by unit and lesson ID, using the tags to stay current.
5. When showing the Official deck under the rule in section 5, show the check positions and the
   signed-in teacher's own notes beside it (section 6).
6. Mark `docs/LESSON3_READ_INTEGRATION_PROPOSAL.md` in its repository as replaced by this document.
7. Add **Note for later** on the presentation screen, hold notes until they are sent, and send them
   with section 6a, after step 4 is in place.

## 10. What Content Manager builds (after Mark agrees)

1. Sign-in hand-off: the two app buttons, the **Go to Classroom Navigator** button in the avatar menu, the
   **Classroom Navigator is installed** setting, `then=classroom`, same-host return, `/me`.
2. Names kept for deleted accounts; the staff list.
3. The school key: the key collection, **Connect to Content Manager**, revoke and replace in Manage,
   accepted only from the server itself.
4. Section 5: what is current, downloads, `202` while preparing.
5. Check positions recorded with each presentation build.
6. Teacher notes (section 6).
7. Notes for later (section 6a): first inside Content Manager (issues 1192, 1193 and 1194), then the
   address in 6a (issue 1294).

Steps 1, 3 and 4 are security-critical and ship with tests for every refusal (`401`, `403`, `404`) and
the success path.

## 11. Issue 1080, point by point

| 1080 asks | Answer |
| --- | --- |
| A1 What is current, tag format | 5.2. A tag is an opaque text; compare for equality only |
| A2 Download by lesson ID, not-ready state | 5.3. `202` with `Retry-After` while preparing |
| A3 Check positions | 5.2 `checks` |
| A4 Teacher notes, older-version flag | 6, `writtenForOlderVersion` |
| A5 School key: making, storing, header, revoking | 7 |
| B1 Starting sign-in | 4.1 and 4.2 |
| B2 "Who is this?" | 4.3 |
| B3 Sign-out both ways | 4.5 |
| B4 Keep-alive | 4.4 |
| B5 Content Manager unreachable | 4.6 |
| Offline email | 8, "Adding people offline": already covered |
| Host names | 3. Any address reaches Content Manager, but a shared sign-in needs the same host name; Content Manager always returns people to the name they used |
