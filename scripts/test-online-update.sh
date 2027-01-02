#!/usr/bin/env bash
# Deterministic updater transactions. All Docker, HTTP, backup and sleep calls are local stubs.
set -euo pipefail

stub_fail() { echo "STUB FAILURE: $*" >&2; exit 90; }
# The go-back copy's stand-in for a database dump: the stub database's state when it was taken.
journal_write() { # state copy
  printf '{\n  "version": "1",\n  "state": "%s",\n  "backup": "%s",\n  "goBack": "1"\n}\n' "$1" "$2" \
    >"$TEST_TARGET/out/ops/restore-journal.json"
}
# The device number of a disk the room check asks about ($1). room-shared: all on the temporary folder's.
room_device() { if [[ "$FAIL_STAGE" == room-shared ]]; then /usr/bin/stat -c %d -- "$TMPDIR"; else echo "$1"; fi; }
case "$(basename "$0")" in
  docker)
    if [[ "${1:-}" == image && "${2:-}" == inspect ]]; then
      if [[ -n "${LESSON3_BROWSER_UPDATE_FROM:-}" && "$#" == 3 && "$3" =~ @sha256:[0-9a-f]{64}$ ]]; then
        [[ "$FAIL_STAGE" != missing-image ]]
        exit
      fi
      [[ "${3:-}" == --format && -n "${5:-}" ]] || stub_fail "unexpected image inspect: $*"
      [[ "$FAIL_STAGE" != missing-image ]] || exit 1
      echo "sha256:$(printf '%064d' 1)"
      exit 0
    fi
    if [[ "${1:-}" == inspect ]]; then
      # ⚑ R1 (review 2026-12-18): whether an app container with a published port has ever run.
      [[ "${2:-}" == --format && "${3:-}" == '{{len .HostConfig.PortBindings}} {{.State.StartedAt}}' && "$#" -ge 4 ]] \
        || stub_fail "unexpected inspect: $*"
      [[ "$FAIL_STAGE" != open-start-unknown ]] || exit 1
      shift 3
      for id in "$@"; do
        awk -v id="$id" '$1 == id {print $2, $3; found=1} END {exit !found}' "$STUB_ROOT/containers" || stub_fail "unknown container $id"
      done
      exit 0
    fi
    # An unfinished update waits until Docker answers.
    if [[ "$*" == info ]]; then exit 0; fi
    [[ "${1:-}" == compose ]] || stub_fail "unexpected docker command: $*"
    shift
    # ⚑ #1166 start check: install.sh, update.sh and go-back.sh ask their Compose whether it reads
    # --no-env-resolution before they change anything, so before they take the restore lock below. It
    # only reads the Compose file, never the database. FAIL_STAGE=compose-old is a Compose without it.
    if [[ "${1:-}" == -f && "${3:-}" == config ]]; then
      [[ "$*" == "-f ${2:-} config --no-env-resolution --images" ]] || stub_fail "unexpected start check: $*"
      [[ "$FAIL_STAGE" != compose-old ]] || { echo 'unknown flag: --no-env-resolution' >&2; exit 1; }
      exit 0
    fi
    # ⚑ R2 (review 2026-12-15): no restore of a backup can start while an update or a go-back runs. Every
    # Compose call they make happens with restore-db.sh's lock held (the #847 updater predates it).
    if [[ "${TEST_LEGACY_UPDATER:-}" != 1 && -e "$TEST_TARGET/out/ops/.restore.lock" ]] &&
      flock -n "$TEST_TARGET/out/ops/.restore.lock" true; then
      stub_fail "the restore lock was free during: docker compose $*"
    fi
    [[ "${1:-}" != version ]] || exit 0
    if [[ "$FAIL_STAGE" =~ ^(room-files|copy-cut|copy-short)$ && ( "${1:-}" == exec || "${1:-}" == run ) ]]; then
      # ⚑ R1 (review 2026-12-16): a small database with a large attachment. scripts/lib.sh's helpers run
      # Compose from the installation folder: the folder of the database's files, then a tar of them.
      [[ "$PWD" == "$TEST_TARGET" && "$(cat "$STUB_ROOT/app")" == stopped ]] || stub_fail "unexpected supporting files call: $*"
      if [[ "$1" == exec ]]; then
        [[ "$*" == *' PGDATABASE=lesson3 postgres psql '* ]] || stub_fail "unexpected folder probe: $*"
        echo 'oid|16384'
        exit 0
      fi
      [[ "$*" =~ ^run\ --rm\ --no-deps\ -T\ --user\ 0:0\ -v\ (/[^:]+):/lesson3-copy\ --entrypoint\ sh\ app\ -ec\ .*\ sh\ 16384\ -$ ]] ||
        stub_fail "unexpected files volume call: $*"
      copy="${BASH_REMATCH[1]}"
      files="$(mktemp -d)"
      while IFS= read -r name; do head -c 4194304 /dev/zero >"$files/$name"; echo "4194304 ./$name"; done >"$copy/sizes"
      # Docker, or a full disk, can leave less than the program wrote, without an error (2027-01-02).
      if [[ "$FAIL_STAGE" == copy-short ]]; then truncate -s 4190000 "$files/"*; fi
      (cd "$files" && "$TEST_TAR" -cf "$copy/supporting-files.tar" -- *)
      if [[ "$FAIL_STAGE" == copy-cut ]]; then truncate -s -40000 "$copy/supporting-files.tar"; fi
      rm -rf "$files"
      exit 0
    fi
    [[ "${1:-}" == --project-directory && "${2:-}" == "$TEST_TARGET" ]] \
      || stub_fail "wrong Compose project directory: $*"
    shift 2
    [[ "${1:-}" == --env-file && "${2:-}" == "$TEST_TARGET/.env" ]] \
      || stub_fail "wrong Compose environment: $*"
    shift 2
    [[ "${1:-}" == -f ]] || stub_fail 'Compose manifest must be explicit'
    manifest="$2"; shift 2
    operation="${1:-}"; shift
    if [[ "$operation" == config && "$manifest" == "$TEST_TARGET/.update-private-compose.yaml" ]]; then
      # ⚑ R3: what Compose makes of the private file. Like Compose, it finds a port or a shared network
      # however the file is written (indentation, flow lists), and prints it as JSON keys.
      [[ "$*" == '--format json' ]] || stub_fail "unexpected private config: $*"
      echo config-private >>"$STUB_ROOT/config-calls"
      printf '{\n  "name": "lesson3",\n  "services": {\n    "app": {\n'
      if grep -Eq '^[[:space:]]*ports[[:space:]]*:' "$manifest"; then printf '      "ports": [{"published": "3001", "target": 3000}],\n'; fi
      if grep -Eq '^[[:space:]]*network_mode[[:space:]]*:' "$manifest"; then printf '      "network_mode": "host",\n'; fi
      printf '      "environment": {"NOTE": "a value may say \\"ports\\": anything"}\n    }\n  }\n}\n'
      exit 0
    fi
    if [[ "$operation" == config && -n "${LESSON3_BROWSER_UPDATE_FROM:-}" &&
      "$manifest" == */.update-file.*/lesson3-deploy/compose.yaml ]]; then
      [[ "$*" == '--no-env-resolution --images' ]] || stub_fail 'unexpected browser image list command'
      awk '$1 == "image:" {print $2}' "$manifest"
      exit
    fi
    if [[ "$operation" == config ]]; then
      if [[ "$manifest" != */previous/compose.yaml || "$*" != '--no-env-resolution --images' ]] \
        || ! cmp -s "$manifest" "$TEST_ORIGINAL/compose.yaml"; then
        stub_fail 'previous image list did not use the original Compose'
      fi
      awk '$1 == "image:" {print $2}' "$manifest"
      exit 0
    fi
    # Going back (#848): stop and start the app, the go-back copy, and starting the previous version.
    case "$operation" in
      stop|start)
        [[ "$manifest" == "$TEST_TARGET/compose.yaml" ]] || stub_fail "unexpected $operation: $*"
        if [[ "$operation" == stop && "$#" == 0 ]]; then
          # ⚑ R1: going back stops every service, also a migration still running from the failed start.
          echo stop-all >>"$STUB_ROOT/go-back-calls"
          echo stopped >"$STUB_ROOT/app"
          echo stopped >"$STUB_ROOT/postgres"
          echo stopped >"$STUB_ROOT/migrate"
          exit 0
        fi
        [[ "$*" == app ]] || stub_fail "unexpected $operation: $*"
        printf '%s\n' "$operation" >>"$STUB_ROOT/go-back-calls"
        if [[ "$operation" == stop ]]; then
          echo stopped >"$STUB_ROOT/app"
          date -u +%Y-%m-%dT%H:%M:%SZ >"$STUB_ROOT/stopped-at"
        else
          echo running >"$STUB_ROOT/app"
        fi
        exit 0
        ;;
      exec)
        if [[ "$manifest" == "$TEST_TARGET/.update-private-compose.yaml" ]]; then
          # The new version, asked on /login from inside its container while it has no port (R2).
          [[ "${1:-}" == -T && "${2:-}" == app && "${3:-}" == node && "${4:-}" == -e && "${5:-}" == *'127.0.0.1:3000/login'* \
            && "${6:-}" =~ ^[1-5]$ && "$#" == 6 ]] || stub_fail "unexpected private probe: $*"
          [[ "$(cat "$STUB_ROOT/ports")" == closed ]] || stub_fail 'the new version was checked with its port open'
          [[ "$(cat "$TEST_TARGET/.update-pending/phase")" == activating ]] || stub_fail 'private probe outside activation'
          echo health >>"$STUB_ROOT/calls"
          case "$FAIL_STAGE" in
            health|space-health|restore*|previous-*) exit 1 ;;
            # ⚑ R4 (review 2026-12-18): a Compose CLI that stalls before Node runs.
            probe-stall) exec /bin/sleep 600 ;;
          esac
          exit 0
        fi
        [[ "$manifest" == "$TEST_TARGET/compose.yaml" && "${1:-}" == -T && "${2:-}" == postgres ]] \
          || stub_fail "unexpected exec: $*"
        if [[ "$*" == '-T postgres stat -c %d /var/lib/postgresql/data' ]]; then
          # ⚑ R3 (review 2026-12-17): which disk the database is on. room-shared: the temporary folder's.
          room_device 901
          exit 0
        fi
        if [[ ! -e "$TEST_TARGET/.update-pending" && ( "$*" == '-T postgres df -Pk /var/lib/postgresql/data' || "$*" == *pg_database_size* ) ]]; then
          # ⚑ go-back.sh's room check (review 2026-12-16), before it asks: the copy of the last update.
          [[ -f "$(jq -r .goBack "$TEST_TARGET/out/ops/update/previous.json")" ]] || stub_fail 'go-back.sh asked for room without a copy'
          [[ ! -e "$TEST_TARGET/.go-back-pending" ]] || stub_fail 'go-back.sh asked for room once it had started'
          echo "${3:-}" >>"$STUB_ROOT/room-calls"
          if [[ "$3" == psql ]]; then echo 1000; exit 0; fi
          space=9999999
          [[ "$FAIL_STAGE" != room-db ]] || space=200000
          [[ "$FAIL_STAGE" != room-shared ]] || space=400000
          printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfoo 99999999 0 %s 0%% /var/lib/postgresql/data\n' "$space"
          exit 0
        fi
        if [[ "$*" == '-T postgres df -Pk /var/lib/postgresql/data' ]]; then
          # ⚑ R6: the room going back would need on the database volume, asked once the copy is made.
          [[ -f "$(cat "$TEST_TARGET/.update-pending/go-back")" ]] || stub_fail 'room to go back asked before the copy was made'
          echo room >>"$STUB_ROOT/go-back-calls"
          space=9999999
          [[ "$FAIL_STAGE" != room-db ]] || space=200000
          [[ "$FAIL_STAGE" != room-shared ]] || space=400000
          printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfoo 99999999 0 %s 0%% /var/lib/postgresql/data\n' "$space"
          exit 0
        fi
        [[ "$(cat "$STUB_ROOT/app")" == stopped ]] || stub_fail 'go-back copy taken while the app was running'
        cmp -s "$manifest" "$TEST_ORIGINAL/compose.yaml" || stub_fail 'go-back copy taken after activation'
        case "$3" in
          pg_dump)
            [[ "$*" == '-T postgres pg_dump -U lesson3 -d lesson3 -Fc' ]] || stub_fail "unexpected dump: $*"
            echo dump >>"$STUB_ROOT/go-back-calls"
            [[ "$FAIL_STAGE" != copy ]] || exit 1
            printf 'dump of %s\n' "$(cat "$STUB_ROOT/database")"
            ;;
          pg_restore)
            [[ "$*" == '-T postgres pg_restore -f /dev/null' ]] || stub_fail "unexpected dump check: $*"
            [[ "$(cat)" == 'dump of '* && "$FAIL_STAGE" != copy-cut-dump ]] || exit 1
            ;;
          psql)
            case "${*: -1}" in
              *pg_database_size*)
                # copy-space: a database far bigger than the free space the df stub reports.
                if [[ "$FAIL_STAGE" == copy-space ]]; then echo 999999999999999; else echo 1000; fi ;;
              *to_regclass*)
                if [[ "$FAIL_STAGE" == copy-bad-name || "$FAIL_STAGE" =~ ^(room-files|copy-cut|copy-cut-names|copy-short)$ ]]; then echo 'true false'; else echo 'false false'; fi ;;
              *"FROM supporting_files; SELECT '.';")
                if [[ "$FAIL_STAGE" == copy-cut-names ]]; then echo worksheet.pdf; exit 0; fi
                if [[ "$FAIL_STAGE" =~ ^(room-files|copy-cut|copy-short)$ ]]; then printf '%s\n' worksheet.pdf .; exit 0; fi
                # A file name restore-db.sh would refuse must stop the copy, not the going back.
                [[ "$FAIL_STAGE" == copy-bad-name ]] || stub_fail "unexpected query: $*"
                printf '%s\n' worksheet.pdf '../escape.pdf' . ;;
              *) stub_fail "unexpected query: $*" ;;
            esac
            ;;
          *) stub_fail "unexpected exec: $*" ;;
        esac
        exit 0
        ;;
      ps)
        # ⚑ R1 (review 2026-12-18): the app's containers, asked once giving it its port failed.
        [[ "$manifest" == "$TEST_TARGET/compose.yaml" && "$*" == '-a -q app' ]] || stub_fail "unexpected ps: $*"
        [[ "$(cat "$TEST_TARGET/.update-pending/phase")" == publishing ]] || stub_fail 'asked which containers ran outside publishing'
        echo ps >>"$STUB_ROOT/calls"
        cut -d' ' -f1 "$STUB_ROOT/containers"
        exit 0
        ;;
      run)
        # ⚑ R3 (review 2026-12-17): the disk of the attached files, and its free space, for the room check.
        [[ "$manifest" == "$TEST_TARGET/compose.yaml" && "$*" == '--rm --no-deps -T --entrypoint sh app -ec '*ARTIFACT_CACHE_DIR*'stat -c %d'*'df -Pk'* ]] \
          || stub_fail "unexpected run: $*"
        room_device 902
        space=9999999
        [[ "$FAIL_STAGE" != room-attached ]] || space=1000
        [[ "$FAIL_STAGE" != room-shared ]] || space=400000
        echo "$space"
        exit 0
        ;;
      up)
        if cmp -s "$manifest" "$TEST_ORIGINAL/compose.yaml" && [[ "${*: -1}" == postgres ]]; then
          # ⚑ Going back brings up the previous version's database service alone: the app stays stopped.
          [[ "$manifest" == "$TEST_TARGET/compose.yaml" && "$*" == '-d --no-build --pull never --wait --wait-timeout 300 postgres' ]] \
            || stub_fail "unexpected start of the previous database: $manifest $*"
          [[ "$(cat "$STUB_ROOT/app")" == stopped ]] || stub_fail 'the app ran while the previous database came up'
          echo postgres >>"$STUB_ROOT/go-back-calls"
          [[ "$FAIL_STAGE" != previous-postgres ]] || exit 1
          echo previous >"$STUB_ROOT/postgres"
          exit 0
        fi
        if cmp -s "$manifest" "$TEST_ORIGINAL/compose.yaml"; then
          [[ "$manifest" == "$TEST_TARGET/compose.yaml" && "$*" == '-d --no-build --pull never' ]] \
            || stub_fail "unexpected start of the previous version: $manifest $*"
          [[ "$(cat "$STUB_ROOT/database")" == original ]] || stub_fail 'previous version started before its database was put back'
          echo up >>"$STUB_ROOT/go-back-calls"
          echo running >"$STUB_ROOT/app"
          echo open >"$STUB_ROOT/ports"
          [[ "$FAIL_STAGE" != previous-start ]] || exit 1
          exit 0
        fi
        ;;
    esac
    if [[ "$manifest" == "$TEST_TARGET/.update-private-compose.yaml" ]]; then
      # ⚑ The first start of a new version: its own Compose file, without the app's port and nothing else changed.
      diff -q <(grep -vE '^    ports:$|^      - "(3001:3000|127\.0\.0\.1:13001:13001)"$' "$TEST_NEW/compose.yaml") "$manifest" >/dev/null \
        || stub_fail 'the private Compose file is not the new one without its port'
      ! grep -q 3001 "$manifest" || stub_fail 'the private Compose file publishes a port'
      [[ "$operation" == up ]] || stub_fail "unexpected private Compose operation: $operation"
    else
      cmp -s "$manifest" "$TEST_NEW/compose.yaml" || stub_fail 'wrong images selected'
    fi
    # Opening the new version to people (R2): only from "publishing" (or "opening" again on a retry),
    # after the private check passed. Each app container is "id published-ports StartedAt" in containers.
    if [[ "$operation" == up && "$manifest" == "$TEST_TARGET/compose.yaml" ]] &&
      [[ "$(cat "$TEST_TARGET/.update-pending/phase" 2>/dev/null)" =~ ^(publishing|opening)$ ]]; then
      [[ "$*" == '-d --no-build --pull never' ]] || stub_fail "unexpected opening: $*"
      [[ "$(cat "$TEST_TARGET/VERSION")" == "$TEST_RECORDED_VERSION" ]] || stub_fail 'VERSION advanced before opening'
      echo open >>"$STUB_ROOT/calls"
      case "$FAIL_STAGE" in
        # ⚑ R1 (review 2026-12-18): the port is taken, so Docker creates the app but never starts it.
        open-start|open-start-unknown) echo 'bbbbbbbbbbbb 1 0001-01-01T00:00:00Z' >>"$STUB_ROOT/containers"; exit 1 ;;
        open-start-hang) echo 'bbbbbbbbbbbb 1 0001-01-01T00:00:00Z' >>"$STUB_ROOT/containers"; exec /bin/sleep 600 ;;
        # It ran with its port, then Compose failed on something else: people may have used it.
        open-start-ran)
          echo 'bbbbbbbbbbbb 1 2026-12-18T10:00:05.5Z' >>"$STUB_ROOT/containers"
          echo open >"$STUB_ROOT/ports"
          exit 1 ;;
      esac
      echo 'bbbbbbbbbbbb 1 2026-12-18T10:00:05.5Z' >>"$STUB_ROOT/containers"
      echo open >"$STUB_ROOT/ports"
      exit 0
    fi
    printf '%s\n' "$operation" >>"$STUB_ROOT/calls"
    case "$operation" in
      pull)
        [[ "$manifest" == "$TEST_TARGET/.update-pending/bundle/compose.yaml" ]] \
          || stub_fail 'pull was not staged'
        if [[ ! "$(cat "$TEST_TARGET/.update-pending/phase")" =~ ^(activating|opening)$ ]]; then
          cmp -s "$TEST_TARGET/compose.yaml" "$TEST_ORIGINAL/compose.yaml" \
            || stub_fail 'active manifest changed before pull'
        fi
        [[ "$FAIL_STAGE" != pull ]] || exit 1
        # A download that takes a while: the go-back copy is taken (and timed) only after it.
        if [[ "$FAIL_STAGE" == slow-pull ]]; then start=$SECONDS; while (( SECONDS - start < 2 )); do :; done; fi
        ;;
      up)
        # The private start; or the updater of #847 (fixture), which starts a new version with its port.
        if [[ "$manifest" == "$TEST_TARGET/.update-private-compose.yaml" ]]; then
          echo closed >"$STUB_ROOT/ports"
          # The private app container: no published port.
          echo 'aaaaaaaaaaaa 0 2026-12-18T10:00:00.25Z' >"$STUB_ROOT/containers"
        elif [[ "$TEST_LEGACY_UPDATER" == 1 ]]; then
          echo open >"$STUB_ROOT/ports"
        else
          stub_fail "a new version was started with its port: $manifest"
        fi
        [[ "$*" == '-d --no-build --pull never' ]] || stub_fail "unexpected activation: $manifest $*"
        [[ "$(cat "$TEST_TARGET/VERSION")" == "$TEST_RECORDED_VERSION" ]] \
          || stub_fail 'VERSION advanced before startup'
        [[ "$(cat "$TEST_TARGET/.update-pending/phase")" == activating ]] \
          || stub_fail 'migration boundary not recorded'
        [[ -f "$TEST_TARGET/.update-pending/backup.log" ]] || stub_fail 'missing backup evidence'
        printf '%s\n' migrated >"$STUB_ROOT/database"
        echo running >"$STUB_ROOT/app"
        # The new version's database service, which may differ or have stopped (R3).
        echo new >"$STUB_ROOT/postgres"
        [[ "$FAIL_STAGE" != startup ]] || exit 1
        if [[ "$FAIL_STAGE" == migrate-hang ]]; then
          # ⚑ R1: Compose waits for a migration that never ends (a lock it never gets).
          echo running >"$STUB_ROOT/migrate"
          exec /bin/sleep 30
        fi
        ;;
      logs)
        [[ "$*" == '--tail 100' ]] || stub_fail "unexpected logs: $*"
        [[ "$FAIL_STAGE" != probe-stall ]] || exec /bin/sleep 600 ;;
      *) stub_fail "unexpected Compose operation: $operation" ;;
    esac
    exit 0
    ;;
  curl)
    [[ "${1:-}" == -fsS && "$*" == *' --max-time '* && "${*: -1}" == http://127.0.0.1:3001/login ]] \
      || stub_fail "unexpected health probe: $*"
    [[ "$(cat "$STUB_ROOT/ports")" == open ]] || stub_fail 'asked on the published port while it is closed'
    if cmp -s "$TEST_TARGET/compose.yaml" "$TEST_NEW/compose.yaml"; then
      [[ "$(cat "$TEST_TARGET/VERSION")" == "$TEST_RECORDED_VERSION" ]] \
        || stub_fail 'VERSION advanced before health succeeded'
      if [[ "$(cat "$TEST_TARGET/.update-pending/phase")" == opening ]]; then
        echo health-open >>"$STUB_ROOT/calls"
        [[ "$FAIL_STAGE" != open-health ]] || exit 1
        exit 0
      fi
      # The updater of #847 (fixture) asks on the port while activating.
      echo health >>"$STUB_ROOT/calls"
      case "$FAIL_STAGE" in health|space-health|restore*|previous-*) exit 1 ;; esac
      exit 0
    fi
    cmp -s "$TEST_TARGET/compose.yaml" "$TEST_ORIGINAL/compose.yaml" || stub_fail 'health probe of an unknown version'
    echo health-previous >>"$STUB_ROOT/go-back-calls"
    [[ "$FAIL_STAGE" != previous-health ]] || exit 1
    exit 0
    ;;
  sleep) exit 0 ;;
  id)
    # The updater and go-back.sh as root (TEST_FAKE_ROOT=1), the way a school server runs them.
    if [[ "$*" == -u && "${TEST_FAKE_ROOT:-}" == 1 ]]; then echo 0; exit 0; fi
    exec /usr/bin/id "$@"
    ;;
  stat)
    # As root, the go-back folder is root's (or TEST_GO_BACK_OWNER's, a folder another account owns).
    if [[ "${TEST_FAKE_ROOT:-}" == 1 && "$#" == 4 && "$1" == -c && "$2" == '%u %a' && "$3" == -- &&
      ( "$4" == "$LESSON3_GO_BACK_DIR" || "$4" == "$LESSON3_GO_BACK_DIR"/* ) ]]; then
      printf '%s %s\n' "${TEST_GO_BACK_OWNER:-0}" "$(/usr/bin/stat -c %a -- "$4")"
      exit 0
    fi
    # R3 (review 2026-12-16): who owns out/ops (TEST_OPS_OWNER uid:gid, TEST_OPS_LOGIN its name).
    if [[ "$#" == 4 && "$1" == -c && "$3" == -- && "$4" == "$TEST_TARGET/out/ops" ]]; then
      if [[ "$2" == %u:%g && -n "${TEST_OPS_OWNER:-}" ]]; then echo "$TEST_OPS_OWNER"; exit 0; fi
      if [[ "$2" == %U && -n "${TEST_OPS_LOGIN:-}" ]]; then echo "$TEST_OPS_LOGIN"; exit 0; fi
    fi
    exec /usr/bin/stat "$@"
    ;;
  runuser)
    # R3: the pre-update backup as the backup login. The real runuser also sets HOME to the login's.
    [[ "$#" -ge 4 && "$1" == -u && "$3" == -- ]] || stub_fail "unexpected runuser: $*"
    printf '%s\n' "$2" >>"$STUB_ROOT/runuser-calls"
    login="$2"
    shift 3
    TEST_RAN_AS="$login" exec "$@"
    ;;
  chown)
    # R5: what was given back to the account that owns out/ops.
    printf '%s\n' "$*" >>"$STUB_ROOT/chown-calls"
    exec /bin/chown "$@"
    ;;
  df)
    space=9999999
    [[ "$FAIL_STAGE" != space && "$FAIL_STAGE" != space-health ]] || space=100
    # R6: too little room in the temporary folder that going back would unpack the copy into.
    [[ "$FAIL_STAGE" != room-tmp || "${*: -1}" != "$TMPDIR" ]] || space=1000
    # ⚑ R1 (review 2026-12-16): room for the 4 MB attachment's dump alone plus 128 MB, not for the whole copy.
    [[ "$FAIL_STAGE" != room-files || "${*: -1}" != "$TMPDIR" ]] || space=$((131072 + 2048))
    [[ "$FAIL_STAGE" != room-shared || "${*: -1}" != "$TMPDIR" ]] || space=400000
    printf 'Filesystem 1024-blocks Used Available Capacity Mounted on\nfoo 99999999 0 %s 0%% /\n' "$space"
    exit 0
    ;;
  ssh-keygen)
    # An OpenSSH client too old to check signatures.
    [[ "$FAIL_STAGE" != old-ssh-keygen || "${1:-}" != -Y ]] || { echo "illegal option -- Y" >&2; exit 1; }
    exec "$TEST_SSH_KEYGEN" "$@"
    ;;
  tar)
    # Proves a refused update never reached unpacking.
    echo tar >>"$STUB_ROOT/tar-calls"
    exec "$TEST_TAR" "$@"
    ;;
  restore-db.sh)
    if [[ "${1:-}" != --can-go-back ]]; then
      # ⚑ R2: run under the lock its caller holds, inherited on descriptor 9 (restore-db.sh, take_lock).
      lock="$TEST_TARGET/out/ops/.restore.lock"
      if [[ "${RESTORE_LOCK_INHERITED:-}" != 1 || ! /proc/self/fd/9 -ef "$lock" ]] || ! flock -n 9; then
        stub_fail 'restore-db.sh did not inherit the restore lock'
      fi
      ! flock -n "$lock" true || stub_fail 'the restore lock was free while going back'
      # ⚑ R1: nothing of the version that failed still runs, not even its migration.
      [[ "$(cat "$STUB_ROOT/migrate" 2>/dev/null)" != running ]] || stub_fail 'restored while the failed migration still ran'
    fi
    case "${1:-}" in
      --can-go-back) [[ "${TEST_NO_GO_BACK:-}" != 1 ]] || exit 1 ;;
      --go-back)
        [[ "$#" == 2 && -f "$2" ]] || stub_fail "unexpected go-back restore: $*"
        echo restore >>"$STUB_ROOT/go-back-calls"
        # ⚑ §10a: the previous release's files, and so its restore and migrations, are installed first.
        for file in compose.yaml VERSION .env.example; do
          cmp -s "$TEST_TARGET/$file" "$TEST_ORIGINAL/$file" || stub_fail "restored before $file was put back"
        done
        diff -qr "$TEST_TARGET/scripts" "$TEST_ORIGINAL/scripts" >/dev/null || stub_fail 'restored before the scripts were put back'
        [[ "$(cat "$STUB_ROOT/app")" == stopped ]] || stub_fail 'restored while the app was running'
        [[ "$(cat "$STUB_ROOT/postgres")" == previous ]] || stub_fail "restored through the failed release's database service"
        [[ "$("$TEST_TAR" -tf "$2")" == $'database.dump\nsupporting-files.tar' ]] || stub_fail 'go-back copy has the wrong layout'
        [[ "$("$TEST_TAR" -xOf "$2" database.dump)" == 'dump of original' ]] || stub_fail 'wrong go-back copy'
        [[ "$FAIL_STAGE" != restore ]] || exit 1
        if [[ "$FAIL_STAGE" == restore-killed-swapped ]]; then
          # Killed between the swap and the check: the journal says a --resume completes it.
          echo original >"$STUB_ROOT/database"
          journal_write starting "$2"
          kill -KILL "$PPID"
          exit 1
        fi
        echo original >"$STUB_ROOT/database"
        journal_write accepted "$2"
        echo running >"$STUB_ROOT/app"
        if [[ "$FAIL_STAGE" == restore-killed-accepted ]]; then kill -KILL "$PPID"; exit 1; fi
        ;;
      --resume)
        echo resume >>"$STUB_ROOT/go-back-calls"
        [[ "$(cat "$STUB_ROOT/postgres")" == previous ]] || stub_fail "resumed through the failed release's database service"
        sed -i 's/"state": "[a-z-]*"/"state": "accepted"/' "$TEST_TARGET/out/ops/restore-journal.json"
        ;;
      *) stub_fail "unexpected restore-db.sh call: $*" ;;
    esac
    exit 0
    ;;
  backup-db.sh)
    [[ "$PWD" == "$TEST_TARGET" ]] || stub_fail 'backup ran outside installation'
    echo backup >>"$STUB_ROOT/calls"
    # ⚑ R3 (review 2026-12-16): run as root, the update runs its backup as the login that owns out/ops.
    printf '%s\n' "${TEST_RAN_AS:-same}" >>"$STUB_ROOT/backup-as"
    [[ "$(cat "$STUB_ROOT/database")" == original ]] || stub_fail 'post-migration backup attempted'
    [[ "$FAIL_STAGE" != backup ]] || exit 1
    for kind in ${TEST_BACKUP_LAYOUT:-legacy}; do
      record=out/ops/backup/premigrate.json
      [[ "$kind" == legacy ]] || record="out/ops/backup/$kind/premigrate.json"
      mkdir -p "${record%/*}"
      printf '{"version":2,"lastSuccess":{"filename":"original-premigrate.dump.age","destination":"%s:premigrate"}}\n' "$kind" >"$record"
    done
    echo 'uploaded original-premigrate.dump.age to remote:premigrate'
    exit 0
    ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
fail() { echo "test-online-update: FAIL: $*" >&2; cat "$TMP/output" >&2; exit 1; }
mkdir -p "$TMP/bin" "$TMP/home/bin"
for stub in docker curl sleep tar df ssh-keygen id stat chown runuser; do
  ln -s "$ROOT/scripts/test-online-update.sh" "$TMP/bin/$stub"
  # lib.sh puts the operator's ~/bin first, including when the updater reuses env helpers.
  ln -s "$ROOT/scripts/test-online-update.sh" "$TMP/home/bin/$stub"
done

app_digest="sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
migrate_digest="sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
TEST_TAR="$(command -v tar)"
TEST_SSH_KEYGEN="$(command -v ssh-keygen)"
# Throwaway signing keys: "trusted" is the one every test release ships; "other" and "evil" are not.
mkdir "$TMP/keys"
for key in trusted other evil; do
  ssh-keygen -q -t ed25519 -N '' -C "test $key" -f "$TMP/keys/$key"
  printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(cut -d' ' -f1,2 "$TMP/keys/$key.pub")" \
    >"$TMP/keys/$key.signers"
done
# Pack DIR as DIR.tar.gz (top folder lesson3-deploy) with its checksum and a signature.
pack() {
  local dir="$1" key="${2:-trusted}" namespace="${3:-lesson3-update}"
  rm -f "$dir.tar.gz" "$dir.tar.gz.sig"
  "$TEST_TAR" -C "${dir%/*}" -czf "$dir.tar.gz" --transform="s|^${dir##*/}|lesson3-deploy|" "${dir##*/}"
  (cd "${dir%/*}" && sha256sum "${dir##*/}.tar.gz" >"${dir##*/}.tar.gz.sha256")
  ssh-keygen -Y sign -q -f "$TMP/keys/$key" -n "$namespace" "$dir.tar.gz" </dev/null
}
for version in v1.0 v1.1 v1.2; do
  "$ROOT/scripts/build-local-deploy-bundle.sh" "$version" "$TMP/$version" "$app_digest" "$migrate_digest" >/dev/null
  tar -C "$TMP/$version" -xzf "$TMP/$version/lesson3-online-deploy.tar.gz"
  cmp "$ROOT/deploy/online/update-signers" "$TMP/$version/lesson3-deploy/update-signers" \
    || fail 'the bundle does not ship deploy/online/update-signers'
  cp "$TMP/keys/trusted.signers" "$TMP/$version/lesson3-deploy/update-signers"
  cmp "$ROOT/deploy/online/go-back.sh" "$TMP/$version/lesson3-deploy/go-back.sh" || fail 'the bundle does not ship go-back.sh'
  cmp "$ROOT/deploy/online/go-back-steps.sh" "$TMP/$version/lesson3-deploy/scripts/lib/go-back-steps.sh" \
    || fail 'the bundle does not ship scripts/lib/go-back-steps.sh'
  cmp "$ROOT/scripts/lib/compose-check.sh" "$TMP/$version/lesson3-deploy/scripts/lib/compose-check.sh" \
    || fail 'the bundle does not ship scripts/lib/compose-check.sh'
  [[ -x "$TMP/$version/lesson3-deploy/go-back.sh" ]] || fail 'go-back.sh is not executable in the bundle'
  cp "$ROOT/scripts/test-online-update.sh" "$TMP/$version/lesson3-deploy/scripts/backup-db.sh"
  cp "$ROOT/scripts/test-online-update.sh" "$TMP/$version/lesson3-deploy/scripts/restore-db.sh"
done
OLD="$TMP/v1.0/lesson3-deploy"
NEW="$TMP/v1.1/lesson3-deploy"
NEXT="$TMP/v1.2/lesson3-deploy"
# Releases differ in their scripts too, so going back really replaces the scripts folder.
printf '# release v1.0\n' >>"$OLD/scripts/lib.sh"
cp -R "$NEW" "$TMP/conflicting"
sed 's/sha256:aaaaaaaa/sha256:cccccccc/g' "$NEW/compose.yaml" >"$TMP/conflicting/compose.yaml"
for dir in "$OLD" "$NEW" "$NEXT" "$TMP/conflicting"; do pack "$dir"; done

prepare() {
  CASE="$TMP/$1"
  mkdir -p "$CASE"
  TARGET="$CASE/installed lesson3"
  cp -R "$OLD" "$TARGET"
  cp "$TARGET/.env.example" "$TARGET/.env"
  printf '\nBACKUP_AGE_RECIPIENT=age1test\nBACKUP_RCLONE_REMOTE=remote:backups\n' >>"$TARGET/.env"
  mkdir "$CASE/original"
  cp -p "$TARGET/compose.yaml" "$TARGET/VERSION" "$TARGET/.env.example" "$TARGET/DEPLOYMENT.md" \
    "$TARGET/NOTICE" "$TARGET/install.sh" "$TARGET/update.sh" "$TARGET/go-back.sh" "$TARGET/update-signers" "$CASE/original/"
  [[ ! -f "$TARGET/OPS.md" ]] || cp -p "$TARGET/OPS.md" "$CASE/original/"
  cp -Rp "$TARGET/scripts" "$CASE/original/scripts"
  cp "$TARGET/.env" "$CASE/env"
  echo original >"$CASE/database"
  echo running >"$CASE/app"
  echo open >"$CASE/ports"
  echo previous >"$CASE/postgres"
  : >"$CASE/calls"
  : >"$CASE/go-back-calls"
  : >"$CASE/tar-calls"
  : >"$CASE/chown-calls"
  : >"$CASE/config-calls"
  : >"$CASE/room-calls"
  : >"$CASE/runuser-calls"
  : >"$CASE/backup-as"
  : >"$CASE/containers"
  echo exited >"$CASE/migrate"
  : >"$TMP/output"
  PENDING="$TARGET/.update-pending"
  ARCHIVE="$TARGET/releases/v1.0-to-v1.1"
  GO_BACK_DIR="$CASE/go-back"
}
# Runs the INSTALLED updater with SOURCE's signed bundle, as the manual does. FILE "-" instead runs
# SOURCE's own updater from the unpacked folder, the way installations without a trusted key update;
# FILE "installed" runs the installed updater with no file at all.
run_update() {
  local mode="$1" source="${2:-$NEW}" file="${3:-}" updater override=()
  [[ -n "$file" ]] || file="$source.tar.gz"
  updater=(bash "$TARGET/update.sh" --bundle "$file" "$TARGET")
  [[ "$file" != - ]] || updater=(bash "$source/update.sh" "$TARGET")
  [[ "$file" != installed ]] || updater=(bash "$TARGET/update.sh" "$TARGET")
  [[ -z "${ALLOW_UNSIGNED_UPDATE:-}" ]] || override=(ALLOW_UNSIGNED_UPDATE="$ALLOW_UNSIGNED_UPDATE")
  stub_run "$mode" "$source" "${override[@]}" "${updater[@]}"
}
# Runs COMMAND… under the stubs (TEST_NO_GO_BACK=1: the installed release cannot go back;
# INTERRUPT=<phase>: killed once that phase is on disk, as by a power cut).
stub_run() {
  local mode="$1" source="$2" home_env=(HOME="$TMP/home")
  shift 2
  # TEST_NO_HOME=1: no HOME at all, as a systemd service without User= starts the updater.
  [[ -z "${TEST_NO_HOME:-}" ]] || home_env=()
  # The group's stderr also hides bash's "Killed" notice for the interruption tests.
  if { env -i ${home_env[@]+"${home_env[@]}"} PATH="$TMP/bin:/usr/bin:/bin" TMPDIR="${TMPDIR:-/tmp}" TEST_TAR="$TEST_TAR" TEST_SSH_KEYGEN="$TEST_SSH_KEYGEN" \
    STUB_ROOT="$CASE" TEST_TARGET="$TARGET" TEST_ORIGINAL="$CASE/original" LESSON3_GO_BACK_DIR="$GO_BACK_DIR" TEST_LEGACY_UPDATER="${TEST_LEGACY_UPDATER:-}" \
    TEST_NO_GO_BACK="${TEST_NO_GO_BACK:-}" UPDATE_TEST_INTERRUPT_AFTER="${INTERRUPT:-}" UPDATE_READY_SECONDS="${READY_SECONDS:-300}" \
    TEST_FAKE_ROOT="${FAKE_ROOT-1}" TEST_GO_BACK_OWNER="${GO_BACK_OWNER:-0}" \
    TEST_OPS_OWNER="${OPS_OWNER:-}" TEST_OPS_LOGIN="${OPS_LOGIN:-}" \
    TEST_BACKUP_LAYOUT="${TEST_BACKUP_LAYOUT:-legacy}" TEST_NEW="$source" FAIL_STAGE="$mode" TEST_RECORDED_VERSION="$(cat "$TARGET/VERSION")" \
    "$@" >"$TMP/output" 2>&1; } 2>/dev/null; then
    RESULT=0
  else
    RESULT=$?
  fi
  ! grep -q 'STUB FAILURE' "$TMP/output" || fail 'stub contract violated'
  [[ -n "${LOCK_HELD:-}" ]] || flock -n "$TARGET/.update.lock" true 2>/dev/null || [[ ! -e "$TARGET/.update.lock" ]] \
    || fail 'updater left its lock held'
  # A process killed outright leaves its unpacked bundle; the next run removes it.
  [[ "$RESULT" == 137 ]] || ! compgen -G "$TARGET/.update-file.*" >/dev/null || fail 'updater left its unpacked bundle behind'
  cmp -s "$TARGET/.env" "$CASE/env" || fail 'updater changed operator .env'
}
status_signature() {
  jq -e --arg signature "$1" '.signature == $signature' "$TARGET/out/ops/update/status.json" >/dev/null \
    || fail "status does not record signature '$1'"
}
failed_with() {
  [[ "$RESULT" != 0 ]] || fail "update should fail: $1"
  grep -q "$1" "$TMP/output" || fail "missing failure diagnostic: $1"
}
count_is() {
  local count
  count="$(grep -c "^$1$" "$CASE/calls" || true)"
  [[ "$count" == "$2" ]] || fail "expected $2 $1 calls, got $count"
}
previous_unchanged() {
  diff -qr "$CASE/original" "$1/previous" >/dev/null || fail 'original deployment snapshot changed'
}
active_unchanged() {
  local file
  for file in compose.yaml VERSION .env.example DEPLOYMENT.md; do
    cmp -s "$TARGET/$file" "$CASE/original/$file" || fail "active $file changed before activation"
  done
  diff -qr "$TARGET/scripts" "$CASE/original/scripts" >/dev/null || fail 'active scripts changed before activation'
}
completed() {
  [[ "$RESULT" == 0 ]] || fail 'resume did not complete'
  [[ "$(cat "$TARGET/VERSION")" == v1.1 && ! -e "$PENDING" && -d "$ARCHIVE" ]] \
    || fail 'completion state incorrect'
  previous_unchanged "$ARCHIVE"
  cmp -s "$TARGET/compose.yaml" "$NEW/compose.yaml" || fail 'new Compose was not activated'
  cmp -s "$TARGET/OPS.md" "$NEW/OPS.md" || fail 'OPS.md was not installed'
}

prepare pull-twice
for attempt in 1 2; do
  run_update pull
  failed_with 'pending update retained'
  active_unchanged
  previous_unchanged "$PENDING"
  [[ "$(cat "$PENDING/phase")" == staged ]] || fail 'failed pull advanced phase'
done
count_is pull 2
count_is backup 0
count_is up 0
run_update success
completed
count_is backup 1
[[ "$(sed -n '3,8p' "$CASE/calls")" == $'pull\nbackup\nup\nhealth\nopen\nhealth-open' ]] || fail 'wrong activation order'
echo '  ok: two failed pulls preserve active files and immutable originals; retry succeeds'

# Without a go-back copy (an installed release from before #848) a failed start stops and waits.
export TEST_NO_GO_BACK=1
for stage in startup health; do
  prepare "$stage-retry"
  for attempt in 1 2; do
    run_update "$stage"
    failed_with 'a migration may have run'
    [[ "$(cat "$TARGET/VERSION")" == v1.0 && "$(cat "$PENDING/phase")" == activating ]] \
      || fail 'failed activation reported a committed version'
    cmp -s "$TARGET/compose.yaml" "$NEW/compose.yaml" || fail 'implicitly rolled back to old images'
    previous_unchanged "$PENDING"
    if [[ "$attempt" == 1 ]]; then
      cp "$PENDING/backup.log" "$CASE/backup.log"
      cp "$PENDING/premigrate-backup.json" "$CASE/premigrate-backup.json"
      echo 'a later backup replaced the record' >"$TARGET/out/ops/backup/premigrate.json"
    fi
    cmp -s "$PENDING/backup.log" "$CASE/backup.log" || fail 'original backup log replaced'
    cmp -s "$PENDING/premigrate-backup.json" "$CASE/premigrate-backup.json" || fail 'original backup identity replaced'
  done
  count_is backup 1
  if [[ "$stage" == health ]]; then count_is health 120; count_is logs 2; fi
  calls_before="$(cat "$CASE/calls")"
  for conflict in "$TMP/conflicting" "$NEXT" "$OLD"; do
    run_update success "$conflict"
    failed_with 'conflicting bundle'
    [[ "$(cat "$CASE/calls")" == "$calls_before" ]] || fail 'conflicting bundle reached Docker'
    previous_unchanged "$PENDING"
  done
  run_update success
  completed
  count_is backup 1
  cmp -s "$ARCHIVE/backup.log" "$CASE/backup.log" || fail 'completion replaced original backup'
  cmp -s "$ARCHIVE/premigrate-backup.json" "$CASE/premigrate-backup.json" || fail 'completion replaced backup identity'
  run_update success
  failed_with 'no pending update to resume'
  run_update success "$TMP/conflicting"
  failed_with 'different Compose/image identity'
  previous_unchanged "$ARCHIVE"
  [[ ! -s "$CASE/go-back-calls" ]] || fail 'a release that cannot go back went back'
  jq -e '.goBack == null' "$TARGET/out/ops/update/previous.json" >/dev/null || fail 'previous receipt invented a go-back copy'
  echo "  ok: $stage failures resume without a new backup or rollback; conflicting bundles rejected"
done
unset TEST_NO_GO_BACK

prepare backup-failure
run_update backup
failed_with 'pre-migration backup failed'
active_unchanged
previous_unchanged "$PENDING"
count_is up 0
run_update success
completed
count_is backup 2
echo '  ok: backup failure remains pre-activation and can retry'

prepare interrupted-activation
export TEST_NO_GO_BACK=1
run_update startup
failed_with 'startup failed'
# Model interruption during file activation, then between the healthy VERSION write and archival.
cp "$OLD/compose.yaml" "$TARGET/compose.yaml"
run_update startup
failed_with 'startup failed'
printf '%s\n' v1.1 >"$TARGET/VERSION"
run_update success
completed
count_is backup 1
unset TEST_NO_GO_BACK
echo '  ok: partial activation and interrupted completion resume without replacing the snapshot'

prepare archive-conflict
mkdir -p "$ARCHIVE"
echo original >"$ARCHIVE/sentinel"
run_update success
failed_with 'recovery record already exists'
[[ "$(cat "$ARCHIVE/sentinel")" == original && ! -e "$PENDING" ]] || fail 'recovery archive overwritten'
count_is pull 0
active_unchanged
echo '  ok: existing recovery archive cannot be overwritten'

prepare legacy-failure
mkdir -p "$TARGET/releases/v1.0"
cp "$OLD/compose.yaml" "$TARGET/releases/v1.0/compose.yaml"
cp "$NEW/compose.yaml" "$TARGET/compose.yaml"
run_update success
failed_with 'legacy recovery snapshot exists'
[[ ! -e "$PENDING" ]] || fail 'legacy failed activation became a fresh rollback snapshot'
cmp -s "$OLD/compose.yaml" "$TARGET/releases/v1.0/compose.yaml" || fail 'legacy snapshot overwritten'
count_is pull 0
echo '  ok: legacy failed update is refused without replacing its recovery evidence'

prepare missing-evidence
export TEST_NO_GO_BACK=1
run_update startup
failed_with 'startup failed'
rm "$PENDING/backup.log"
run_update success
failed_with 'pending backup evidence is missing'
count_is backup 1
count_is up 1
previous_unchanged "$PENDING"
unset TEST_NO_GO_BACK
echo '  ok: incomplete pending evidence fails closed instead of making another backup'

prepare disk-only
sed -i '/^BACKUP_RCLONE_REMOTE=/d' "$TARGET/.env"
printf 'BACKUP_RCLONE_REMOTE=\n' >>"$TARGET/.env"
cp "$TARGET/.env" "$CASE/env"
TEST_BACKUP_LAYOUT=disk run_update success
completed
count_is backup 1
[[ -f "$ARCHIVE/backup/disk/premigrate.json" ]] || fail 'disk backup record not retained'
echo '  ok: disk-only updates take a backup and retain its record'

for external in usb remote; do
  prepare "$external-destination-records"
  sed -i '/^BACKUP_RCLONE_REMOTE=/d' "$TARGET/.env"
  if [[ "$external" == usb ]]; then destination=/media/backup; inactive=remote
  else destination=remote:backups; inactive=usb; fi
  printf 'BACKUP_RCLONE_REMOTE=%s\n' "$destination" >>"$TARGET/.env"
  cp "$TARGET/.env" "$CASE/env"
  mkdir -p "$TARGET/out/ops/backup/$inactive"
  echo 'old inactive destination' >"$TARGET/out/ops/backup/$inactive/premigrate.json"
  TEST_NO_GO_BACK=1 TEST_BACKUP_LAYOUT="disk $external" run_update startup
  failed_with 'a migration may have run'
  [[ ! -e "$PENDING/backup/$inactive" ]] || fail 'inactive destination record retained as update evidence'
  for kind in disk "$external"; do
    cmp "$TARGET/out/ops/backup/$kind/premigrate.json" "$PENDING/backup/$kind/premigrate.json" || fail "missing $kind recovery record"
    cp "$PENDING/backup/$kind/premigrate.json" "$CASE/$kind-original.json"
    echo 'later backup' >"$TARGET/out/ops/backup/$kind/premigrate.json"
  done
  run_update success
  completed
  count_is backup 1
  for kind in disk "$external"; do
    cmp "$CASE/$kind-original.json" "$ARCHIVE/backup/$kind/premigrate.json" || fail "$kind recovery record changed on retry"
  done
  echo "  ok: disk/$external records survive retries unchanged; inactive records are excluded"
done

prepare disk-backup-failure
sed -i '/^BACKUP_RCLONE_REMOTE=/d' "$TARGET/.env"
printf 'BACKUP_RCLONE_REMOTE=\n' >>"$TARGET/.env"
cp "$TARGET/.env" "$CASE/env"
TEST_BACKUP_LAYOUT=disk run_update backup
failed_with 'pre-migration backup failed'
active_unchanged
count_is up 0
echo '  ok: a failed disk-only backup prevents activation'

prepare disabled-destinations
sed -i '/^BACKUP_RCLONE_REMOTE=/d; /^BACKUP_DISK_DIR=/d' "$TARGET/.env"
printf 'BACKUP_RCLONE_REMOTE=\nBACKUP_DISK_DIR=\n' >>"$TARGET/.env"
cp "$TARGET/.env" "$CASE/env"
run_update success
failed_with 'backups are not configured'
active_unchanged
count_is backup 0
count_is up 0
echo '  ok: disabling both destinations cannot bypass the backup requirement'

# Signed updates (#847). Each refusal must come before unpacking, the backup and Docker.
refused_before_unpacking() {
  failed_with "$2"
  [[ ! -s "$CASE/tar-calls" ]] || fail "$1 unpacked the bundle"
  [[ ! -e "$PENDING" && ! -s "$CASE/calls" ]] || fail "$1 reached staging, backup or Docker"
  active_unchanged
  cmp -s "$TARGET/update-signers" "$CASE/original/update-signers" || fail "$1 changed the trusted key"
  jq -e '.phase == "checking" and .result == "failed"' "$TARGET/out/ops/update/status.json" >/dev/null \
    || fail "$1 did not record a failed check"
}
# Treat the now-installed release as the starting point for one more update.
installed_is_original() {
  rm -rf "$CASE/original"
  mkdir "$CASE/original"
  cp -p "$TARGET/compose.yaml" "$TARGET/VERSION" "$TARGET/.env.example" "$TARGET/DEPLOYMENT.md" \
    "$TARGET/update-signers" "$CASE/original/"
  cp -Rp "$TARGET/scripts" "$CASE/original/scripts"
  echo original >"$CASE/database"
  : >"$CASE/calls"
  : >"$CASE/tar-calls"
}
# Change one byte of FILE at OFFSET to a different value (a fixed value could already be there).
change_byte() {
  local old
  old="$(od -An -tu1 -j "$2" -N1 "$1" | tr -d ' ')"
  # shellcheck disable=SC2059
  printf "\\$(printf '%03o' $(((old + 1) % 256)))" | dd of="$1" bs=1 seek="$2" conv=notrunc status=none
}
mkdir "$TMP/unsigned"
for scenario in changed-byte missing-signature other-key other-namespace incoming-key; do
  prepare "signature-$scenario"
  dir="$TMP/unsigned/$scenario"
  cp -R "$NEW" "$dir"
  case "$scenario" in
    changed-byte)
      pack "$dir"
      # Whoever changes the file can also write a matching checksum; only the signature catches it.
      change_byte "$dir.tar.gz" 200
      (cd "$TMP/unsigned" && sha256sum "$scenario.tar.gz" >"$scenario.tar.gz.sha256")
      ;;
    missing-signature) pack "$dir"; rm "$dir.tar.gz.sig" ;;
    other-key) pack "$dir" other ;;
    other-namespace) pack "$dir" trusted lesson3-other ;;
    incoming-key)
      # The incoming bundle trusts the key that signed it. Only the installed key may count.
      cp "$TMP/keys/evil.signers" "$dir/update-signers"
      pack "$dir" evil
      ;;
  esac
  message="damaged or not from ARES. Nothing was changed."
  [[ "$scenario" != missing-signature ]] || message='signature file missing-signature.tar.gz.sig is missing'
  run_update success "$NEW" "$dir.tar.gz"
  refused_before_unpacking "$scenario" "$message"
  status_signature refused
