# Boresha Learning: one look for Content Manager and Classroom Navigator

Teachers move between the two apps many times a day, through one sign-in and the **Go to …** button in each app's avatar menu. If the two apps look alike, teachers feel they are using one system, and they have less to learn.

This folder has everything needed to give Classroom Navigator the same look as Content Manager:

| File | What it is |
|---|---|
| `RULES.md` | These rules. |
| `boresha-look.css` | The shared stylesheet: settings (colours, sizes, spacing) and every page piece. Plain CSS, no build step, no web fonts, nothing loaded from the internet. Copied from Content Manager main (0e387f2, 2026-12-26), which already uses the Boresha colours, so the two apps match exactly. |
| `example.html` | One page that shows every piece. Open it in a browser and narrow the window to 360 px to see the phone layout. |
| `classroom-navigator-step1.css` | Gives Classroom Navigator's **current** pages the look without changing any PHP. Load it after `boresha-look.css` and after the `<style>` block in `p3_workspace/public/index.php`. |
| `logos/` | ARES and SeaVuria logos for the sign-in page (the same files Content Manager uses). |
| `icon/` | The shared Boresha tab icon: `icon.svg` and PNGs at 16, 32, 48, 180 and 512 px. |
| `pictures/` | Classroom Navigator today and with step 1, on a computer and on a 360 px phone; and the example page. |

## How to adopt it

1. **Step 1 (a small change).** Serve the two CSS files from `p3_workspace/public/` and add two `<link>` lines after the existing `<style>` block. Nothing else changes. Check the pages listed at the end.
2. **Step 2 (page by page, when a page is touched anyway).** Move the page onto the shared class names in `boresha-look.css` (`.page-heading`, `.list-table`, `.box`, `.callout`, `.counts`, `.btn`, `.form-field`). Delete the matching lines from the `<style>` block and from `classroom-navigator-step1.css`. When both are empty, the two apps share one stylesheet.
3. **When Content Manager's look changes,** we post the new `boresha-look.css`. Replacing the file is the whole update, as long as pages use the variables and never raw colours.

## The rules

### 1. Phone first: a small, cheap Android phone held upright

Most teachers will use a phone. Design and check every page at **360 × 640 px** first, then on a computer.

- **No sideways scrolling of the page, ever.** Check: on a 360 px wide window, the page is not wider than the window.
- **Tables become two-line rows** on a phone: the row's name on the first line, the other cells on the second, joined by " · " (`.list-table` does this). A grid that cannot do that, such as students × days, scrolls sideways **inside its own frame** (`.table-scroll`), never the whole page.
- **Every button, link and tick box a finger presses is at least 44 px tall** on a phone. A tick box can stay small if the label around it is 44 px.
- **Side gutters are 16 px** on a phone and 20 px on a computer.
- **Text in a field is 16 px**, so the phone does not zoom in when a teacher starts typing.
- **A page's actions wrap under its title** on a phone, never off the right edge.
- **Hard jobs can wait for a computer.** A control that is too fiddly for a phone (editing a big grid, rearranging many items) is hidden on a phone, with this line in its place: *To change this, open Classroom Navigator on a computer.* (`.computer-only`, `.phone-only`, `.computer-only-note`). Everything a teacher does in class must still work on a phone.
- **Nothing needs hover.** Anything shown on hover must also show on tap or focus.
- **Keep pages light.** No web fonts, no large images in the top bar, nothing loaded from the internet (schools are offline).

### 2. Colours: few, and each with one job

| Colour | Value | Used for |
|---|---|---|
| Top bar | gradient #123e6b → #1a5893 → #137579, white text | the top bar of every page, in both apps |
| Navy | #123d6a | page titles, app names, the selected tab's text |
| Blue | #1d5f9e (hover #174d82) | links and buttons; Classroom Navigator's own colour |
| Green | #2f7d4a (hover #256a3c) | Content Manager's own colour: its button where the two apps stand side by side; also the 4 px line under the top bar |
| Gold | #f2b544 | ONLY the short line under page titles. Never a button, never text |
| Teal | #127676 | the school's name above a page title |
| Grey text | #666 | secondary lines, hints, table headings |
| Slate | #566273 | the short introduction under a heading on the sign-in page |

- Each app's "Go to …" button carries the **other** app's colour: green *Go to Content Manager* in Classroom Navigator, blue *Go to Classroom Navigator* in Content Manager.
- **Three state colours, each with one meaning everywhere**, and always with words (never colour alone):
  - dark green #2f6b3a: Official, done, saved
  - amber #8a5a00: not finished, needs attention
  - red #b00020: delete and errors only
- No other colours. If something needs to stand out, use position, size or bold, not a new colour.

### 3. Type: the device's own font, five sizes

| Use | Size | Weight |
|---|---|---|
| Page title (one per page, navy, with the gold line under it) | 22 px on a phone to 30 px on a computer | bold |
| Section heading | 20 px | semibold |
| Group heading inside a section | 18 px | semibold |
| Body text | 16 px | normal |
| Secondary lines, hints, table headings | 14 px, grey | normal |
| Badges and tiny labels only | 12 px | semibold |

No other sizes. Line height 1.55 for body text.

### 4. Spacing and shape

- Spacing comes only from the six steps: 8, 12, 16, 24, 32, 48 px (`--app-space-1` to `-6`).
- **One corner, 6 px**, for every box, field, card and button. Fully round only for the avatar, dots and small badges.
- **One page column**, at most 960 px wide, centred. The page title starts 32 px below the top bar (24 px on a phone).
- No white cards on a grey page. The page is white; a section is a heading and its content. Use a box with a line around it only for something the teacher opens and closes, or a small group such as a count.

