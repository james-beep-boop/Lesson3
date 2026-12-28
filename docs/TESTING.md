# Testing, local stack and E2E

Moved from `AGENTS.md` on 2026-12-13 so agents load it only when they need it. Content unchanged.

## Commands (run from `app/`)

- **Lint:** `npm run lint` (ESLint 9). **Types:** `npx tsc --noEmit -p tsconfig.json`.
- **Dead code:** `npm run knip` (part of CI's `gate`; `tests/unit/deadCode.spec.ts` runs it in
  `test:unit` too). It fails on an unused file, export, exported type or package, and on a package
  the code imports but `package.json` does not list. When it flags something you really need, use
  it, or say why in `app/knip.json` next to a narrow entry; don't add blanket ignores. An export
  kept only for a test is fine once the test imports it. The current ignores, each with its reason
  as a comment in `app/knip.json`: `@napi-rs/canvas` (used only by the vendored deck builder),
  `@payloadcms/drizzle` (a unit test loads the copy `@payloadcms/db-postgres` installs, by path) and
  exports in `app/scripts/` (a separate cleanup).
- **Tests:** `npm test` = `test:int` (Vitest, **needs a disposable test DB** — the isolated probe below) + `test:e2e` (Playwright).
  **`npm run test:unit`** (own `vitest.unit.config.mts`) runs pure DB-free unit specs in `tests/unit/`
  **locally** (no Rock) — use it for pure logic like `src/lib/substrand.ts`; it's separate from
  `test`/`test:int`.
  Under agentd, a coder can run `test:int` on agentd's private database: see `AGENTD-SANDBOX.md`.
  Agentd can also run selected `test:http` specs between rounds; see the "HTTP tests between rounds"
  section there for app startup and the specs that need CI stubs.

  ⚑ **"Locally" means a Node 24 host.** The `devEngines` gate rejects every npm invocation on any
  other major, so on a Node 25/23 machine this runs in the deps container like everything else. **Use
  the wrapper — do not hand-write the `docker run`:**

  ```bash
  scripts/in-deps.sh --network none -- npm run test:unit
  ```

- **⚑ `scripts/in-deps.sh` is the ONLY way to invoke the deps container.** It resolves the repo root
  from its own location (so it is cwd-independent — see the `app/app` trap below), mounts the
  hash-keyed `node_modules` volume, mounts the ROOT `.env.example` that `envTemplateParity.spec.ts`
  needs, and rebuilds the image only when the dependency hash moved. Everything before a literal `--`
  goes to `docker run`; everything after is the command; with no `--`, it is all command. With no
  arguments it just ensures the image.

  ```bash
  scripts/in-deps.sh npm run lint
  scripts/in-deps.sh npx tsc --noEmit -p tsconfig.json
  scripts/in-deps.sh --network none -- npm run test:unit
  ```

  Hand-writing the shape is how the root-template mount came to exist in CI and nowhere else, and how
  a base-image bump left a stale image answering as the previous Node major. Mount **one file, never
  the workspace** — a workspace mount puts `.git`, and the token a checkout persists in it, inside a
  container running third-party dev dependencies.

- **Two checks at once.** The image rebuild and the first fill of the `node_modules` volume run under
  one lock, `${TMPDIR:-/tmp}/lesson3-deps.lock`, so checks started together build the image once and
  the second waits, then reuses the result. A lock older than 15 minutes is taken over. If every later
  run says it is waiting and no build is running, a run was killed mid-build: remove the lock with
  `rmdir "${TMPDIR:-/tmp}/lesson3-deps.lock"`. Without Docker, `sh scripts/test-dev-deps-lock.sh` checks
  the lock against a stub `docker`. To check it for real after a dependency change, run
  `scripts/in-deps.sh --network none -- true` in two terminals at once: both must exit 0, and only one
  must print `building the lesson3-deps image`.