done
echo '  ok: a changed byte, a missing signature, another key, another namespace and a key trusted only by the update are refused before unpacking'

prepare signature-verified
run_update success
completed
status_signature verified
jq -e '.source == "internet" and .result == "success"' "$TARGET/out/ops/update/status.json" >/dev/null \
  || fail 'signed internet update did not record success'
echo '  ok: a correct signature passes and is recorded'

prepare browser-signed-bundle
mkdir "$CASE/downloaded"
browser_bundle="$CASE/downloaded/lesson3-online-deploy.tar.gz"
cp "$NEW.tar.gz" "$browser_bundle"
cp "$NEW.tar.gz.sha256" "$browser_bundle.sha256"
cp "$NEW.tar.gz.sig" "$browser_bundle.sig"
browser_update() {
  stub_run "$1" "$NEW" LESSON3_BROWSER_UPDATE_FROM=v1.0 \
    LESSON3_BROWSER_UPDATE_RUN_ID=12345678-1234-1234-1234-123456789abc ALLOW_UNSIGNED_UPDATE=1 \
    bash "$TARGET/update.sh" --from "$browser_bundle" "$TARGET"
}
browser_update missing-image
failed_with 'A downloaded image is missing'
[[ ! -e "$PENDING" ]] || fail 'missing images left a pending browser update'
count_is pull 0
count_is backup 0
browser_update backup
failed_with 'backup'
[[ "$(<"$PENDING/phase")" == staged && "$(<"$PENDING/signature")" == verified ]] ||
  fail 'the browser did not keep verified early retry evidence'