### 5. The top bar

- The Boresha gradient (navy blue to teal), with white text and a 4 px green line along its bottom. On the left, two lines in white: **BORESHA LEARNING** in small capitals over the **app name** in bold. Then the page links and the **avatar** (the person's initials in a white circle). No logos after sign-in: the ARES and SeaVuria logos are on the sign-in pages only (agreed 2026-12-25), which keeps the bar short.
- The avatar opens a small light menu: the person's name and email, then the **button to the other app** (in that app's colour), then the person's own links, then **Sign out** (black, not blue), then the version number.
- On a phone: the two-line name first, then the page links, wrapping if needed, with the avatar at the right edge.
- **Browser tab icon:** one shared blue "B" for the whole Boresha system, the same in both apps and on the sign-in page. Files in `icon/`. In each page's `<head>`: `<link rel="icon" href="icon.svg" type="image/svg+xml">`, `<link rel="icon" href="icon-32.png" sizes="32x32">` and `<link rel="apple-touch-icon" href="icon-180.png">`.

### 6. Page title

- Every page starts with the same heading: the school's name in teal above it where it helps, the navy title on the left with the short gold line under it, the page's one or two actions on the right (`.page-heading`, `.title-accent`).
- A grey line under the title for context, such as *Form 3 East · Mathematics* (`.page-context`).
- No help link floating above the title; put *Help* in the actions or in the top bar.

### 7. Buttons

| Kind | Looks | Use for |
|---|---|---|
| Primary (`.btn--primary`) | filled blue, bold | the ONE main action of the screen (Present, Save). At most one per screen. |
| Content Manager (`.btn--content`) | filled green, bold | only where the two apps are offered side by side, such as the sign-in page |
| Plain (`.btn`) | blue outline on light grey, fills blue on hover | other actions |
| Quiet (`.btn--quiet`) | grey outline | small repeated actions in a list, such as downloads or Open |
| Danger (`.btn--danger`) | red outline | delete only; ask before deleting |
| Compact (`.btn--compact`) | same, smaller | buttons repeated on every row of a list |
| Not available | grey | say why in the label: *Saving…*, *No changes to save* |

There are no gold buttons. Buttons are 38 px tall on a computer and 44 px on a phone. Labels are verbs that say what happens: *Print 3 papers*, not *Submit*.

### 8. Forms

- The label is **above** the field, in bold. The field is full width.
- A short grey hint under the field when needed.
- An error goes in red **under the field it is about**, saying what to do: *Type the date as 14/01/2027.*
- A tick box has its words beside it, and the whole line can be pressed (`.check`).

### 9. Tables and lists

- **List table** (`.list-table`): one thing per row. Lines between rows only, no boxes, no shaded heading row; headings in small grey text. The row's name is normal 16 px text; other cells are 14 px grey. Tick boxes on the left when rows can be chosen, with a bar under the table: *3 chosen [Clear] [Print 3 papers]*.
- **Status table** (`.status-table`): a thing and its state, with a coloured dot before the state word.
- **Counts** (`.counts`): small boxes with a grey label and a number, two across on a phone.

### 10. Open and close boxes

- Long pages are a list of closed boxes the teacher opens when needed (`<details class="box">`). The title bar is light grey and 44 px tall; the box has one thin line around it.
- Open by default only the box the teacher most likely came for.

### 11. Messages

- **Inside the page** (`.callout`): light grey with one coloured edge. Blue for information, amber for a warning, red for an error. Calm, never alarming.
- **After an action** (`.toast`): a short line at the bottom of the window, *Attendance saved.*, that goes away by itself.

### 12. Words

- Write for Kenyan high school teachers: plain everyday English, short sentences, one step per line, no unexplained jargon. Say what each step is for and what success looks like.
- **Use the same name for the same thing in both apps**: Boresha Learning, Content Manager, Classroom Navigator, **Official**, **version**, **lesson plan**, **presentation**, **check for understanding**, **Site administrator**, **Subject administrator**, **Teacher**. Never "master" or "editor".
- Sentence case for headings and buttons: *Take attendance*, not *Take Attendance*.

### 13. The sign-in page

Both apps use one sign-in page, in Content Manager, with two equal buttons to choose the app (Classroom Navigator first). It is agreed and built (Content Manager v1.23; Mark confirmed it 2026-12-26). Its top bar (Mark's choice, 2026-12-25): **Boresha Learning** in white, 30 px (24 px and centred on a phone), with the line *Guided CBE lessons and classroom tools for secondary STEM.* under it (on a phone just *Guided CBE lessons and classroom tools*, on one row), and the two logos on white tiles (40 px high, 30 px on a phone) linking to areseducation.org and www.seavuria.org. Classroom Navigator's **Sign in** sends people there and back (contract section 4). Its other signed-out pages, if any, use the same pieces (`.login-*` classes), so they look like the shared page. Until then, step 1 gives Classroom Navigator's own sign-in and setup-code pages the same kind of bar: the two-line name in the middle and the two logos on white tiles at the sides.

## Pages checked with step 1

Dashboard, Planning mode, Results and the Sign in help page, on Classroom Navigator main a883b01 (2026-12-26), at 1280 px and at 360 px. In each the page was never wider than the window. Other pages (attendance, calendar, scanning, marking, reports, slips) have their own styles in the `<style>` block that step 1 does not touch; check them before switching it on.