- **`test:int` on a disposable local stack** (added 2026-08-05, so the Rock is no longer the only
  option). Its own `lesson3-ci-probe_*` volumes; the seeded `lesson3_*` ones are never touched.
  **Always pass `-p`** — a bare `docker compose down -v` targets the preserved project and destroys the
  seeded dev database. Run from the repo root:

  ```bash
  # 0. ⚑ RESOLVE THE REPO ROOT FIRST. Every path below is derived from it, so the recipe is
  #    cwd-independent. This is not tidiness — see the trap note under step 4.
  ROOT=$(git rev-parse --show-toplevel) && cd "$ROOT"

  # 1. stand up an isolated postgres (own volume, own network — never touches the seeded dev db)
  #    ⚑ .env must exist: scripts/create-env.sh generates one on a fresh machine.
  docker compose -p lesson3-ci-probe up -d --wait postgres

  # 2. create the test DB inside THAT project's postgres
  docker compose -p lesson3-ci-probe exec -T postgres psql -U lesson3 -d postgres \
    -c "CREATE DATABASE lesson3_test;"

  # 3. point the TRACKED app/test.env at it (restore afterwards — step 5)
  PW=$(grep -E '^POSTGRES_PASSWORD=' "$ROOT/.env" | cut -d= -f2-)
  sed -i.bak -E "s#^DATABASE_URI=.*#DATABASE_URI=postgres://lesson3:${PW}@postgres:5432/lesson3_test#" "$ROOT/app/test.env" && rm "$ROOT/app/test.env.bak"

  # 4. run — note `-e NODE_ENV=test` goes to `docker run` (before the `--`), NOT to `compose up`
  scripts/in-deps.sh --network lesson3-ci-probe_default \
    --env-file "$ROOT/.env" -e NODE_ENV=test -- npm run test:int

  # 5. restore the tracked file and PROVE it
  git -C "$ROOT" checkout -- app/test.env && git -C "$ROOT" diff --exit-code -- app/test.env
  ```

  ⚑ **Step 0 exists because `$PWD/app` in step 4 destroyed a working day.** Run from inside `app/`,
  `-v "$PWD/app:/app"` resolves to `<root>/app/app` — and Docker **CREATES a missing host bind
  source**, so it silently mints `<root>/app/app/node_modules`. Next.js prefers a root-level `./app`
  over `./src/app`, so `next build` then emits a build with **zero application routes** and exits 0;
  the served app 500s every request with a `ChunkLoadError` that points at the bundler. Git cannot
  track an empty directory, so `git status` stays clean and the Rock and CI never see it.
  `scripts/in-deps.sh` now owns the mount and derives the root from its own location, so the trap is
  unreachable through the wrapper; `$ROOT` still matters for steps 2–5, and
  `npm run check:approuter` (below) is the net under all of it.

  The container joins the probe's network and reaches postgres by service name; the probe's postgres
  publishes **no host port**, so a host-side `psql`/`DATABASE_URI=localhost` will not reach it.
  - ⚑ `-e NODE_ENV=test` is required on the `docker run` in step 4. The repo-root `.env` is the
    Compose stack's and carries `NODE_ENV=production`, under which Payload runs migrate-mode and
    `push` is OFF — so an empty test DB gets no schema and the run dies on `relation "lesson_plans"
does not exist`. CI never hits this because its synthetic `.env` omits `NODE_ENV` entirely. **This
    is an environment mismatch in how the run is invoked, NOT a schema defect and NOT an argument for
    enabling push in production**, where it would let the running app mutate the live schema.
  - Teardown when finished: `docker compose -p lesson3-ci-probe down -v --remove-orphans` (safe — the
    `-p` scopes `-v` to the probe's own volumes).
  - A long session eventually exhausts the shared daily rate-limit budgets in the test DB and unrelated
    specs start failing (`forgotPasswordGlobal:all`). Reset with
    `docker compose -p lesson3-ci-probe exec -T postgres psql -U lesson3 -d lesson3_test -c "DELETE FROM rate_limit_counters WHERE bucket_key LIKE '%Global:all';"`

- **Build:** `npm run build` (`next build`, needs a database). Use the pinned dependency container
  against a disposable local stack or CI; the Rock is not required.
- **Codegen (run in the pinned Node 24 deps image):** `npm run generate:types`, `npm run generate:importmap` —
  commit the output. The local CLIs can break on newer Node.

## Traps when writing tests

Each of these cost an agentd coder a review round.

- **PDFs are never byte-reproducible.** Gotenberg gives different bytes for the same DOCX each
  time (its `CreationDate` and `/ID` change). Never pin a PDF hash or a PDF byte golden: pin the DOCX
  bytes and check the PDF by its text, links and page count, as `compare-gotenberg-rock.sh` does
  (#903, #911).
- **Manage accordion (unit):** a spec that renders the real `AccordionProvider` and clicks panels
  must mock `useSearchParams` so it re-renders when `history.replaceState` runs, as
  `tests/unit/manageLazyPanels.spec.tsx` does with `useSyncExternalStore`. A plain
  `new URLSearchParams(window.location.search)` mock silently undoes the first click after mount.
- **Manage is a frontend page (`/manage`, issue 1116).** Its styles are `src/app/app-manage.scss`, not
  `custom.scss`, and its messages come from `components/Notices.tsx`, so a Manage spec needs no
  `@payloadcms/ui` mock; `tests/unit/managePage.spec.tsx` fails if a Manage component imports it.
  `tests/e2e/manageLayout.e2e.spec.ts` compares Manage with the lesson page at 1280 and 390 px. A test
  that needs a page Payload draws must open an editor
  (`/admin/collections/lesson-bundle-versions/<id>`): `/admin` only redirects to `/manage`.
- **Hand-made `@payloadcms/ui` mocks (unit):** many specs, including all `lessonControls*.spec.tsx`,
  mock `@payloadcms/ui` by hand. When a component (or a child, such as `EditJumpNav`) starts using
  another Payload hook, add it to the mock in every spec that renders it
  (`grep -l "vi.mock('@payloadcms/ui'" tests/unit`).
- **Calling an endpoint handler directly (int):** `req.url` is read-only, so pass the path and query
  as `createLocalReq({ user, urlSuffix: '/api/…?x=1' }, payload)`, then set `req.query` and
  `req.routeParams` yourself (see `tests/int/narrowVersionReads.int.spec.ts`). Pick the right user:
  a Teacher without editing access can read only a plan's Official version.

## Local stack (browser-verify UI **before** it ships)

UI defects are invisible to `tsc`, ESLint and the unit suite — three in the button-system batch
reached the deployed site because there was no local stack (DECISIONS 2026-07-30). There is one now.

```bash
scripts/create-env.sh                                                               # once per machine — creates .env with random secrets
docker compose -f docker-compose.yml -f docker-compose.local.yml run --rm migrate  # first run only
scripts/dev-seed.sh                                                                # logins + one lesson plan
scripts/dev-server.sh                                                              # then browse localhost:3000
```

Sign in at `http://localhost:3000/login` as `editor@local.test` / `local1234` (also `siteadmin`,
`subjectadmin`, `teacher` at the same domain and password). `.claude/launch.json` → `lesson3-dev`
runs the same dev-server script. Both scripts start Postgres themselves, so there is no separate
`up -d postgres` step.

- ⚑ **Both scripts run in the `lesson3-deps` CONTAINER, not on the host node**, and that is not a
  preference: the `devEngines` gate in the stack conventions above rejects every npm invocation on a
  host whose Node major isn't 24, which is why `cd app && npx payload run …` — what the seed step
  used to say — could not work either. `scripts/dev-server.sh`'s header carries the full failure
  trace and ties it to #214; DECISIONS 2026-08-12 has the decision.
- To exercise the **public library** locally, pass both switches — it refuses to boot with only the
  first, by design (`src/lib/publicLibrary.ts`). ⚑ `SERVER_URL` also turns on strict CSRF and Secure
  cookies, which do not suit plain-HTTP localhost, so expect to work on the public pages while
  signed out (`app/.env.example` explains the trade):

  ```bash
  PUBLIC_LIBRARY_ENABLED=1 SERVER_URL=http://localhost:3000 scripts/dev-server.sh
  ```

- `docker-compose.local.yml` publishes Postgres on **127.0.0.1:55432** and is **opt-in via `-f`**. It
  is deliberately NOT named `docker-compose.override.yml`, which Compose auto-loads on every
  invocation _including_ `scripts/deploy.sh` — that would silently publish the database on the Rock.
- `app/.env` (gitignored, host-only) must point at that port — it serves the host-side tools
  (`psql`, `test.env` juggling), not the dev server, which reads the root `.env` and reaches
  `postgres:5432` over the compose network like every other container.
- `scripts/seed-local-dev.ts` **refuses to run unless `DATABASE_URI` is localhost** — it creates
  accounts with a known password, so it must be impossible to aim at a shared database.
- ⚠ A stale `app/.next` can serve **empty bodies with a 200** after a big change
  (`Invariant: missing bootstrap script`). That reads as working. `rm -rf app/.next` and restart.

### E2E tests against the local stack

`test:e2e` runs Playwright + Chromium. agentd can also run the browser tests between coder rounds
with the plain `playwright test` command; see `docs/AGENTD-SANDBOX.md`. The `lesson3-deps` image is
Alpine (musl); Playwright needs glibc, so CI and local E2E both use the separate `lesson3-e2e` image
built from the `e2e` stage of `app/Dockerfile`. Build it once (or after lockfile changes):

```bash
docker build --target e2e -t lesson3-e2e ./app
```

With the dev server running (`scripts/dev-server.sh`), run Playwright in a second terminal. On
Linux (including the Spark), `--network host` lets the container reach the host's published port 3000:

```bash
docker run --rm --network host \
  -v "$PWD/app:/app" \
  -e E2E_BASE_URL=http://localhost:3000 \
  lesson3-e2e npm run test:e2e
```

On macOS, replace `--network host` with `--add-host host.docker.internal:host-gateway` and set
`E2E_BASE_URL=http://host.docker.internal:3000`.

⚑ E2E fixtures seed accounts directly into the database via `DATABASE_URI`. The container must
reach the test database (published on `127.0.0.1:55432` by `docker-compose.local.yml`), so set
`DATABASE_URI=postgres://lesson3:<password>@host.docker.internal:55432/lesson3` (or use
`--network host` on Linux so `localhost:55432` resolves). The `lesson3-e2e` and `lesson3-deps`
images cannot share a `node_modules` volume (different libc), so an anonymous volume is correct here.

## Big-school test data (throwaway databases only)

`app/scripts/make-big-school.ts` fills a **new, empty, throwaway database** with a school after two
years, so slow pages show up before teachers find them (#947; the timing run that uses it is the
follow-up issue). ⚑ Never point it at a real installation. It refuses to run unless `NODE_ENV` is
`production` (in any other mode Payload changes the database's tables before the script can check
them) and unless the database has no accounts and no lesson plans, checked before the app's
start-up hook writes anything (`app/scripts/lib/bigSchool.ts` and `bigSchoolDb.ts`, pinned by
`tests/unit/bigSchool.spec.ts` and `tests/int/bigSchoolDb.int.spec.ts`).

What it makes, with the defaults:

- Biology Grades 10, 11 and 12, each `make-full-grade.ts --units 67 --lessons 728 --picture-mb 0.05
--grade N --quick-checks`, imported with the folder import: 201 lesson plans, 2,184
  presentations, and a Quick Check and an answer key for every lesson.
- 1 Site administrator, 1 Subject administrator per subject-grade, 150 Teachers; every third Teacher
  has editing access in one subject-grade.
- For every third plan and every third presentation, 5 more saved versions by those people; the
  third becomes Official. 3 private drafts for each Teacher with editing access.
- Usage counts for 104 weeks across all plans and lessons; 200 forum topics with 10 replies each;
  500 messages, most of them read.

It prints how long each step took and the counts. Every account it makes uses
`BIG_SCHOOL_PASSWORD` or a random password printed at the end (`siteadmin@big-school.test`,
`subjectadmin10@big-school.test`, `teacher001@big-school.test` …).

The Quick Checks, answer keys and presentation pictures are files under `ARTIFACT_CACHE_DIR`, not
rows. The commands below keep them in the throwaway Docker volume `lesson3-big-school-files`, mounted
at `/var/cache/lesson3`. ⚑ Whatever serves this database must mount the same volume at the same
`ARTIFACT_CACHE_DIR`, or every download fails though the rows are there: start the app with the same
`"${big[@]}"` options (last block below).

From the repo root, on the probe's own Postgres (as for `test:int` above; the seeded `lesson3_*`
volumes are never touched):

```bash
ROOT=$(git rev-parse --show-toplevel) && cd "$ROOT"
docker compose -p lesson3-ci-probe up -d --wait postgres
docker compose -p lesson3-ci-probe exec -T postgres psql -U lesson3 -d postgres \
  -c "CREATE DATABASE lesson3_big_school;"
PW=$(grep -E '^POSTGRES_PASSWORD=' "$ROOT/.env" | cut -d= -f2-)
big=(--network lesson3-ci-probe_default --env-file "$ROOT/.env" -e NODE_ENV=production
  -e SERVER_URL= -e PUBLIC_LIBRARY_ENABLED=
  -v lesson3-big-school-files:/var/cache/lesson3 -e ARTIFACT_CACHE_DIR=/var/cache/lesson3
  -e DATABASE_URI="postgres://lesson3:${PW}@postgres:5432/lesson3_big_school")
scripts/in-deps.sh "${big[@]}" -- npx payload migrate
scripts/in-deps.sh "${big[@]}" -- npx payload run scripts/make-big-school.ts
```

`-e SERVER_URL=` and `-e PUBLIC_LIBRARY_ENABLED=` stop a public `.env` from refusing to start on a
database with no accounts. Options go after a second `--`, for example a quick small run:
`… make-big-school.ts -- --grades 10 --units 3 --lessons 30`.

To browse or time it, serve a production build on the same database and files, in the same shell:

```bash
scripts/in-deps.sh "${big[@]}" -e SERVER_URL=http://localhost:3000 -p 3000:3000 -- \
  sh -c 'npm run build && npm run start'
```

To build again, drop the database (`DROP DATABASE lesson3_big_school;`) and the files
(`docker volume rm lesson3-big-school-files`), then repeat from `CREATE DATABASE`. Teardown is the
probe's usual `docker compose -p lesson3-ci-probe down -v --remove-orphans`, plus
`docker volume rm lesson3-big-school-files`.

## Timing every page (big-school data)

`app/scripts/bench-pages.mjs` signs in as each user type (Site administrator, Subject administrator,
Teacher with editing access, Teacher) and times every main page on the big-school data (#948): time
to first byte (median of 3 runs after one warm-up), time to the last byte, and the number of SQL
queries each request ran. Then, as the Site administrator, it types into the heavy pages' text boxes
and reports the time per keystroke at CPU throttle 1× and 4× (4× is about a cheap Android phone).
It prints two tables, slowest first, and writes the same numbers as JSON. The settings are in the
script's header. ⚑ Throwaway stacks only, like the data itself.

The query count comes from the app: with `QUERY_COUNT=1` it writes one `query count` log line per
request (`app/src/lib/queryCount.ts`). Off, which is the default, it does nothing at all. `RENDER_TIMINGS`
records then carry `queries` as well.

From the repo root, in the same shell as "Big-school test data" above (it needs `"${big[@]}"` and
the password that `make-big-school.ts` printed). Build the `lesson3-e2e` image first (see "E2E tests
against the local stack").

```bash
BENCH_DIR=$(mktemp -d) && chmod 777 "$BENCH_DIR"
# 1. Serve a production build with query counting on, its log in a file. Leave it running.
scripts/in-deps.sh "${big[@]}" -e SERVER_URL=http://localhost:3000 -e QUERY_COUNT=1 \
  -p 3000:3000 -- sh -c 'npm run build && npm run start' > "$BENCH_DIR/server.log" 2>&1 &
until curl -fsS -o /dev/null http://localhost:3000/login; do sleep 10; done
# 2. A ZIP for the Upload ARES files password box: Grade 10 again with other pictures, so the check
#    finds presentations to replace (the box only shows then).
scripts/in-deps.sh -v "$BENCH_DIR:/bench" -- npx tsx scripts/make-full-grade.ts \
  --out /bench/grade-10-again --zip --units 67 --lessons 728 --seed big-school-10 --grade 10 \
  --quick-checks --picture-mb 0.06
# 3. Time it.
docker run --rm --network host -v "$PWD/app/scripts:/app/scripts:ro" -v "$BENCH_DIR:/bench" \
  -w /app -e BENCH_PASSWORD='<the printed password>' -e BENCH_SERVER_LOG=/bench/server.log \
  -e BENCH_OUT=/bench/bench-pages.json -e BENCH_ZIP=/bench/grade-10-again.zip \
  lesson3-e2e node scripts/bench-pages.mjs
```

Without `BENCH_ZIP` the password box is skipped; if the check finds nothing to replace, the script
says so for that box. Each person's version edit page is the plan with the most presentations that
they may edit. A Teacher is sent away from Manage and the version edit page, and gets 403 from the
usage report, as does a Teacher with editing access; those rows measure that answer, shown with its
target. Any other answer than the expected one, or a timed request with no `query count` line from
this run, is marked in the table and makes the command exit 1. Typing deletes its text again after
each CPU rate, so every rate types into the same box state. Stop the app with `docker ps` and
`docker stop`, then tear down as for the big-school data.

### Baseline

First run: 2026-12-19, main `e154abf`, full default `make-big-school.ts` data (201 lesson plans,
536 plan versions, 2,184 presentations, 5,824 presentation versions, 154 accounts, 234,240 usage
rows; built in 18.3 min). Cloud container, 4 cores, 15 GB, local Postgres 16, the standalone
production server (`.next/standalone/server.js`) with `QUERY_COUNT=1`. Not the Rock: compare later
runs with the same machine. The start-up warm-up job was still preparing presentations during the
run, so some numbers include that competition, as a real school's first hours would.

Runs after this one go below it, with date, commit and machine.

| Page | User type | Status | Time to first byte (ms) | Whole page (ms) | SQL queries |
| --- | --- | --- | ---: | ---: | ---: |
| Usage report (all time) | Subject administrator | 200 | 3861 | 3909 | 10 |
| Usage report (all time) | Site administrator | 200 | 3843 | 3847 | 6 |
| Manage | Site administrator | 200 | 3225 | 3267 | 51 |
| Manage | Subject administrator | 200 | 1361 | 1388 | 86 |
| Lessons | Teacher with editing access | 200 | 633 | 645 | 37 |
| Lessons | Site administrator | 200 | 516 | 561 | 24 |
| Lessons | Subject administrator | 200 | 504 | 511 | 33 |
| Version edit page (11 presentations) | Subject administrator | 200 | 467 | 501 | 60 |
| Version edit page (11 presentations) | Teacher with editing access | 200 | 406 | 438 | 58 |
| Lessons | Teacher | 200 | 375 | 378 | 24 |
| Manage | Teacher with editing access | 200 | 316 | 330 | 59 |
| Lesson page (10 presentations) | Subject administrator | 200 | 215 | 283 | 42 |
| Version edit page (11 presentations) | Site administrator | 200 | 186 | 286 | 31 |
| Lesson page (10 presentations) | Teacher with editing access | 200 | 185 | 198 | 44 |
| Lesson page (10 presentations) | Teacher | 200 | 164 | 179 | 34 |
| Lesson page (11 presentations) | Subject administrator | 200 | 161 | 176 | 40 |
| Lesson page (11 presentations) | Site administrator | 200 | 154 | 180 | 32 |
| Lesson page (11 presentations) | Teacher with editing access | 200 | 149 | 177 | 42 |
| Lesson page (11 presentations) | Teacher | 200 | 146 | 161 | 34 |
| Lesson page (10 presentations) | Site administrator | 200 | 142 | 167 | 32 |
| Version edit page (no editing access) | Teacher | 307 → /admin/unauthorized?redirect=%2Fadmin%2Fcollections%2Flesson-bundle-versions%2F201%3Fedit%3D1 | 132 | 135 | 24 |
| Manage | Teacher | 307 → /admin/unauthorized | 129 | 132 | 24 |
| Discussions | Teacher | 200 | 75 | 111 | 23 |
| Messages | Subject administrator | 200 | 65 | 66 | 27 |
| Guide | Subject administrator | 200 | 65 | 68 | 23 |
| Messages | Teacher | 200 | 62 | 63 | 22 |
| Discussions | Subject administrator | 200 | 61 | 62 | 29 |
| Messages | Teacher with editing access | 200 | 57 | 58 | 29 |
| Discussions | Teacher with editing access | 200 | 55 | 56 | 31 |
| Guide | Teacher with editing access | 200 | 54 | 56 | 23 |
| Guide | Teacher | 200 | 52 | 54 | 12 |
| Messages | Site administrator | 200 | 42 | 50 | 23 |
| Discussions | Site administrator | 200 | 37 | 44 | 19 |
| Guide | Site administrator | 200 | 37 | 46 | 16 |
| Usage report (all time) | Teacher with editing access | 403 | 6 | 6 | 4 |
| Usage report (all time) | Teacher | 403 | 5 | 6 | 2 |

Typing (`BENCH_PARTS=typing`). ⚑ The run first marked every account's tour as seen
(`users.tour_seen_at`, `site_welcome_read`, `users_editing_tours_seen`): `bench-pages.mjs` does not
dismiss the onboarding tour, whose dialog otherwise blocks every text box. `BENCH_ZIP` was not set.

| Text box | 1× median / p90 / max (ms) | 4× median / p90 / max (ms) |
| --- | ---: | ---: |
| Lessons: search | 40 / 56 / 136 | 248 / 496 / 688 |
| Manage: delete a presentation, search | <16 / <16 / 40 | 16 / 32 / 112 |
| Manage: Add people, first name | <16 / <16 / <16 | 16 / 16 / 24 |
| Upload ARES files: password, after checking a big ZIP | skipped (set BENCH_ZIP) | skipped (set BENCH_ZIP) |

What stands out (`RENDER_TIMINGS=1`, slowest render of each page):

- **Manage, Site administrator, 3.2 s:** `presentations.versions` 3,071 ms. `findSeriesVersions`
  (`lib/personalVersions.ts`) still reads every Not Official presentation version with
  `spec.lesson_title_short` (~3,600 here) for the closed cleanup list. #938 fixed the case where
  nearly every version is Official, not a school after two years of edits.
- **Usage report (all time), 3.8 s:** the usage rows are added up in JavaScript (`lib/usageReport.ts`).
- **Lessons, 0.4-0.7 s:** `officialVersions` (the two whole deliverable groups) and
  `attachmentLayouts`. The search box takes 248 ms per key at 4× CPU (median; 688 ms max).


### 2026-12-20, main `ed4eb6b` (after #1020, #1021, #1024)

Same data, built the same way (identical counts; 22 min), on the same kind of cloud container (4 cores,
15 GB, local Postgres 16, standalone production server, `QUERY_COUNT=1`, tours marked seen as above).
All four parts of `bench-pages.mjs` ran; `BENCH_ZIP` was not set. The start-up warm-up job was again
running, so expect ±100 ms noise on the sub-second rows.

The pages these changes were for, before (baseline above) and after:

| Page | User type | Before: first byte (ms) | After: first byte (ms) | After: SQL queries |
| --- | --- | ---: | ---: | ---: |
| Usage report (all time) (#1020) | Site administrator | 3843 | 340 | 12 |
| Usage report (all time) (#1020) | Subject administrator | 3861 | 773 | 18 |
| Manage, every panel closed (#1024) | Site administrator | 3225 | 216 | 49 |
| Manage, every panel closed (#1024) | Subject administrator | 1361 | 1286 | 88 |
| Lessons (#1021) | Site administrator | 516 | 508 | 20 |
| Lessons (#1021) | Teacher with editing access | 633 | 522 | 35 |

Every other page stayed within about 200 ms of the baseline and answered as expected.

The wait after opening each Manage panel that now reads its rows only when opened (#1024), median of 3
after one warm-up, slowest first:

| Panel opened | User type | Status | Rows | Wait for rows after opening (ms) | SQL queries |
| --- | --- | --- | ---: | ---: | ---: |
| Presentations → Delete individual versions | Site administrator | 200 | 3640 | 3557 | 7 |
| Presentations → Delete individual versions | Subject administrator | 200 | 1215 | 1126 | 18 |
| Supporting documents → Documents without a lesson | Site administrator | 200 | 0 | 790 | 6 |
| Presentations → Delete a presentation (all versions) | Site administrator | 200 | 2184 | 457 | 8 |
| Supporting documents → Documents without a lesson | Subject administrator | 200 | 0 | 375 | 11 |
| Presentations → Documents without a lesson | Site administrator | 200 | 0 | 290 | 6 |
| Lesson plans → Delete individual versions | Site administrator | 200 | 335 | 246 | 7 |
| Lesson plans → Delete individual versions | Subject administrator | 200 | 115 | 201 | 18 |
| Lesson plans → Delete a plan (all versions) | Site administrator | 200 | 201 | 157 | 7 |
| Presentations → Documents without a lesson | Subject administrator | 200 | 0 | 152 | 10 |
| Replaced plans and presentations | Site administrator | skipped (not on the page: nothing in it) | – | – | – |

Typing:

| Text box | 1× median / p90 / p95 / max (ms) | 4× median / p90 / p95 / max (ms) |
| --- | ---: | ---: |
| Manage: delete a presentation, search | <16 / <16 / 24 / 24 | 16 / 24 / 32 / 32 |
| Lessons: search | <16 / <16 / 48 / 48 | 16 / 16 / 16 / 16 |
| Manage: Add people, first name | <16 / <16 / <16 / <16 | 16 / 16 / 16 / 16 |

What stands out:

- **Manage for a Site administrator is 15× faster closed**, but the cost moved, not vanished: opening
  **Presentations → Delete individual versions** waits 3.6 s for its 3,640 rows (the old
  `findSeriesVersions` read). For a Subject administrator, Manage closed is unchanged at 1.3 s; that
  time is spent outside the moved panels.
- **Usage report:** 11× faster for a Site administrator and under the 0.5 s target; 5× faster for a
  Subject administrator but still 0.77 s, above the target.
- **Lessons search** at 4× CPU went from 248 ms to 16 ms per key (#1021).
- The **Replaced plans and presentations** panel only shows when something has been replaced, which
  this data never does, so it was not timed. Before this run, a missing panel made `bench-pages.mjs`
  crash (the unanswered wait for its rows was rejected with no handler); it now reports it as skipped.