printf 'override\n' >"$PENDING/signature"
browser_update success
failed_with 'without a verified signature is unfinished'
printf 'verified\n' >"$PENDING/signature"
cp "$PENDING/update-file" "$CASE/approved-update"
printf 'internet %064d\n' 0 >"$PENDING/update-file"
browser_update success
failed_with 'Choose the same update file'
cp "$CASE/approved-update" "$PENDING/update-file"
browser_update success
completed
count_is pull 0
status_signature verified
jq -e '.browserRunId == "12345678-1234-1234-1234-123456789abc"' "$TARGET/out/ops/update/status.json" >/dev/null ||
  fail 'the browser attempt ID was lost'
echo '  ok: the browser installs verified cached pins and only retries the same signed update'

# Without a file, both the installed updater and one run from an unpacked download stop before
# taking the lock, and tell the technician to give the installed updater the signed download.
for updater in - installed; do
  prepare "unsigned-folder$updater"
  run_update success "$NEW" "$updater"
  failed_with "accepts only signed updates.*with its .sha256 and .sig files.*$TARGET/update.sh --bundle "
  ! grep -qi 'extract' "$TMP/output" || fail 'told the technician to unpack and run a download first'
  [[ ! -s "$CASE/tar-calls" && ! -e "$PENDING" && ! -s "$CASE/calls" && ! -e "$TARGET/out/ops/update" ]] \
    || fail "an update without a signed file ($updater) did something"
  active_unchanged
