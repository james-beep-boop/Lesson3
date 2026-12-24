# Content Manager

Content Manager is the lesson-plan library of the **ARES** system for Kenyan secondary schools. The
lesson plans, presentations and supporting documents in it are written by
[ARES Education](https://areseducation.org) and [Seavuria](https://www.seavuria.org) for Kenya's
Competency-Based Education (CBE) curriculum.

Content Manager runs on a small server inside each school, so teachers can use it on the school
Wi-Fi even when the internet is down. It is built to work well on a phone as well as on a computer.
It is also built so that teachers at different Kenyan schools can later share their own versions of
lesson plans with each other; that sharing is planned but not built yet.

Content Manager works closely with **Classroom Navigator**, a separate ARES app on the same school
server (see [below](#classroom-navigator)).

`Lesson3` is only the name of this repository. The program is called **Content Manager** everywhere
people see it.

## What a school gets

- **Lesson plans** from ARES, uploaded once. Each one starts as version 1.0.0.
- **Presentations** for each lesson, and **supporting documents** such as Quick Checks and Answer
  Keys, shown on the lesson's page.
- **Word and PDF downloads** of any version, laid out exactly like ARES's own documents.
- **Versions that never change.** Every save makes a new, numbered version. One version of each plan
  is marked **Official**, and that is the one teachers see first.
- **A discussion forum** for the school's teachers. Administrators can switch it off.
- **Easy accounts.** Administrators add teachers from a list and print sign-in sheets for them.
- **Usage counts.** Content Manager counts how often each lesson and document is opened and used,
  week by week. It counts numbers only, never what one teacher did. Administrators see the counts in
  **Manage → Usage** and can download them. The counts are meant to feed the usage data that ARES
  collects from its schools; sending them to ARES automatically is not built yet.
- **Backups every night**, locked with a password, to the server's own disk and to a USB drive.
- **Updates from the browser**, from the internet, a USB key or a phone.

## Who does what

Content Manager has three kinds of user:

- **Teacher.** Reads lesson plans, presentations and documents, downloads them, and takes part in the
  forum. A teacher can also be given **editing access** for a subject and grade, to change the wording
  of those plans.
- **Subject-grade administrator.** Looks after one subject in one grade, for example Biology Grade 10:
  decides who has editing access there, changes the structure of plans, and marks versions Official.
- **Site administrator.** Looks after the whole school: accounts, uploads, settings, backups and
  updates.

The full rules are in [`docs/AUTHORIZATION-AND-NAMES.md`](docs/AUTHORIZATION-AND-NAMES.md) and
[`SPEC.md`](SPEC.md) §8.

## Classroom Navigator

[Classroom Navigator](https://github.com/markknit/ares-classroom-management-system) (a private
repository) is ARES's app for running classes. It runs offline on the same school server
(`ares.local`) and handles class and lesson progress, teachers' access to the approved materials, and
the scoring and reporting of paper PRE and POST quizzes. ARES builds and looks after it.

The two apps split the work like this:

- **Content Manager** keeps the lesson content, decides who may edit it and which version is
  Official, and keeps the staff accounts. Teachers sign in once, with their Content Manager account,
  and Classroom Navigator uses that sign-in, so it keeps no passwords.
- **Classroom Navigator** reads the Official lesson plans, presentations and documents from Content
  Manager when it needs them, and keeps no copies of its own. It will also show a teacher's own
  presentation notes beside the Official version. Students exist only in Classroom Navigator.

The agreed technical contract between the two apps is
[`docs/CLASSROOM-MANAGER-API.md`](docs/CLASSROOM-MANAGER-API.md). Parts of it are built; the rest is in
progress.

## Where to start

| You are… | Read |
| --- | --- |
| A teacher or administrator using Content Manager | The **Guide** inside the program, or [`USER_GUIDE.md`](USER_GUIDE.md) |
| A technician setting up or looking after a school server | [`docs/LOCAL-SERVER-DEPLOYMENT.md`](docs/LOCAL-SERVER-DEPLOYMENT.md), then [`docs/OPS.md`](docs/OPS.md) |
| A developer or coding agent changing the code | [`AGENTS.md`](AGENTS.md), then the parts of [`SPEC.md`](SPEC.md) you are changing |

## Install on a school server

Full steps, checks and handover list: [`docs/LOCAL-SERVER-DEPLOYMENT.md`](docs/LOCAL-SERVER-DEPLOYMENT.md).
Read it before you install. The short version:

- **You need:** a 64-bit Linux server (x86-64 or ARM64) with Docker Compose, `curl`, `openssl`, `tar`,
  `sha256sum`, and the OpenSSH client (`ssh-keygen`), used to check that updates are genuine. Your
  account must be able to run `docker` without `sudo`. You do not need Git, Node.js or npm.
- **Install:** change `SERVER_LAN_IP` in the last line to the server's address on the school network,
  then run:

```bash
workdir="$(mktemp -d)" && cd "$workdir"
curl -fLO https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-online-deploy.tar.gz \
  -fLO https://github.com/james-beep-boop/Lesson3/releases/latest/download/lesson3-online-deploy.tar.gz.sha256 &&
sha256sum -c lesson3-online-deploy.tar.gz.sha256 &&
tar -xzf lesson3-online-deploy.tar.gz &&
sudo mkdir /srv/content-manager &&
sudo chown "$USER":"$(id -gn)" /srv/content-manager &&
cp -a lesson3-deploy/. /srv/content-manager/ &&
cd /srv/content-manager &&
LESSON3_URL=http://SERVER_LAN_IP:3001 ./install.sh
```

- **What you should see:** the checksum line says `OK`, and the installer ends by printing an address
  ending in `/login`.
- **First sign-in:** there is no ready-made username or password. Open the `/login` address from
  another computer on the school network. It shows **Create the first Site administrator**. Fill it
  in, then add a second Site administrator so the school is never locked out.
- **Before handover:** set the school name, set up backups, upload the ARES lesson ZIP, and check that
  a lesson downloads as Word and PDF. The manual lists each step.
- **Later updates:** a Site administrator applies a new **program release** in the browser, from
  **Manage → System → Update Content Manager**, from a phone, a USB key or the server image, or from
  the internet on a school that has it. A technician can also update from the terminal
  ([`docs/OPS.md`](docs/OPS.md) → "Update Content Manager"). New **lesson plans** are uploaded in
  **Manage**. Updating the program does not change the lesson plans.

Do not pipe a downloaded script straight into a shell. Use `scripts/deploy.sh` and
[`docs/ROCK5B-SETUP.md`](docs/ROCK5B-SETUP.md) only for the developers' own test server; they are not
the way to install a school server.

## How it is built

- **Node.js and TypeScript** from end to end. There is no second language on the main path.
- **[Payload CMS](https://payloadcms.com) on Next.js, with Postgres**: data model, sign-in,
  permissions down to single fields, versions, admin screens and API.
- **Word files come from ARES's own generator** (`cbe-generation-system`, using the `docx` npm
  package), copied unchanged into [`app/src/generator/vendor`](app/src/generator/vendor) and run inside
  the app. **PDFs** are that Word file converted by a Gotenberg container, never a second layout.
- **Docker containers** for the app, Postgres and Gotenberg. Releases publish ready-built x86-64 and
  ARM64 images to GitHub Container Registry.

**Why this design:** ARES lesson plans are structured data, and ARES's Node generator turns that data
into the approved Word layout. Keeping the data and reusing that generator is the only way to get the
same Word file. So teachers edit the data, never the document, and Word and PDF files are rebuilt from
it. Full reasoning: [`SPEC.md`](SPEC.md) §0.

## For developers

Commands run from `app/` with Node 24 (pinned in `.nvmrc`). On a machine without Node 24, run them
through the dependency container with `scripts/in-deps.sh`.

```bash
npm run lint                     # ESLint
npm run format:check             # Prettier
npx tsc --noEmit -p tsconfig.json  # types
npm run test:unit                # fast unit tests
```

Integration, HTTP and browser tests need a throwaway database. Follow
[`docs/TESTING.md`](docs/TESTING.md) exactly: a careless `docker compose down -v` deletes the seeded
development database. `main` is protected; every change goes branch → pull request → green `gate`
check → merge.

| Folder | What is in it |
| --- | --- |
| `app/` | The Payload / Next.js application, its tests and migrations |
| `deploy/` | What ships to school servers: installer, updater, backup and timer units |
| `scripts/` | Build, release, backup, restore and test helpers |
| `gotenberg/` | The PDF converter image |
| `docs/` | Manuals, plans, decisions and history |

## Documents

- [`SPEC.md`](SPEC.md): the specification. It wins over every other document.
- [`AGENTS.md`](AGENTS.md): working rules for developers and coding agents (`CLAUDE.md` adds a few for
  Claude only).
- [`USER_GUIDE.md`](USER_GUIDE.md): how teachers and administrators use Content Manager.
- [`docs/LOCAL-SERVER-DEPLOYMENT.md`](docs/LOCAL-SERVER-DEPLOYMENT.md): installing a school server.
- [`docs/OPS.md`](docs/OPS.md): looking after a school server (backups, updates, restore).
- [`docs/TESTING.md`](docs/TESTING.md): tests, the local stack and browser tests.
- [`docs/RELEASING.md`](docs/RELEASING.md): making a release.
- [`docs/CLASSROOM-MANAGER-API.md`](docs/CLASSROOM-MANAGER-API.md): how Classroom Navigator
  signs teachers in and reads lesson content from Content Manager.
- [`docs/AUTHORIZATION-AND-NAMES.md`](docs/AUTHORIZATION-AND-NAMES.md): user types, who can do what,
  and the words to use.
- [`docs/EXTERNAL-DEPENDENCIES.md`](docs/EXTERNAL-DEPENDENCIES.md): the ARES generator and data format
  this app depends on.
- [`docs/DECISIONS.md`](docs/DECISIONS.md) and [`docs/CHANGELOG.md`](docs/CHANGELOG.md): dated
  decisions and build history.

## Licence

**MIT**, see [`LICENSE`](LICENSE). It matches Payload CMS, which this project is built on. The copied
ARES generator is also MIT under its own copyright; its licence is kept at
[`app/src/generator/vendor/LICENSE`](app/src/generator/vendor/LICENSE), with source and version
details in [`NOTICE`](NOTICE).

The lesson plans and other teaching materials are content, not code, and the MIT licence does not cover
them. They belong to ARES Education and Seavuria, and the Word files carry their own licence notice.
