# Working in the agentd coder sandbox

What an agentd coder run on the Spark can and cannot do in a Lesson3 worktree, and the workarounds
that have worked. Collected 2026-12-14 from the coders' own notes (issues 533–848). Read the section
you need. If you find a new trap, say so in your summary so the owner can add it here.

## Limits

- **Node:** the shell's default `node` is 22, so `npm` and `npx` fail with `EBADDEVENGINES`.
  `coder-check.sh` finds Node 24 itself. For anything else, first run
  `export PATH=$(ls -d $HOME/.nvm/versions/node/v24.*/bin | tail -1):$PATH`.
- **No Docker, and no Postgres unless agentd gives one.** `test:http`, e2e,
  `scripts/test-restore-db-stack.sh` and `scripts/test-update-go-back.sh` run only in CI (e2e can
  also run between rounds, see "Browser tests between coder rounds"). `test:int`
  runs here only with agentd's private database (see the next section). When a task says "run the
  e2e test", say it can't run here and give a unit or static check instead (for example
  `tests/unit/serverClientBoundary.spec.ts` for server-to-client export misuse).
- **No GitHub access.** `gh` is not signed in and `api.github.com` is blocked, so you can't fetch a
  full CI log or read comments on the task's own issue. Ask the owner with a `BLOCKED:` question
  rather than guess a value that was meant to be in a comment.
- **`/tmp` is read-only.** Use `$TMPDIR`. Keep any scratch harness there, outside the repo.
- **No shellcheck.** CI's quick job fails on SC2015 (`A && B || C` where C is not exit, return,
  echo or printf, such as `|| fail`). Write `if A; then B; else C; fi` and grep for `&&.*||` before
  you finish shell work.
- **Untracked files at the worktree root** (`.bashrc`, `.gitconfig`, `.mcp.json`, `.claude/hooks`
  and the like) are `/dev/null` devices the sandbox mounts there. Leave them alone; they are not changes.
- Only Chromium's headless shell runs. CI e2e uses `channel: 'chromium'` (full Chrome), which aborts
  here.

## Running integration tests in the coder sandbox

When agentd gives the coder its own Postgres, `npm run test:int` can run in the sandbox.