done
echo '  ok: without a signed file, the updater points to the signed download and changes nothing'

# The private copy of a downloaded bundle needs room on the installation disk: check it first.
prepare low-space
run_update space
refused_before_unpacking low-space 'not enough free disk space'
status_signature pending
echo '  ok: too little disk space stops a bundle update before it is copied'

prepare unsigned-override
ALLOW_UNSIGNED_UPDATE=1 run_update success "$NEW" "$TMP/unsigned/other-key.tar.gz"
completed
grep -Fq 'WARNING: not checking that this update comes from ARES' "$TMP/output" || fail 'override printed no warning'
status_signature override
# After a success, an override attempt that fails its first checks keeps that success visible and
# records the override beside it, every time.
cp "$TARGET/out/ops/update/status.json" "$CASE/success.json"
cp "$NEXT.tar.gz" "$TMP/unsigned/bad-checksum.tar.gz"
printf '%064d  bad-checksum.tar.gz\n' 0 >"$TMP/unsigned/bad-checksum.tar.gz.sha256"
for attempt in 1 2; do
  ALLOW_UNSIGNED_UPDATE=1 run_update success "$NEXT" "$TMP/unsigned/bad-checksum.tar.gz"
  failed_with 'checksum did not match'
  grep -Fq 'WARNING: not checking that this update comes from ARES' "$TMP/output" || fail 'override printed no warning'
  jq -e --slurpfile before "$CASE/success.json" \
    '(.unsignedOverride | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T")) and (del(.unsignedOverride) == $before[0])' \
    "$TARGET/out/ops/update/status.json" >/dev/null || fail "override attempt $attempt was not recorded beside the success"
done
[[ "$(grep -o unsignedOverride "$TARGET/out/ops/update/status.json" | wc -l)" == 1 ]] || fail 'override recorded twice'
echo '  ok: ALLOW_UNSIGNED_UPDATE=1 is allowed from the terminal with a warning and a status record'

# An installation from before signing must be able to check signatures before it trusts a key.
prepare no-ssh-keygen
rm "$TARGET/update-signers" "$CASE/original/update-signers"
run_update old-ssh-keygen "$NEW" -
failed_with 'cannot check signed updates. Install a current OpenSSH client'
[[ ! -e "$PENDING" && ! -s "$CASE/calls" && ! -e "$TARGET/update-signers" ]] || fail 'update went on without a working ssh-keygen'
active_unchanged
echo '  ok: an installation without a working ssh-keygen is told to install it before it trusts a key'

# An installation from before signing updates on checksums, then trusts the shipped key.
prepare no-trusted-key
rm "$TARGET/update-signers" "$CASE/original/update-signers"
run_update success "$NEW" -
completed
status_signature no-trusted-key
[[ ! -e "$ARCHIVE/previous/update-signers" ]] || fail 'previous snapshot invented a trusted key'
cmp -s "$TARGET/update-signers" "$NEW/update-signers" || fail 'the new release key was not trusted after the update'
installed_is_original
run_update success "$NEXT" "$TMP/unsigned/other-key.tar.gz"
failed_with 'damaged or not from ARES'
[[ "$(cat "$TARGET/VERSION")" == v1.1 && ! -s "$CASE/calls" && ! -s "$CASE/tar-calls" ]] || fail 'unsigned follow-up update was not refused'
run_update success "$NEXT"
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.2 ]] || fail 'signed follow-up update failed'
echo '  ok: an installation without a trusted key updates on checksums and requires signatures afterwards'

