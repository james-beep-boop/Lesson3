#!/usr/bin/env bash
#
# Checks the lock in scripts/lib/dev-env.sh without a Docker daemon. It runs the real scripts/in-deps.sh
# with a stub `docker` first on PATH. The stub records each image build and each node_modules volume
# fill, and it fails a fill that overlaps another fill, which is the race the lock exists to prevent.
#
# Run from anywhere: sh scripts/test-dev-deps-lock.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
root="$(cd "$here/.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf -- "$tmp"' EXIT
mkdir -p "$tmp/bin" "$tmp/tmpdir"
export TMPDIR="$tmp/tmpdir"
export PATH="$tmp/bin:$PATH"
lock="$TMPDIR/lesson3-deps.lock"
fail=0

cat >"$tmp/bin/docker" <<'STUB'
#!/usr/bin/env bash
# Stub docker. Its state lives in $STUB_STATE: image (the hash label), volumes, builds, fills, collisions.
s="$STUB_STATE"
case "$1" in
  image)
    [ -f "$s/image" ] || exit 1
    cat "$s/image"
    ;;
  build)
    want=""
    for a in "$@"; do
      case "$a" in lesson3.deps.hash=*) want="${a#lesson3.deps.hash=}" ;; esac
    done
    echo build >>"$s/builds"
    sleep 1
    printf '%s' "$want" >"$s/image"
    ;;
  volume)
    case "$2" in
      ls) cat "$s/volumes" 2>/dev/null || true ;;
      inspect) grep -qx "$3" "$s/volumes" 2>/dev/null ;;
    esac
    ;;
  run)
    vol=""
    for a in "$@"; do
      case "$a" in lesson3_node_modules_*:*) vol="${a%%:*}" ;; esac
    done
    if [ -n "$vol" ] && ! grep -qx "$vol" "$s/volumes" 2>/dev/null; then
      if [ -e "$s/filling" ]; then
        echo "$vol" >>"$s/collisions"
        echo "docker: $vol is already being filled" >&2
        exit 1
      fi
      : >"$s/filling"
      sleep 1
      echo "$vol" >>"$s/volumes"
      echo "$vol" >>"$s/fills"
      rm -f "$s/filling"
    fi
    ;;
esac
STUB
chmod +x "$tmp/bin/docker"

new_state() { # new_state <name>: a fresh, empty stub state and no lock, for the next scenario
  export STUB_STATE="$tmp/state-$1"
  rm -rf -- "$STUB_STATE" "$lock"
  mkdir -p "$STUB_STATE"
}
count() { # count <file>: lines in a stub record, 0 when absent
  if [ -f "$STUB_STATE/$1" ]; then wc -l <"$STUB_STATE/$1" | tr -d ' '; else echo 0; fi
}
lock_state() { if [ -d "$lock" ]; then echo held; else echo free; fi; }
expect() { # expect <description> <expected> <actual>
  if [ "$2" = "$3" ]; then
    echo "ok   - $1"
  else
    echo "FAIL - $1 (expected: $2; got: $3)"
    fail=1
  fi
}
in_deps() { "$root/scripts/in-deps.sh" --network none -- true; }

# 1. Two runs at once after a hash change: one build, one fill, both succeed.
new_state concurrent
in_deps >"$tmp/a.log" 2>&1 & pa=$!
in_deps >"$tmp/b.log" 2>&1 & pb=$!
ra=0; wait "$pa" || ra=$?
rb=0; wait "$pb" || rb=$?
expect "two runs started together both succeed" "0 0" "$ra $rb"
expect "the image is built once" 1 "$(count builds)"
expect "the shared volume is filled once" 1 "$(count fills)"
expect "no run found a fill already in progress" 0 "$(count collisions)"
expect "the lock is released afterwards" free "$(lock_state)"

# 2. A single run on a current image and volume does no build and no fill.
rc=0; in_deps >/dev/null 2>&1 || rc=$?
expect "a later single run builds and fills nothing" "0 1 1" "$rc $(count builds) $(count fills)"

# 3. A lock left by a run that died is taken over after the stale timeout.
new_state stale
mkdir "$lock"
touch -t "$(date -v-1H +%Y%m%d%H%M 2>/dev/null || date -d '1 hour ago' +%Y%m%d%H%M)" "$lock"
rc=0; in_deps >/dev/null 2>&1 || rc=$?
expect "a stale lock is taken over, then released" "0 1 1 free" "$rc $(count builds) $(count fills) $(lock_state)"

# 4. A lock held by a live run is waited for: nothing is built while it is held.
new_state held
mkdir "$lock"
( sleep 3
  if [ -e "$STUB_STATE/builds" ]; then : >"$tmp/built-while-held"; fi
  rmdir "$lock"
) &
rc=0; in_deps >"$tmp/held.log" 2>&1 || rc=$?
wait
expect "a run waits for a live lock, then succeeds" "0 1 1" "$rc $(count builds) $(count fills)"
expect "nothing is built while another run holds the lock" no "$([ -e "$tmp/built-while-held" ] && echo yes || echo no)"
expect "the waiting run says it is waiting" yes "$(grep -q 'waiting' "$tmp/held.log" && echo yes || echo no)"

if [ "$fail" -ne 0 ]; then
  echo "dev-deps lock: FAILED" >&2
  exit 1
fi
echo "dev-deps lock: all checks passed"