- agentd starts a private Postgres for the run. Only this run can reach it, over a Unix socket.
- agentd sets `AGENTD_DATABASE_URL` (the connection string) and `PGHOST` (the socket folder).
  The URL has the form `postgres://postgres@/lesson3?host=<socket folder>`: `host` is an absolute
  host path, the same folder as `$PGHOST`. A container that mounts `-v "$PGHOST:$PGHOST"` can use
  the URL unchanged, so it needs no `-e PGHOST` (David, 2026-12-25, #1261).
- `app/vitest.setup.ts` uses `AGENTD_DATABASE_URL` as `DATABASE_URI`. Without it, `test:int` uses
  the localhost test database in `app/test.env`, which the sandbox does not have.
- The database starts empty. The integration setup builds the schema itself (Payload's dev push),
  so there is no migration step.

To run one spec, from `app/` with Node 24 on the PATH (see Limits):

```sh
npm run test:int -- tests/int/<file>.int.spec.ts
```

HTTP tests run between rounds when agentd's named `test:http` check is on (see "HTTP tests between
rounds"). Browser tests run in CI, and between rounds when agentd's browser check is on (see
"Browser tests between coder rounds").

The sandbox has no PDF converter (Gotenberg), and agentd's database URL names a Unix socket, which
`new URL()` cannot read. The few integration tests that need either start with
`skip(inAgentdSandbox, AGENTD_SANDBOX_SKIP)` from `app/tests/helpers/agentdSandbox.ts`, so they show
as skipped here and still run in CI. Give a new test that needs the converter the same first line.

## The agentd check also runs the integration tests

When the repo has a `coder_postgres` database, agentd's check (`scripts/agentd-check.sh`) runs lint,
the type check and the unit tests, then `npm run test:int` on that database. A failing integration
test reaches the coder before the full CI run. Without a database the check runs the first three
only. The check log shows how long `test:int` took.

## A busy Spark makes local tests time out

agentd's own checks, including its check of `main` before a task starts, run on the Spark. When
the Spark is busy, tests there hit their time limits (the test's own time limit, 10 s per hook,
`spawnSync ETIMEDOUT`) although nothing is wrong. GitHub CI on the same commit is the judge: if it is green
there, a local timeout is not a failure on `main` and is no reason to change the test (#949,
#979, #1296, #1309). When a task stops, read the failures of every round, not only the last.

## HTTP tests between rounds

When `test:http` is enabled, agentd runs selected HTTP specs with no `.env`, an empty private
Postgres database, and no network. `vitest.http.config.mts` starts `npm run dev` on loopback, gives
the app and test fixtures the same database, and waits for `/` to return 307. Dev mode pushes the
schema into the empty database for fast feedback. CI still runs the production app as the gate.

These specs need CI's school socket stubs, which agentd does not start:

- `tests/http/backupJobs.http.spec.ts`
- `tests/http/backupSetup.http.spec.ts`
- `tests/http/updateJobs.http.spec.ts`

Other selected HTTP specs can run against the app agentd starts.

## Browser tests between coder rounds

With `coder_browser = true` for the repo, agentd runs the failing browser (Playwright) tests itself
after each round. It runs them in the worktree, with no network, using the same command as here:

```sh
node_modules/.bin/playwright test <files> --grep <tests> --no-deps
```

- There is no `.env`. `playwright.config.ts` starts the app with `npm run dev` and gives it
  agentd's database (`AGENTD_DATABASE_URL`), a test-only secret, and Gotenberg when it is on
  (`AGENTD_GOTENBERG_URL`). The config logic is in `tests/helpers/e2eConfig.ts`.
- The first page compile can take up to three minutes. The limit is set in the config.
- The output uses the `line` reporter, so each failure and its stack lines reach the check log.
- The plain `--list` command works here without `NODE_OPTIONS`. The config adds the two
  Node module fixes that `npm run test:e2e` gets from `--import=tsx/esm`. CI and `npm run test:e2e`
  are unchanged.

## Formatting

Format only with `npm run format`, or `npx prettier --write <file>` on single files you changed,
from `app/`. Never run Prettier on a folder (such as `npx prettier --write src`) or on Markdown. It
rewrites docs, the byte-pristine vendored generators (`src/generator/vendor`, `src/decks/vendor`)
and every migration `.json` snapshot (it cost a revert of 87 files on issue 654). If it happens,
restore each file with `git show HEAD:<path> > <path>`.

## Unit tests that fail only in the sandbox

`coder-check.sh` passes format, lint and typecheck, then some unit specs always fail here. (Commands
in this section run from `app/`.)

- every spec that builds a deck (`deck*`, `compareDecks`, `byteCheckDecksScript`): the Carlito font
  is not in `~/.fonts/carlito`;
- `corpusCheck`: tsx can't listen on its IPC pipe (`listen EPERM`). `npx tsx` fails the same way;
  `node --import tsx file.mts` works.

The count grows as deck specs are added (34 in 12 files on 2026-12-13). Confirm every failing file
is one of these, name them in your summary, and move on:

```sh
npm run test:unit 2>&1 | grep '^ FAIL' | sed 's/ >.*//' | sort | uniq -c
```

The deck specs can run with the vendored font and a temporary home (call vitest directly; `npx`
wants the real `HOME`):

```sh
mkdir -p "$TMPDIR/fh/.fonts" && cp -r src/decks/vendor/fonts/carlito "$TMPDIR/fh/.fonts/"
HOME="$TMPDIR/fh" ./node_modules/.bin/vitest run --config ./vitest.unit.config.mts <files>
```

`npx vitest run` with no config also runs the integration specs, which need Postgres. Always pass
`--config ./vitest.unit.config.mts`.

## What does work without a server

- `npm run build` in `app/` succeeds (2–3 minutes). Only `npm start` needs Postgres. A route's CSS
  is listed in `.next/server/app/<group>/<route>/page_client-reference-manifest.js`.
- `npm run generate:types` works with a dummy `PAYLOAD_SECRET` and `DATABASE_URI`.
- **Visual checks of a component:** bundle the real component with esbuild (`bundle`, `format:
  'iife'`, `jsx: 'automatic'`, the app's `tsconfig`, `nodePaths: [app/node_modules]`, `.css` loader
  `empty`), stub `next/navigation`, `next/link` or `@payloadcms/ui` with an `onResolve` plugin, and
  mark `payload` and Node built-ins `external`. Compile the real stylesheets with `sass`, open the
  page in Playwright Chromium and measure. Traps:
  - Admin pages need Payload's theme variables (`--theme-elevation-*`) and `*{box-sizing:border-box}`
    on the page, or borders vanish and sizes are wrong.
  - A `useSearchParams` stub must react to `history.replaceState`, or accordions snap back.
  - Wait about 400 ms after a keypress before a screenshot (transitions).
  - Add `<meta charset="utf-8">`, or CSS `content` markers turn to mojibake.
  - The harness can't see real page timing (hydration, scrolling), so CI may still fail.

## Shell-script tests

- `scripts/test-backup-status.sh` runs as is.
- `scripts/test-restore-db.sh` drops `TMPDIR` in its `env -i` calls. Run a temporary copy; never
  edit the real test for this:

  ```sh
  sed "s#env -i HOME=#env -i TMPDIR=\"$TMPDIR\" HOME=#" scripts/test-restore-db.sh >"$TMPDIR/trd.sh"
  RESTORE_SH="$PWD/scripts/restore-db.sh" bash "$TMPDIR/trd.sh"
  ```

- **BusyBox:** the stack tests run the ops scripts in an Alpine image, where awk, find, xargs and
  gzip are BusyBox. BusyBox awk ends a `/…/` regex at a `/` inside `[...]`; use string regexes
  (`$0 ~ "…"`). To reproduce without Docker, put wrappers such as `exec busybox awk "$@"` in the
  stub HOME's `bin` (`scripts/lib.sh` puts `$HOME/bin` first on PATH); a PATH passed through
  `env -i` is not enough.
- `docker compose pull` pulls `:latest` even with `pull_policy: missing`, so tests tag local probe
  images `…:probe`.
- `ssh-keygen -Y sign` keeps an existing `FILE.sig` without saying so when stdin is `/dev/null`.
  Always `rm -f FILE.sig` first, pass `</dev/null` (without it, it hangs), and verify afterwards.

## Integration tests that really authenticate

When review wants a real authenticated request rather than a hand-made `req.user`, call
`handleEndpoints({ config, request })` from `payload` with a `new Request('http://localhost/api/…')`
(pattern: `tests/int/presentationReferences.int.spec.ts`). For a login from a collection that does
not exist yet (a future student), add a test-only `AuthStrategy` to `payload.authStrategies` in
`beforeAll` and remove it in `afterAll` (`tests/int/nonStaffLogin.int.spec.ts`). Payload's
`beforeOperation` hooks run before collection access, so a hook that throws changes the status a
test sees. These run only in CI.

## When merging `main` conflicts on a migration

If `main` landed a migration dated after the branch's (precedent: issues 737 and 770):

1. Rename the branch's migration to a later timestamp and register it after main's in
   `app/src/migrations/index.ts`. Rename references in tests (`grep -rn <old timestamp>`).
2. Rebuild its `.json` snapshot as a 3-way merge (base = the snapshot both started from, ours,
   main's). Keep our `id`, set `prevId` to main's `id`, then format the file with prettier.
3. In `scripts/test-restore-db-stack.sh`: `LATEST_MIGRATION` = ours; add main's as its own
   `*_MIGRATION` variable in `PENDING_MIGRATIONS` before it; put main's reversal SQL after ours in
   `ONE_MIGRATION_BEHIND`.

## Review rounds

- If feedback repeats items the last round already fixed (it can, when that round stopped before its
  summary), check each item against `HEAD` before redoing anything.
- A CI failure excerpt can start mid code frame, so its first quoted line may be a neighbour of the
  failing one, and "Failing tests:" can be unrelated noise. Go by `at <spec>.ts:LINE:COL`.