# Key rotation: a release signed by the current key ships the new key. A failed start must not
# switch keys early, so the retry is still checked against the current key.
prepare key-rotation
rotated="$TMP/rotated"
cp -R "$NEW" "$rotated"
cp "$TMP/keys/other.signers" "$rotated/update-signers"
pack "$rotated"
TEST_NO_GO_BACK=1 run_update startup "$rotated"
failed_with 'a migration may have run'
cmp -s "$TARGET/update-signers" "$TMP/keys/trusted.signers" || fail 'a failed update switched the trusted key'
run_update success "$rotated"
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.1 ]] || fail 'rotation retry failed'
cmp -s "$TARGET/update-signers" "$TMP/keys/other.signers" || fail 'the rotated key was not trusted after the update'
cmp -s "$ARCHIVE/previous/update-signers" "$TMP/keys/trusted.signers" || fail 'previous key not kept for recovery'
installed_is_original
cp -R "$NEXT" "$TMP/next-old-key" && pack "$TMP/next-old-key" trusted
run_update success "$TMP/next-old-key"
failed_with 'damaged or not from ARES'
cp -R "$NEXT" "$TMP/next-new-key" && pack "$TMP/next-new-key" other
run_update success "$TMP/next-new-key"
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.2 ]] || fail 'update signed by the rotated key failed'
echo '  ok: key rotation trusts the new key only after the rotating update succeeds'


# ─── Going back (#848) ────────────────────────────────────────────────────────────────────────────────
go_back_copies() { find "$GO_BACK_DIR" -maxdepth 1 -name 'lesson3-go-back-*' 2>/dev/null | sort; }
gcount_is() {
  local count
  count="$(grep -c "^$1$" "$CASE/go-back-calls" || true)"
  [[ "$count" == "$2" ]] || fail "expected $2 go-back $1 calls, got $count"
}
# The installation is the previous version again, with its own data, and the update is closed.
# $1: how many go-back restores ran (a failed one is tried again).
went_back() {
  [[ "$RESULT" == 3 ]] || fail "update did not report going back (exit $RESULT)"
  active_unchanged
  for file in install.sh update.sh go-back.sh NOTICE; do
    cmp -s "$TARGET/$file" "$CASE/original/$file" || fail "$file was not put back"
  done
  [[ "$(cat "$CASE/database")" == original ]] || fail 'data from before the update was not put back'
  [[ ! -e "$PENDING" && ! -e "$ARCHIVE" ]] || fail 'the update was not closed after going back'
  compgen -G "$TARGET/releases/v1.0-to-v1.1.went-back-*" >/dev/null || fail 'the failed update left no record'
  jq -e '.result == "went-back" and .phase == "went-back" and
    .message == "Version v1.1 did not start, so Content Manager went back to version v1.0. Nothing was lost."' \
    "$TARGET/out/ops/update/status.json" >/dev/null || fail 'status does not say it went back'
  # ⚑ The copy stays after going back; only a later successful update removes it.
  WENT_BACK_COPY="$(cat "$TARGET"/releases/v1.0-to-v1.1.went-back-*/go-back | tail -n1)"
  if [[ ! -f "$WENT_BACK_COPY" ]] || ! grep -qxF "$WENT_BACK_COPY" <<<"$(go_back_copies)"; then
    fail 'the go-back copy was removed before a later update succeeded'
  fi
  grep -Fq '"state": "accepted"' "$TARGET/out/ops/restore-journal.json" || fail 'restore journal not accepted'
  [[ "$(cat "$CASE/app")" == running ]] || fail 'the previous version was not started'
  gcount_is restore "${1:-1}"
  gcount_is up "${2:-1}"
}

for stage in health startup; do
  prepare "go-back-$stage"
  run_update "$stage"
  went_back
  # Order: copy with the app stopped, room to go back, then stop everything, put files back, restore, start (§10a; stubs enforce).
  [[ "$(grep -vx health-previous "$CASE/go-back-calls")" == $'stop\ndump\nroom\nstop-all\npostgres\nrestore\nup' ]] \
    || fail "wrong go-back order: $(paste -sd' ' "$CASE/go-back-calls")"
  count_is backup 1
  # ⚑ Nobody could reach the new version: it never got its port, so nothing saved on it is lost (R2).
  count_is open 0
  count_is health-open 0
  # Trying the same update again is a fresh attempt. Once it succeeds, the copy kept after going back
  # is retired; only the new update's copy is left.
  run_update success
  completed
  count_is backup 2
  [[ ! -e "$WENT_BACK_COPY" && "$(go_back_copies | wc -l)" == 1 ]] || fail 'a successful update did not retire the older go-back copy'
  echo "  ok: a new version that fails at $stage goes back by itself, with the data from before the update"
done

# ⚑ A new copy never takes the name of one already kept (names are to the second, and a retry after
# going back can start within the same second). Copies of this installation fill the next 30 seconds.
prepare go-back-copy-name-taken
mkdir -m 0700 "$GO_BACK_DIR"
key="$(cd "$TARGET" && pwd -P | sha256sum | cut -c1-16)"
now="$(date -u +%s)"
for offset in $(seq 0 30); do
  printf 'kept copy %s\n' "$offset" >"$GO_BACK_DIR/lesson3-go-back-$key-$(date -u -d "@$((now + offset))" +%Y%m%dT%H%M%SZ).tar"
done
run_update health
went_back
for offset in $(seq 0 30); do
  name="$GO_BACK_DIR/lesson3-go-back-$key-$(date -u -d "@$((now + offset))" +%Y%m%dT%H%M%SZ).tar"
  [[ "$(cat "$name")" == "kept copy $offset" ]] || fail "a new go-back copy overwrote a kept one ($name)"
done
[[ "$(go_back_copies | wc -l)" == 32 ]] || fail 'the update did not make a copy of its own beside the kept ones'
echo '  ok: a new go-back copy never takes the name of one already kept'

# The same for the record an update that went back leaves: never moved into one already there.
prepare went-back-record-name-taken
mkdir -p "$TARGET/releases"
now="$(date -u +%s)"
for offset in $(seq 0 30); do
  record="$TARGET/releases/v1.0-to-v1.1.went-back-$(date -u -d "@$((now + offset))" +%Y%m%dT%H%M%SZ)"
  mkdir "$record"
  printf 'earlier record %s\n' "$offset" >"$record/go-back"
done
run_update health
went_back
for offset in $(seq 0 30); do
  record="$TARGET/releases/v1.0-to-v1.1.went-back-$(date -u -d "@$((now + offset))" +%Y%m%dT%H%M%SZ)"
  [[ "$(ls -A "$record")" == go-back && "$(cat "$record/go-back")" == "earlier record $offset" ]] \
    || fail "an update that went back wrote into an earlier record ($record)"
done
[[ "$(compgen -G "$TARGET/releases/v1.0-to-v1.1.went-back-*" | wc -l)" == 32 ]] || fail 'the update that went back left no record of its own'
echo '  ok: the record of an update that went back never goes into an earlier one'

# Killed (power cut) once each phase is on disk: the same command carries on and ends the same way.
for phase in backed-up copied activating going-back restoring restored went-back; do
  prepare "go-back-killed-$phase"
  INTERRUPT="$phase" run_update health
  [[ "$RESULT" == 137 ]] || fail "the test did not interrupt after $phase"
  [[ "$(cat "$PENDING/phase")" == "$phase" ]] || fail "interrupted at the wrong phase ($phase)"
  run_update health
  went_back
  count_is backup 1
  gcount_is dump 1
  echo "  ok: killed after '$phase', the same command resumes and goes back"
done
prepare killed-opening
INTERRUPT=opening run_update success
[[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == opening ]] || fail 'the test did not interrupt after opening'
run_update open-health
failed_with 'was not taken back by itself'
run_update success
completed
gcount_is restore 0
echo "  ok: killed after 'opening', the same command finishes the update and never goes back by itself"
# ⚑ R1 (review 2026-12-18): killed once it answered privately, before it has its port ("publishing"): the
# same command gives it its port, or goes back when that fails before anyone could reach it.
prepare killed-publishing
INTERRUPT=publishing run_update success
[[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == publishing ]] || fail 'the test did not interrupt after publishing'
run_update success
completed
gcount_is restore 0
prepare killed-publishing-port-taken
INTERRUPT=publishing run_update open-start
[[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == publishing ]] || fail 'the test did not interrupt after publishing'
run_update open-start
went_back
count_is backup 1
gcount_is dump 1
echo "  ok: killed after 'publishing', the same command opens it, or goes back if its port cannot be given"

# ⚑ R3 (review 2026-12-18): killed right after the update that went back is archived, before it is marked
# closed. The same command finishes the close and says it went back; it does not try the version again.
prepare go-back-killed-archived
INTERRUPT=archived run_update health
[[ "$RESULT" == 137 && ! -e "$PENDING" ]] || fail 'the test did not interrupt after archiving'
record="$(compgen -G "$TARGET/releases/v1.0-to-v1.1.went-back-*")"
[[ "$(cat "$record/phase")" == went-back ]] || fail 'the archived update is not left at went-back'
[[ ! -e "$TARGET/.update-private-compose.yaml" ]] || fail 'the close left the private Compose file before archiving'
cp "$CASE/calls" "$CASE/calls-before"
cp "$CASE/go-back-calls" "$CASE/go-back-calls-before"
run_update health
went_back
grep -Fq 'finishing the last update, which went back to v1.0' "$TMP/output" || fail 'the rerun does not say it finishes the close'
grep -Fq 'version v1.1 did not start, so Content Manager went back to version v1.0. Nothing was lost.' "$TMP/output" \
  || fail 'the rerun does not say the update went back'
[[ "$(cat "$record/phase")" == closed ]] || fail 'the rerun did not close the record'
if ! cmp -s "$CASE/calls" "$CASE/calls-before" || ! cmp -s "$CASE/go-back-calls" "$CASE/go-back-calls-before"; then
  fail 'finishing the close touched Docker, the backup or the database'
fi
# Closed, the same command is a new attempt again.
run_update success
completed
count_is backup 2
echo "  ok: killed right after archiving an update that went back, the same command only finishes the close"

# ⚑ R1 (review 2026-12-17): killed from the go-back copy on (the app is stopped), then the same command
# with too little room left to unpack the update file or pass a space check: it carries on from the files
# the first attempt kept, without unpacking, downloading or checking space again. Another file is refused.
for phase in copied activating publishing opening; do
  prepare "resume-low-space-$phase"
  INTERRUPT="$phase" run_update success
  [[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == "$phase" ]] || fail "the test did not interrupt after $phase"
  run_update success "$NEXT"
  failed_with 'conflicting bundle'
  [[ "$(cat "$PENDING/phase")" == "$phase" ]] || fail "another update file moved the update on ($phase)"
  : >"$CASE/tar-calls"
  run_update space
  completed
  count_is pull 1
  count_is backup 1
  gcount_is dump 1
  [[ ! -s "$CASE/tar-calls" ]] || fail "resuming at '$phase' unpacked the update file again"
  echo "  ok: killed after '$phase', the same command finishes from the kept files with too little room to unpack"
done
# The same with a new version that does not start: it goes back, also with too little room to unpack.
for phase in copied activating; do
  prepare "resume-low-space-health-$phase"
  INTERRUPT="$phase" run_update health
  [[ "$RESULT" == 137 ]] || fail "the test did not interrupt after $phase"
  : >"$CASE/tar-calls"
  run_update space-health
  went_back
  [[ ! -s "$CASE/tar-calls" ]] || fail "going back after '$phase' unpacked the update file again"
done
echo "  ok: killed after 'copied' or 'activating', a new version that does not start still goes back with too little room to unpack"

# ⚑ ONCE PEOPLE CAN USE THE NEW VERSION IT IS NEVER TAKEN BACK BY ITSELF (R2). It answered while
# private, then fails once opened: work may be saved on it, so the update stops and names ARES.
# open-start-ran: Compose failed after the app ran with its port; open-start-unknown: Docker cannot say
# whether it ran (R1, review 2026-12-18: unknown counts as used); open-health: it ran, then did not answer.
for stage in open-start-ran open-start-unknown open-health; do
  prepare "opened-then-$stage"
  run_update "$stage"
  failed_with 'was not taken back by itself, because work may already have been saved on it. Call ARES.'
  [[ "$(cat "$PENDING/phase")" == opening && "$(cat "$TARGET/VERSION")" == v1.0 ]] || fail "$stage: wrong state after a failure once opened"
  cmp -s "$TARGET/compose.yaml" "$NEW/compose.yaml" || fail "$stage: the new version was taken away"
  gcount_is restore 0
  gcount_is postgres 0
  [[ "$(cat "$CASE/database")" == migrated ]] || fail "$stage: the data saved on the new version was replaced"
  jq -e '.result == "failed" and (.message | test("Call ARES"))' "$TARGET/out/ops/update/status.json" >/dev/null \
    || fail "$stage: status does not say to call ARES"
  grep -Fq 'may hold new work, so it was not taken back by itself' "$TMP/output" || fail "$stage: the terminal does not say why"
  run_update success
  completed
  count_is backup 1
  gcount_is restore 0
  echo "  ok: a new version that fails at $stage once opened is kept and named for ARES, never taken back"
done
# ⚑ R1 (review 2026-12-18): it answered privately, but giving it its port fails before Docker ever runs it
# with the port (another program holds the port), or Compose hangs while trying. Nobody could reach it,
# so it goes back by itself, with the data from before the update.
for stage in open-start open-start-hang; do
  prepare "port-not-given-$stage"
  READY_SECONDS=2 run_update "$stage"
  went_back
  count_is open 1
  count_is ps 1
  count_is health-open 0
  [[ "$(cat "$CASE/database")" == original ]] || fail "$stage: the data from before the update was not put back"
  echo "  ok: a new version that cannot be given its port ($stage) goes back by itself"
done

# ⚑ R4 (review 2026-12-18): the Compose CLI stalls before the private probe's own timer starts, and again
# when the log is printed on the way to going back. Both are bounded: the update still goes back in time.
prepare probe-stall
started_at=$SECONDS
READY_SECONDS=2 run_update probe-stall
went_back
(( SECONDS - started_at < 60 )) || fail "a stalled Compose CLI held the update for $((SECONDS - started_at)) seconds"
echo '  ok: a Compose CLI that stalls during the check or the log does not keep the update from going back'
# Killed between the two renames of the scripts folder: there is no scripts folder, which both
# commands read before anything else, yet the same command carries on (review 2026-12-14).
scripts_cut() {
  [[ "$RESULT" == 137 && ! -e "$TARGET/scripts" && -d "$TARGET/.go-back-scripts" && -d "$TARGET/.go-back-replaced" ]] \
    || fail "$1 was not stopped between the two renames of the scripts folder"
}
scripts_whole() {
  [[ ! -e "$TARGET/.go-back-scripts" && ! -e "$TARGET/.go-back-replaced" ]] || fail 'the scripts folder swap left a folder behind'
}
prepare go-back-killed-scripts-renames
INTERRUPT=scripts-set-aside run_update health
scripts_cut 'going back by itself'
for item in scripts .go-back-scripts .go-back-replaced; do ls -A "$TARGET/$item" >"$CASE/before-$item" 2>&1 || true; done
# (The killed updater's unpacked bundle is removed by the next updater, not by go-back.sh.)
rm -rf "$TARGET"/.update-file.*
stub_run success "$NEW" bash "$TARGET/go-back.sh"
failed_with 'An update has not finished'
for item in scripts .go-back-scripts .go-back-replaced; do
  [[ "$(ls -A "$TARGET/$item" 2>&1)" == "$(cat "$CASE/before-$item")" ]] || fail "looking with go-back.sh moved $item"
done
run_update health
went_back
scripts_whole
echo '  ok: killed between the renames of the scripts folder, the same update command finishes going back'
# Killed inside the restore, before and after it finished: its journal decides, never a new restore.
for stage in restore-killed-swapped restore-killed-accepted; do
  prepare "go-back-$stage"
  run_update "$stage"
  [[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == restoring ]] || fail "$stage did not stop while restoring"
  run_update health
  went_back
  if [[ "$stage" == restore-killed-swapped ]]; then gcount_is resume 1; else gcount_is resume 0; fi
  echo "  ok: killed inside the restore ($stage), the journal finishes it without a second restore"
done
# The same for a run killed while it was still copying: no partial copy is ever used.
prepare go-back-killed-copying
mkdir -m 0700 "$GO_BACK_DIR"
INTERRUPT=backed-up run_update health
copy="$(cat "$PENDING/go-back")"
printf 'partial' >"$copy.partial"
run_update health
went_back
[[ ! -e "$copy.partial" ]] || fail 'a partial go-back copy was left behind'
echo '  ok: a partial go-back copy from a killed run is never used and is removed'

# Going back also fails: stop, keep everything, say ARES must be called; the same command carries on.
for stage in restore previous-start previous-health; do
  prepare "go-back-fails-$stage"
  run_update "$stage"
  [[ "$RESULT" == 1 ]] || fail "$stage: a failed go-back did not fail"
  grep -Fq 'going back to version v1.0 did not finish' "$TMP/output" || fail "$stage: no plain failure message"
  jq -e '.result == "failed" and (.message | test("Call ARES")) and (.message | test("Nothing has been deleted"))' \
    "$TARGET/out/ops/update/status.json" >/dev/null || fail "$stage: status does not say to call ARES"
  [[ -d "$PENDING" && -n "$(go_back_copies)" && -d "$PENDING/previous" ]] || fail "$stage: a failed go-back deleted something"
  [[ "$(cat "$TARGET/VERSION")" == v1.0 ]] || fail "$stage: wrong version after a failed go-back"
  run_update success
  case "$stage" in
    restore) went_back 2 1 ;;
    previous-start|previous-health) went_back 1 2 ;;
  esac
  echo "  ok: when going back also fails ($stage), everything is kept, ARES is named, and a re-run finishes it"
done

# The copy cannot be made (the dump fails, too little space, a file name going back would refuse), or it
# is not complete (the dump, the archive or one file is cut short, and no command reported an error):
# nothing is updated and the app runs again.
for stage in copy copy-space copy-bad-name copy-cut-dump copy-cut-names copy-cut copy-short; do
  prepare "go-back-$stage-fails"
  run_update "$stage"
  failed_with 'Content Manager was started again and was not updated'
  [[ "$stage" != copy-space ]] || failed_with 'not enough free disk space in .* for the go-back copy'
  [[ ! "$stage" =~ ^copy-(cut|short)$ ]] || failed_with 'The go-back copy is not complete'
  active_unchanged
  [[ "$(cat "$CASE/app")" == running && "$(cat "$PENDING/phase")" == backed-up ]] || fail "a failed copy ($stage) left the app stopped"
  [[ -z "$(go_back_copies)" && -z "$(find "$GO_BACK_DIR" -mindepth 1)" ]] || fail "a failed copy ($stage) left a file behind"
  count_is up 0
  if [[ "$stage" == copy-space ]] && grep -qx dump "$CASE/go-back-calls"; then fail 'the copy was dumped without the space for it'; fi
  run_update success
  completed
  count_is backup 1
done
echo '  ok: a go-back copy that cannot be made or is cut short (dump, space, file name, archive, one file) leaves the app running and the update resumable'

# The go-back folder must be private to the account that runs the update.
for unusable in open-folder not-a-folder; do
  prepare "go-back-folder-$unusable"
  if [[ "$unusable" == open-folder ]]; then mkdir -m 0755 "$GO_BACK_DIR"; else touch "$GO_BACK_DIR"; fi
  run_update success
  failed_with 'for the go-back copy cannot be used.*Nothing was changed'
  active_unchanged
  count_is backup 0
  count_is pull 0
done
echo '  ok: a go-back folder that is not private (0700, this account) stops the update before anything changes'

# The copy is private, recorded in previous.json, and removed only when the NEXT update succeeds.
prepare go-back-copy-lifecycle
run_update success
completed
first="$(go_back_copies)"
key="$(cd "$TARGET" && pwd -P | sha256sum | cut -c1-16)"
[[ "$first" == "$GO_BACK_DIR/lesson3-go-back-$key-"* && "$first" =~ /lesson3-go-back-[0-9a-f]{16}-[0-9]{8}T[0-9]{6}Z\.tar$ ]] \
  || fail 'no go-back copy named for this installation after a successful update'
[[ "$(stat -c %a "$GO_BACK_DIR")" == 700 && "$(stat -c %a "$first")" == 600 ]] || fail 'go-back copy is not private'
[[ "$(stat -c %u "$GO_BACK_DIR")" == "$(id -u)" ]] || fail 'go-back folder belongs to another account'
jq -e --arg copy "$first" '.goBack == $copy and (.goBackAt | test("^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z$"))' \
  "$TARGET/out/ops/update/previous.json" >/dev/null || fail 'previous.json does not record the go-back copy'
installed_is_original
cp -p "$TARGET/install.sh" "$TARGET/update.sh" "$TARGET/go-back.sh" "$TARGET/NOTICE" "$CASE/original/"
sleep 1
run_update health "$NEXT"
[[ "$RESULT" == 3 && "$(cat "$TARGET/VERSION")" == v1.1 ]] || fail 'a failed next update did not go back'
# Both stay: the last success's copy (a deliberate go-back to v1.0 is still possible) and the failed
# attempt's own copy.
if [[ "$(go_back_copies | wc -l)" != 2 ]] || ! grep -qxF "$first" <<<"$(go_back_copies)"; then
  fail 'a failed next update removed a go-back copy'
fi
failed_copy="$(go_back_copies | grep -vxF "$first")"
run_update success "$NEXT"
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.2 ]] || fail 'next update failed'
second="$(go_back_copies)"
[[ -n "$second" && "$second" != "$first" && ! -e "$first" && ! -e "$failed_copy" ]] \
  || fail 'the next successful update did not retire the older go-back copies'
jq -e --arg copy "$second" '.goBack == $copy and .version == "v1.1"' "$TARGET/out/ops/update/previous.json" >/dev/null \
  || fail 'previous.json does not record the new go-back copy'
echo '  ok: the go-back copy is 0600 in a 0700 folder, recorded, kept after a failed update, removed after the next success'

# ⚑ ONE GO-BACK FOLDER, SEVERAL INSTALLATIONS (R3): an update retires only its own installation's copies.
prepare shared-folder-a
run_update success
completed
A_CASE="$CASE" A_TARGET="$TARGET" A_COPY="$(go_back_copies)" SHARED="$GO_BACK_DIR"
# Copies of a third installation, one older and one newer than everything here.
for stamp in 20200101T000000Z 29991231T235959Z; do
  touch "$SHARED/lesson3-go-back-0123456789abcdef-$stamp.tar"
done
prepare shared-folder-b
GO_BACK_DIR="$SHARED"
run_update success
completed
B_COPY="$(go_back_copies | grep -vxF "$A_COPY" | grep -v 0123456789abcdef)"
[[ -n "$B_COPY" && -f "$A_COPY" ]] || fail "another installation's successful update removed this one's go-back copy"
[[ "$(go_back_copies | grep -c 0123456789abcdef)" == 2 ]] || fail "an update removed a third installation's copies"
# Its own next success retires its own copy, and only that.
installed_is_original
cp -p "$TARGET/install.sh" "$TARGET/update.sh" "$TARGET/go-back.sh" "$TARGET/NOTICE" "$CASE/original/"
run_update success "$NEXT"
[[ "$RESULT" == 0 && ! -e "$B_COPY" && -f "$A_COPY" && "$(go_back_copies | wc -l)" == 4 ]] \
  || fail "an installation's next update did not retire exactly its own older copy"
# The first installation can still go back.
CASE="$A_CASE" TARGET="$A_TARGET" PENDING="$A_TARGET/.update-pending" ARCHIVE="$A_TARGET/releases/v1.0-to-v1.1"
COPY="$A_COPY"
stub_run success "$NEW" bash "$TARGET/go-back.sh" --confirm GO-BACK
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.0 && "$(cat "$CASE/database")" == original ]] \
  || fail 'an installation could not go back after another one updated'
echo "  ok: installations sharing the go-back folder keep each other's copies; each retires only its own"

# ⚑ AN UNFINISHED RESTORE WOULD BLOCK GOING BACK (R4): the update refuses before it stops or changes anything.
for state in staging checked swapped live-check-failed undo-approved reversed; do
  prepare "restore-unfinished-$state"
  mkdir -p "$TARGET/out/ops"
  printf '{\n  "version": "1",\n  "state": "%s",\n  "backup": "remote:daily/x.dump.age"\n}\n' "$state" \
    >"$TARGET/out/ops/restore-journal.json"
  run_update success
  failed_with "A restore of a backup has not finished (state '$state')"
  failed_with 'The update did not start; Content Manager was not changed.'
  active_unchanged
  [[ ! -e "$PENDING" && ! -s "$CASE/calls" && ! -s "$CASE/go-back-calls" && "$(cat "$CASE/app")" == running ]] \
    || fail "an unfinished restore ($state) did not stop the update before anything changed"
done
# A finished restore does not block it: going back supersedes it (restore-db.sh's own rule).
for state in provisional accepted undone; do
  prepare "restore-finished-$state"
  mkdir -p "$TARGET/out/ops"
  printf '{\n  "version": "1",\n  "state": "%s",\n  "backup": "remote:daily/x.dump.age"\n}\n' "$state" \
    >"$TARGET/out/ops/restore-journal.json"
  run_update success
  completed
done
echo '  ok: an unfinished restore stops an update before anything changes; a finished one does not'

# The time a deliberate go-back names is when the app stopped and the copy was taken, not when the
# update began: a slow download keeps teachers working, and their work is in the copy.
prepare go-back-copy-time
run_update slow-pull
completed
copy_at="$(jq -r .goBackAt "$TARGET/out/ops/update/previous.json")"
stamp="$(go_back_copies)"; stamp="${stamp##*-}"; stamp="${stamp%.tar}"
named_at="${stamp:0:4}-${stamp:4:2}-${stamp:6:2}T${stamp:9:2}:${stamp:11:2}:${stamp:13:2}Z"
[[ "$copy_at" == "$(cat "$CASE/stopped-at")" ]] || fail "goBackAt ($copy_at) is not when the app stopped ($(cat "$CASE/stopped-at"))"
[[ "$copy_at" != "$named_at" ]] || fail 'the test download did not take long enough to tell the two times apart'
stub_run success "$NEW" bash "$TARGET/go-back.sh"
grep -Fq "was made on $(date -u -d "$copy_at" '+%-d %B %Y at %H:%M UTC')." "$TMP/output" \
  || fail 'go-back.sh does not name the moment the copy was taken'
echo '  ok: the go-back time is when the app stopped for the copy, after a slow download'

# ⚑ R5 (review 2026-12-16): a go-back that a power cut stopped carries on without checking a signature,
# and must keep how the update's signature was judged, also an ARES technician's override.
for override in 1 ''; do
  prepare "go-back-killed-signature-${override:-verified}"
  ALLOW_UNSIGNED_UPDATE="$override" INTERRUPT=restoring run_update health
  [[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == restoring ]] || fail 'the test did not interrupt the go-back'
  run_update health
  went_back
  if [[ -n "$override" ]]; then status_signature override; else status_signature verified; fi
done
echo '  ok: an interrupted go-back keeps the signature outcome of the update (verified, or the override)'

# Power cut while going back, then the same command with the update file still attached, but too little
# space left to unpack it again: going back needs nothing from the file, so it carries on (R6).
for phase in going-back restoring restored; do
  prepare "go-back-resume-low-space-$phase"
  INTERRUPT="$phase" run_update health
  [[ "$RESULT" == 137 ]] || fail "the test did not interrupt after $phase"
  : >"$CASE/tar-calls"
  run_update space
  went_back
  [[ ! -s "$CASE/tar-calls" ]] || fail "carrying on going back ($phase) unpacked the update again"
done
# It must still be the same update: another file, or the same release another way, is refused.
prepare go-back-resume-other-file
INTERRUPT=restoring run_update health
for other in "$NEXT" "$TMP/conflicting"; do
  run_update health "$other"
  failed_with 'conflicting bundle'
  [[ "$(cat "$PENDING/phase")" == restoring ]] || fail 'a conflicting file moved the go-back on'
done
run_update health "$NEW" -
failed_with 'accepts only signed updates'
run_update health
went_back
echo '  ok: an interrupted go-back carries on without unpacking or space checks, only for the same update file'

# The failed release's database service may differ or have stopped. Going back brings up the
# previous one (app still stopped) before restoring; if it cannot, it stops and says so.
prepare go-back-previous-postgres
run_update previous-postgres
[[ "$RESULT" == 1 && "$(cat "$PENDING/phase")" == restoring ]] || fail 'a previous database that does not start did not stop going back'
grep -Fq 'the database of version v1.0 did not start' "$TMP/output" || fail 'no plain message for the previous database'
gcount_is restore 0
run_update health
went_back
echo "  ok: going back brings up the previous version's database service before restoring"

# ⚑ R1 (review 2026-12-15): a migration that never ends. Compose waits for it before it starts the app,
# so the five minutes must count from the start, and going back must stop it before restoring.
prepare go-back-migrate-hang
started_at=$SECONDS
READY_SECONDS=2 run_update migrate-hang
(( SECONDS - started_at < 25 )) || fail 'a hung migration was waited for beyond the deadline'
went_back
grep -Fq 'did not finish within five minutes (the database update may have hung)' "$TMP/output" \
  || fail 'the terminal does not say the start did not finish'
[[ "$(grep -n -m1 stop-all "$CASE/go-back-calls" | cut -d: -f1)" -lt "$(grep -n -m1 restore "$CASE/go-back-calls" | cut -d: -f1)" ]] \
  || fail 'the failed migration was not stopped before the restore'
[[ "$(cat "$CASE/migrate")" != running ]] || fail 'the failed migration still runs'
echo '  ok: a migration that hangs is given up on within the deadline and stopped before going back'

# ⚑ R2 (review 2026-12-15): a restore of a backup running when the update starts. The stubs above also
# check that the restore lock is held during every step of every update and go-back in this file.
prepare restore-running
mkdir -p "$TARGET/out/ops"
(exec 9>>"$TARGET/out/ops/.restore.lock" && flock 9 && exec sleep 300) &
holder=$!
until ! flock -n "$TARGET/out/ops/.restore.lock" true; do :; done
run_update success
failed_with 'A restore of a backup is running. Wait for it to finish, then try again.'
failed_with 'Content Manager was not changed'
active_unchanged
[[ ! -e "$PENDING" && ! -s "$CASE/calls" && ! -s "$CASE/go-back-calls" && "$(cat "$CASE/app")" == running ]] \
  || fail 'an update started while a restore was running'
kill "$holder"; wait "$holder" 2>/dev/null || true
run_update success
completed
echo '  ok: an update does not start while a restore of a backup runs, and holds the restore lock throughout'

# ⚑ R3 (review 2026-12-15): the private start is judged on what Compose makes of the new Compose file.
# The same release written another way, whose app port the text edit cannot remove, is refused before
# anything is stopped.
for form in four-spaces flow-list host-network; do
  prepare "private-compose-$form"
  release="$TMP/release-$form"
  rm -rf "$release"
  cp -R "$NEW" "$release"
  case "$form" in
    four-spaces) awk '{ match($0, /^ */); print substr($0, 1, RLENGTH) $0 }' "$NEW/compose.yaml" >"$release/compose.yaml" ;;
    flow-list)
      awk '/^    ports:$/ { getline port; getline own; sub(/^ *- /, "", port); sub(/^ *- /, "", own); print "    ports: [" port ", " own "]"; next } { print }' \
        "$NEW/compose.yaml" >"$release/compose.yaml" ;;
    host-network) sed 's/^  app:$/  app:\n    network_mode: host/' "$NEW/compose.yaml" >"$release/compose.yaml" ;;
  esac
  ! cmp -s "$release/compose.yaml" "$NEW/compose.yaml" || fail "the $form release was not rewritten"
  pack "$release"
  run_update success "$release"
  failed_with 'could not be prepared for a first start without its port. Content Manager was not changed. Call ARES.'
  active_unchanged
  count_is backup 0
  [[ "$(cat "$CASE/config-calls")" == config-private ]] || fail "the $form release was not judged by Compose"
  [[ "$(cat "$CASE/app")" == running && ! -s "$CASE/go-back-calls" && -z "$(go_back_copies)" ]] \
    || fail "the $form release stopped the app or took a copy"
  [[ ! -e "$TARGET/.update-private-compose.yaml" ]] || fail "the $form release left its private Compose file"
done
echo '  ok: a new Compose file whose port survives the private edit (indentation, flow list, host network) is refused first'

# ⚑ R4 (review 2026-12-15): killed between the renames, then killed again while the retry copies the
# scripts: the only loadable helpers (.go-back-replaced) must survive until a complete set is back.
prepare go-back-killed-scripts-twice
INTERRUPT=scripts-set-aside run_update health
scripts_cut 'going back by itself'
cp -Rp "$TARGET/.go-back-replaced" "$CASE/replaced-before"
INTERRUPT=scripts-copied run_update health
[[ "$RESULT" == 137 && ! -e "$TARGET/scripts" ]] || fail 'the retry was not stopped while copying the scripts'
diff -qr "$TARGET/.go-back-replaced" "$CASE/replaced-before" >/dev/null || fail 'the retry removed the only loadable scripts'
run_update health
went_back
scripts_whole
echo '  ok: killed again while the retry copies the scripts, the same update command still finishes going back'

# ⚑ R5 (review 2026-12-15): killed after the restore wrote "accepted" and before the restore files were
# given back to the account that owns out/ops. The run that carries on gives them back all the same.
prepare go-back-killed-before-give-back
INTERRUPT=restore-returned run_update health
[[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == restoring ]] || fail 'not stopped right after the restore'
grep -Fq '"state": "accepted"' "$TARGET/out/ops/restore-journal.json" || fail 'the restore had not finished'
: >"$CASE/chown-calls"
run_update health
went_back
gcount_is restore 1
if [[ "$(id -u)" == 0 ]]; then
  echo '  skip: giving back the restore files needs a non-root test user (out/ops must be another account)'
else
  grep -Eq "^-hR -- $(id -u):$(id -g) .*/out/ops/restore-journal.json$" "$CASE/chown-calls" \
    || fail 'the restore journal was not given back after the cut'
  echo '  ok: killed after the restore finished, the same command still gives the restore files back'
fi

# ⚑ R6 (review 2026-12-15): once the copy is written, going back must still fit: in the temporary folder
# the restore unpacks into, and on the database volume beside the live database. Otherwise nothing is
# updated, the copy is removed again, and the app runs again.
# room-files (review 2026-12-16): a small database with a 4 MB attachment, and room in the temporary folder
# for the dump but not for the whole copy, which restore-db.sh asks for first.
# ⚑ room-attached and room-shared (review 2026-12-17): the attachments are unpacked on their own volume,
# and where the temporary folder, the database and the attachments share one disk, that disk must hold
# all three at once (each alone fits, together they do not).
for stage in room-tmp room-db room-files room-attached room-shared; do
  prepare "go-back-$stage"
  run_update "$stage"
  failed_with 'to go back to the previous version'
  failed_with 'Content Manager was started again and was not updated'
  active_unchanged
  [[ "$(cat "$CASE/app")" == running && "$(cat "$PENDING/phase")" == backed-up ]] || fail "$stage: the app was left stopped"
  [[ -z "$(go_back_copies)" ]] || fail "$stage: the copy was kept"
  count_is up 0
  run_update success
  completed
  count_is backup 1
done
echo '  ok: too little room to go back (temporary folder, database disk, large attachments, their disk, one shared disk) stops the update after the copy and before any migration'

# ⚑ R7 (review 2026-12-15): the copy is root's alone. An update by another login keeps none and says so;
# as root, a go-back folder that another account owns is refused.
prepare go-back-not-root
FAKE_ROOT=0 run_update success
completed
grep -Fq 'this update does not run as root, so it keeps no copy to go back to' "$TMP/output" || fail 'no word that no copy was kept'
[[ ! -s "$CASE/runuser-calls" && "$(cat "$CASE/backup-as")" == same ]] || fail 'an update by another login switched login for its backup'
[[ -z "$(go_back_copies)" && ! -e "$GO_BACK_DIR" ]] || fail 'an update by another login made a go-back copy'
jq -e '.goBack == null' "$TARGET/out/ops/update/previous.json" >/dev/null || fail 'previous.json records a copy'
FAKE_ROOT=0 stub_run success "$NEW" bash "$TARGET/go-back.sh" --confirm GO-BACK
[[ "$RESULT" == 1 && "$(cat "$TARGET/VERSION")" == v1.1 ]] || fail 'go-back.sh ran for another login'
grep -Fq 'Going back needs root' "$TMP/output" || fail 'go-back.sh did not say it needs root'
prepare go-back-folder-not-roots
mkdir -m 0700 "$GO_BACK_DIR"
GO_BACK_OWNER=1000 run_update success
failed_with 'only root can open (owner root, mode 0700). Nothing was changed.'
active_unchanged
count_is backup 0
echo '  ok: only root keeps a go-back copy, in a folder root owns'

# ⚑ R8 (review 2026-12-15): the go-back folder moved between two updates. The next success retires the
# earlier copies where they were recorded: the last success's, and a failed attempt's kept after going back.
prepare go-back-folder-moved
run_update success
completed
first="$(go_back_copies)"
installed_is_original
cp -p "$TARGET/install.sh" "$TARGET/update.sh" "$TARGET/go-back.sh" "$TARGET/NOTICE" "$CASE/original/"
sleep 1
run_update health "$NEXT"
[[ "$RESULT" == 3 && "$(go_back_copies | wc -l)" == 2 ]] || fail 'the failed attempt did not keep its copy'
failed_copy="$(go_back_copies | grep -vxF "$first")"
GO_BACK_DIR="$CASE/go-back-elsewhere"
mkdir -m 0700 "$GO_BACK_DIR"
run_update success "$NEXT"
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.2 && -n "$(go_back_copies)" ]] || fail 'the update with the moved folder failed'
[[ ! -e "$first" && ! -e "$failed_copy" ]] || fail 'copies in the earlier folder were left behind'
echo '  ok: after the go-back folder moved, the next success retires the copies recorded in the old one'

# ⚑ R3 (review 2026-12-16): run as root (sudo, as a school updates), the update takes its encrypted backup
# as the login that owns out/ops, the backup login on a school server: its online destination is in that
# login's rclone settings, and its browser jobs use what the backup writes. Root-owned out/ops: as root.
if [[ "$(id -u)" == 0 ]]; then
  echo '  skip: the backup login checks need a non-root test user (it owns out/ops)'
else
  prepare backup-as-login
  run_update success
  completed
  [[ "$(cat "$CASE/runuser-calls")" == "$(id -un)" && "$(cat "$CASE/backup-as")" == "$(id -un)" ]] \
    || fail 'run as root, the backup did not run as the login that owns out/ops'
  grep -Fq "taking encrypted pre-migration backup as $(id -un)" "$TMP/output" || fail 'the updater does not say which login backs up'
  # A uid without a name cannot be switched to: stop before the backup, with nothing changed.
  prepare backup-as-nameless
  OPS_LOGIN=UNKNOWN run_update success
  failed_with 'The account that owns .*/out/ops (the backup login) has no valid name. Content Manager was not changed.'
  active_unchanged
  count_is backup 0
  count_is up 0
  [[ "$(cat "$CASE/app")" == running ]] || fail 'a nameless backup login left the app stopped'
  run_update success
  completed
  count_is backup 1
fi
prepare backup-as-root
OPS_OWNER=0:0 run_update success
completed
[[ ! -s "$CASE/runuser-calls" && "$(cat "$CASE/backup-as")" == same ]] || fail 'with out/ops owned by root, the backup switched login'
echo '  ok: run as root, the pre-update backup runs as the login that owns out/ops (root when root owns it)'

# ─── go-back.sh: going back on purpose ────────────────────────────────────────────────────────────────
run_go_back() { # stage go-back.sh arguments…
  local mode="$1"
  shift
  : >"$TMP/output"
  stub_run "$mode" "$NEW" bash "$TARGET/go-back.sh" "$@"
}
# A successful update to v1.1, then work saved in it.
updated_then_worked() {
  prepare "$1"
  run_update success
  completed
  COPY="$(go_back_copies)"
  : >"$CASE/go-back-calls"
  echo after-update >"$CASE/database"
}
unchanged_by_go_back() {
  [[ "$RESULT" != 0 ]] || fail "$1: go-back should not have run"
  [[ "$(cat "$TARGET/VERSION")" == v1.1 && "$(cat "$CASE/database")" == after-update && -f "$COPY" ]] \
    || fail "$1: go-back changed something"
  cmp -s "$TARGET/compose.yaml" "$NEW/compose.yaml" || fail "$1: go-back changed Compose"
  [[ ! -e "$TARGET/.go-back-pending" && ! -s "$CASE/go-back-calls" ]] || fail "$1: go-back started"
}
gone_back() {
  [[ "$RESULT" == 0 ]] || fail 'go-back failed'
  active_unchanged
  for file in install.sh update.sh go-back.sh; do cmp -s "$TARGET/$file" "$CASE/original/$file" || fail "$file not put back"; done
  [[ "$(cat "$CASE/database")" == original ]] || fail 'go-back did not put the data from before the update back'
  [[ -f "$COPY" && ! -e "$TARGET/out/ops/update/previous.json" && ! -e "$TARGET/.go-back-pending" ]] \
    || fail 'go-back removed its copy, or left its receipt or journal'
  [[ -z "$(compgen -G "$TARGET/.go-back-finished.*")" ]] || fail 'go-back left its finished record'
  if [[ -e "$ARCHIVE" ]] || ! compgen -G "$ARCHIVE.went-back-*" >/dev/null; then
    fail 'the undone update record was not set aside'
  fi
  jq -e '.result == "went-back" and .source == "go-back" and .toVersion == "v1.0" and .fromVersion == "v1.1"' \
    "$TARGET/out/ops/update/status.json" >/dev/null || fail 'status does not say it went back'
  gcount_is restore "${1:-1}"
}

updated_then_worked go-back-asks
for args in '' '--confirm yes' '--confirm go-back'; do
  # shellcheck disable=SC2086
  run_go_back success $args
  unchanged_by_go_back "without --confirm GO-BACK ($args)"
  grep -Fq 'The update to version v1.1 was made on ' "$TMP/output" || fail 'the update time was not printed'
  grep -Fq 'WORK SAVED SINCE THEN WILL BE LOST' "$TMP/output" || fail 'the warning was not printed'
  grep -Fq 'Nothing was changed. To go back, run: ' "$TMP/output" || fail 'no instruction to confirm'
done
run_go_back success --confirm GO-BACK
gone_back
grep -Fq 'WORK SAVED SINCE THEN WILL BE LOST' "$TMP/output" || fail 'the warning was not printed before going back'
run_go_back success --confirm GO-BACK
if [[ "$RESULT" != 1 ]] || ! grep -Fq 'There is no previous version to go back to' "$TMP/output"; then
  fail 'a second go-back was not refused'
fi
# The same update can be tried again later. Its success retires the copy kept after going back.
# A finished go-back's record that a power cut left half-removed is cleared, never in the way.
mkdir "$TARGET/.go-back-finished.20261214T000000Z"
echo restoring >"$TARGET/.go-back-finished.20261214T000000Z/phase"
: >"$CASE/calls"
run_update success
completed
[[ ! -e "$COPY" && -z "$(compgen -G "$TARGET/.go-back-finished.*")" ]] || fail 'the next success kept the old copy or the finished record'
echo '  ok: go-back.sh warns with the update time, changes nothing without --confirm GO-BACK, then goes back'

# A confirmed go-back that failed keeps its reason in the status when somebody only looks (no --confirm).
updated_then_worked deliberate-failed-then-inspected
run_go_back restore --confirm GO-BACK
[[ "$RESULT" == 1 ]] || fail 'a failed deliberate restore did not fail'
jq -e '.result == "failed" and (.message | test("could not be put back"))' "$TARGET/out/ops/update/status.json" >/dev/null \
  || fail 'the failed go-back did not record why'
cp "$TARGET/out/ops/update/status.json" "$CASE/failed-status.json"
run_go_back success
grep -Fq 'has started but has not finished' "$TMP/output" || fail 'looking did not report the unfinished go-back'
cmp -s "$CASE/failed-status.json" "$TARGET/out/ops/update/status.json" || fail 'looking at an unfinished go-back replaced its status'
run_go_back success --confirm GO-BACK
gone_back 2
echo '  ok: looking at an unfinished go-back without --confirm leaves its recorded reason in place'

cut_copy_parts() {
  local parts="$CASE/cut-copy"
  mkdir -p "$parts"
  echo 'dump of original' >"$parts/database.dump"
  head -c 100000 /dev/zero >"$parts/worksheet.pdf"
  tar -cf "$parts/supporting-files.tar" -C "$parts" worksheet.pdf
  truncate -s 60000 "$parts/supporting-files.tar"
  printf '%s' "$parts"
}
for refusal in no-receipt missing-image no-copy copy-not-recorded update-pending other-login restore-checked restore-undoing restore-running copy-cut; do
  updated_then_worked "go-back-refused-$refusal"
  stage=success
  case "$refusal" in
    no-receipt) rm "$TARGET/out/ops/update/previous.json"; message='There is no previous version to go back to' ;;
    missing-image) stage=missing-image; message='The program of version v1.0 is no longer on this server' ;;
    no-copy) mv "$COPY" "$COPY.moved"; message='There is no go-back copy for version v1.0' ;;
    copy-not-recorded)
      sed -i 's/"goBack":"[^"]*"/"goBack":null/' "$TARGET/out/ops/update/previous.json"
      message='There is no go-back copy for version v1.0' ;;
    # A copy that an update before v1.37 kept although its end was missing (2027-01-02).
    copy-cut)
      tar -cf "$COPY" -C "$(cut_copy_parts)" database.dump supporting-files.tar
      message='The go-back copy for version v1.0 is not complete' ;;
    update-pending) mkdir "$TARGET/.update-pending"; message='An update has not finished' ;;
    # An unfinished restore would block the restore that goes back, after the app stopped (R4).
    restore-checked|restore-undoing)
      printf '{\n  "version": "1",\n  "state": "%s",\n  "backup": "remote:daily/x.dump.age"\n}\n' \
        "$([[ "$refusal" == restore-checked ]] && echo checked || echo undo-backed-up)" >"$TARGET/out/ops/restore-journal.json"
      message='A restore of a backup has not finished' ;;
    # The lock belongs to the login that runs updates (root on a school server).
    other-login) chmod 0444 "$TARGET/.update.lock"; message='Run go-back.sh as the login that runs updates' ;;
    # ⚑ R2: a restore of a backup that is running holds its lock; going back does not start.
    restore-running)
      (exec 9>>"$TARGET/out/ops/.restore.lock" && flock 9 && exec sleep 300) &
      holder=$!
      until ! flock -n "$TARGET/out/ops/.restore.lock" true; do :; done
      message='A restore of a backup is running' ;;
  esac
  if [[ "$refusal" == other-login && "$(id -u)" == 0 ]]; then
    echo '  skip: other-login needs a non-root test user (root can open any file)'
    continue
  fi
  run_go_back "$stage" --confirm GO-BACK
  [[ "$refusal" != no-copy ]] || mv "$COPY.moved" "$COPY"
  [[ "$refusal" != other-login ]] || chmod 0644 "$TARGET/.update.lock"
  if [[ "$refusal" == restore-running ]]; then kill "$holder"; wait "$holder" 2>/dev/null || true; fi
  unchanged_by_go_back "$refusal"
  grep -Fq "$message" "$TMP/output" || fail "$refusal: missing message '$message'"
  grep -Fq 'Nothing was changed' "$TMP/output" || fail "$refusal: does not say nothing was changed"
done
echo '  ok: go-back.sh refuses plainly with no previous version, missing images, no go-back copy or the wrong login'

# ⚑ go-back.sh checks the room going back needs before it asks (review 2026-12-16), as the update did
# before its migration: the disk may have filled since, and short of room once the previous files are
# back, the restore would leave the server stopped.
for stage in room-tmp room-db room-attached room-shared; do
  updated_then_worked "go-back-sh-$stage"
  run_go_back "$stage" --confirm GO-BACK
  unchanged_by_go_back "$stage"
  grep -Fq 'to go back to the previous version' "$TMP/output" || fail "$stage: go-back.sh did not say there is no room"
  grep -Fq 'Nothing was changed' "$TMP/output" || fail "$stage: does not say nothing was changed"
  ! grep -Fq 'WORK SAVED SINCE THEN' "$TMP/output" || fail "$stage: go-back.sh asked although going back would not fit"
done
updated_then_worked go-back-sh-room-checked
run_go_back success --confirm GO-BACK
gone_back
[[ "$(sort -u "$CASE/room-calls" | paste -sd' ')" == 'df psql' ]] || fail 'go-back.sh did not check the room before going back'
echo '  ok: go-back.sh refuses before asking when going back would not fit, and checks the room every time'

for phase in going-back restoring restored went-back; do
  updated_then_worked "deliberate-killed-$phase"
  INTERRUPT="$phase" run_go_back success --confirm GO-BACK
  [[ "$RESULT" == 137 && "$(cat "$TARGET/.go-back-pending/phase")" == "$phase" ]] || fail "go-back was not interrupted after $phase"
  run_update success
  failed_with 'Going back to the previous version has not finished'
  run_go_back success
  if [[ "$RESULT" != 1 ]] || ! grep -Fq 'has started but has not finished' "$TMP/output"; then
    fail 'an unfinished go-back was not reported'
  fi
  run_go_back success --confirm GO-BACK
  gone_back
  echo "  ok: go-back.sh killed after '$phase' carries on with the same command"
done
updated_then_worked deliberate-killed-scripts-renames
INTERRUPT=scripts-set-aside run_go_back success --confirm GO-BACK
scripts_cut 'going back on purpose'
# ⚑ Nothing but the confirmed go-back, holding the lock, finishes the swap (R5): looking moves nothing,
# and neither does a confirmed run or an update while another command holds the lock.
scripts_still_cut() {
  [[ ! -e "$TARGET/scripts" && -d "$TARGET/.go-back-scripts" && -d "$TARGET/.go-back-replaced" ]] \
    || fail "$1 moved the scripts folders"
  diff -qr "$TARGET/.go-back-replaced" "$CASE/replaced-before" >/dev/null || fail "$1 changed the set-aside scripts"
}
cp -Rp "$TARGET/.go-back-replaced" "$CASE/replaced-before"
run_go_back success
grep -Fq 'has started but has not finished' "$TMP/output" || fail 'looking did not report the unfinished go-back'
scripts_still_cut 'looking at the unfinished go-back'
# One process holds it (exec), so killing that process lets it go.
(exec 9>>"$TARGET/.update.lock" && flock 9 && exec sleep 300) &
holder=$!
until ! flock -n "$TARGET/.update.lock" true; do :; done
LOCK_HELD=1 run_go_back success --confirm GO-BACK
grep -Fq 'An update or a go-back is already running' "$TMP/output" || fail 'a second go-back did not see the lock'
scripts_still_cut 'a second confirmed go-back'
LOCK_HELD=1 run_update success
failed_with 'another update or go-back is running'
scripts_still_cut 'an update'
kill "$holder"; wait "$holder" 2>/dev/null || true
run_go_back success --confirm GO-BACK
gone_back
scripts_whole
echo '  ok: go-back.sh killed between the renames of the scripts folder carries on with the same command'
# ⚑ R4 and R5 (review 2026-12-15) for going back on purpose: killed again while the retry copies the
# scripts; killed after the restore finished and before its files were given back.
updated_then_worked deliberate-killed-scripts-twice
INTERRUPT=scripts-set-aside run_go_back success --confirm GO-BACK
scripts_cut 'going back on purpose'
INTERRUPT=scripts-copied run_go_back success --confirm GO-BACK
[[ "$RESULT" == 137 && ! -e "$TARGET/scripts" && -d "$TARGET/.go-back-replaced" ]] \
  || fail 'the retry of go-back.sh removed the only loadable scripts'
run_go_back success --confirm GO-BACK
gone_back
scripts_whole
updated_then_worked deliberate-killed-before-give-back
INTERRUPT=restore-returned run_go_back success --confirm GO-BACK
[[ "$RESULT" == 137 && "$(cat "$TARGET/.go-back-pending/phase")" == restoring ]] || fail 'go-back.sh not stopped after the restore'
: >"$CASE/chown-calls"
run_go_back success --confirm GO-BACK
gone_back
if [[ "$(id -u)" != 0 ]]; then
  grep -Eq "^-hR -- $(id -u):$(id -g) .*/out/ops/restore-journal.json$" "$CASE/chown-calls" \
    || fail 'go-back.sh did not give the restore journal back after the cut'
fi
echo '  ok: go-back.sh killed twice in the scripts swap, or before giving the restore files back, still finishes'

# ─── From the updater of #847 (before go-back) ───────────────────────────────────────────────────────
# ⚑ The updater that installs a release is the INSTALLED one. #847's installs the scripts folder and a
# fixed list of files at the top, without go-back.sh. scripts/lib/fixtures/update-847.sh is that
# updater, byte for byte (git show 81b0591b:deploy/online/update.sh).
[[ "$(sha256sum <"$ROOT/scripts/lib/fixtures/update-847.sh")" == f323d61d5236b220567cea0850b5bbeb48976b7fe85c60c597a18ff5b1fa9847* ]] \
  || fail 'scripts/lib/fixtures/update-847.sh is no longer the #847 updater'
prepare from-847
for dir in "$TARGET" "$CASE/original"; do
  cp "$ROOT/scripts/lib/fixtures/update-847.sh" "$dir/update.sh"
  rm "$dir/go-back.sh" "$dir/scripts/lib/go-back-steps.sh"
done
TEST_LEGACY_UPDATER=1 run_update success
completed
[[ -f "$TARGET/scripts/lib/go-back-steps.sh" ]] || fail "#847's updater did not install the go-back steps"
installed_is_original
cp -p "$TARGET/install.sh" "$TARGET/update.sh" "$TARGET/NOTICE" "$CASE/original/"
run_update success "$NEXT"
[[ "$RESULT" == 0 && "$(cat "$TARGET/VERSION")" == v1.2 ]] || fail 'the first update after one made by the #847 updater failed'
[[ -x "$TARGET/go-back.sh" && -n "$(go_back_copies)" ]] || fail 'that update did not install go-back.sh or keep a go-back copy'
echo '  ok: a release installed by the #847 updater updates again with its own updater, and can then go back'

# Going back to that release, which has no go-back.sh, stopped (a power cut) once its files are back:
# the command that carries on going back must still be there. It goes only when the go-back closes.
back_on_v11() { # what
  [[ "$(cat "$TARGET/VERSION")" == v1.1 && "$(cat "$CASE/database")" == original && "$(cat "$CASE/app")" == running ]] \
    || fail "$1: not back on v1.1 with the data from before the update"
  [[ ! -e "$TARGET/.go-back-pending" && ! -e "$PENDING" ]] || fail "$1: the go-back was not closed"
  [[ ! -e "$TARGET/go-back.sh" ]] || fail "$1: kept the go-back.sh that v1.1 did not have"
  for file in compose.yaml install.sh update.sh NOTICE; do
    cmp -s "$TARGET/$file" "$CASE/original/$file" || fail "$1: $file was not put back"
  done
  diff -qr "$TARGET/scripts" "$CASE/original/scripts" >/dev/null || fail "$1: the scripts were not put back"
}
INTERRUPT=restoring stub_run success "$NEXT" bash "$TARGET/go-back.sh" --confirm GO-BACK
[[ "$RESULT" == 137 && "$(cat "$TARGET/.go-back-pending/phase")" == restoring && "$(cat "$TARGET/VERSION")" == v1.1 ]] \
  || fail 'going back to v1.1 was not stopped once its files were back'
[[ -x "$TARGET/go-back.sh" ]] || fail 'going back removed the command that carries it on'
stub_run success "$NEXT" bash "$TARGET/go-back.sh" --confirm GO-BACK
[[ "$RESULT" == 0 ]] || fail 'the same go-back command did not carry on'
back_on_v11 'going back on purpose'
echo '  ok: going back to a release without go-back.sh, stopped once its files are back, carries on with the same command'

# The same when the new version does not start and the update goes back by itself.
: >"$CASE/calls"
INTERRUPT=restoring run_update health "$NEXT"
[[ "$RESULT" == 137 && "$(cat "$PENDING/phase")" == restoring && -x "$TARGET/go-back.sh" ]] \
  || fail 'going back by itself was not stopped once the files of v1.1 were back, with go-back.sh still there'
run_update health "$NEXT"
[[ "$RESULT" == 3 ]] || fail "the same update command did not finish going back (exit $RESULT)"
back_on_v11 'going back by itself'
echo '  ok: the same, going back by itself after a version that does not start'

# Start check (#1166). A Compose that cannot read --no-env-resolution (Docker Compose 2.18, on Ubuntu
# 18.04) must stop each entry point with the plain message before anything changes. The updater used
# to find this out near the end, after the new version was open.
too_old_refused() { # label command…
  local label="$1"
  shift
  stub_run compose-old "$NEW" "$@"
  [[ "$RESULT" != 0 ]] || fail "$label went on with a Compose that cannot read the release"
  grep -Fq "This server's Docker Compose is too old. Content Manager needs Ubuntu 24.04 or later with Docker Compose 2.24 or newer." "$TMP/output" \
    || fail "$label did not give the plain message"
  [[ ! -s "$CASE/calls" && ! -s "$CASE/go-back-calls" && ! -s "$CASE/tar-calls" && ! -e "$PENDING" ]] \
    || fail "$label changed the installation"
  active_unchanged
  cmp -s "$TARGET/install.sh" "$CASE/original/install.sh" || fail "$label changed the installed scripts"
}
prepare too-old-bundle
too_old_refused 'update from a bundle' bash "$TARGET/update.sh" --bundle "$NEW.tar.gz" "$TARGET"
prepare too-old-offline
too_old_refused 'offline update' bash "$TARGET/update.sh" --from "$NEW.tar.gz" "$TARGET"
prepare too-old-go-back
too_old_refused 'go-back' bash "$TARGET/go-back.sh" --confirm GO-BACK
prepare too-old-install
mkdir "$CASE/fresh"
cp -R "$NEW/." "$CASE/fresh/"
too_old_refused 'install' bash "$CASE/fresh/install.sh"
[[ ! -e "$CASE/fresh/.env" ]] || fail 'install wrote .env before the Compose check'
echo '  ok: install, update from a bundle, offline update and go-back stop with the plain message before anything changes'

# No HOME (a systemd service without User=): lib.sh used to stop the updater with "HOME: unbound variable"
# before anything else ran. With no HOME, lib.sh puts /usr/bin ahead of the stub folder, so a run past it
# would call the real Docker. The first refusal after lib.sh that needs no Docker is an older updater's
# lock folder: reaching it proves the updater got past lib.sh, and nothing changes.
prepare home-unset
mkdir "$TARGET/.update-lock"
TEST_NO_HOME=1 run_update success
failed_with "an older updater's lock exists"
active_unchanged
echo '  ok: with HOME unset the updater gets past lib.sh to its next refusal, and changes nothing'

# lib.sh's PATH: the operator's ~/bin goes first only when HOME is set. An empty or missing HOME must never
# put /bin (or any other folder) in front of the usual ones.
# $1 and $PATH belong to the inner bash, not to this script, so they stay in single quotes.
# shellcheck disable=SC2016
path_after_lib() { env -i "$@" PATH=/usr/bin:/bin bash -c 'set -u; source "$1"; printf %s "$PATH"' _ "$ROOT/scripts/lib.sh"; }
[[ "$(path_after_lib HOME=/home/operator)" == /home/operator/bin:/usr/local/bin:/usr/bin:/bin:/usr/bin:/bin ]] \
  || fail 'lib.sh changed the PATH when HOME is set'
[[ "$(path_after_lib HOME=)" == /usr/local/bin:/usr/bin:/bin:/usr/bin:/bin ]] || fail 'an empty HOME changed the PATH'
[[ "$(path_after_lib)" == /usr/local/bin:/usr/bin:/bin:/usr/bin:/bin ]] || fail 'an unset HOME changed the PATH'
echo '  ok: lib.sh puts ~/bin first only when HOME is set; an empty or unset HOME leaves PATH without it'

echo 'test-online-update: PASS'
