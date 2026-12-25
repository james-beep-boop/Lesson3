#!/usr/bin/env bash
# Prepare and start a new Lesson3 local-server installation from a release bundle.
set -euo pipefail

die() { echo "install: ERROR: $*" >&2; exit 1; }
need() { command -v "$1" >/dev/null 2>&1 || die "'$1' is required"; }

prepare_only=0
offline=0
check_images=0
check_signing=0
check_folder=
image_map=
while (( $# )); do
  case "$1" in
    --prepare-only) prepare_only=1 ;;
    --offline) offline=1 ;;
    --check-images) check_images=1 ;;
    --check-signing) check_signing=1 ;;
    --check-folder)
      [[ -n "${2:-}" ]] || die "name the folder to check"
      check_folder="$2"
      shift
      ;;
    --update-image-map)
      [[ -f "${2:-}" ]] || die "the update image list is missing"
      image_map="$(realpath -- "$2")"
      shift
      ;;
    -h|--help)
      echo "Usage: [LESSON3_URL=http://server:3001] ./install.sh [--offline] [--prepare-only]"
      echo "       ./install.sh --check-images"
      echo "       ./install.sh --check-signing"
      echo "       ./install.sh --check-folder FOLDER"
      exit 0
      ;;
    *) die "unknown argument '$1'" ;;
  esac
  shift
done
[[ -z "$image_map" || "$check_images" == 1 ]] || die "the update image list requires --check-images"

# Prints the real path of folder $1: every shortcut (symlink) is followed, so /mnt/sda3/var/www is
# named by where it really is. A part that does not exist yet is kept as written.
real_folder() {
  local dir="$1" rest='' real
  [[ "$dir" == /* ]] || dir="$PWD/$dir"
  while [[ "$dir" == */ && "$dir" != / ]]; do dir="${dir%/}"; done
  while [[ ! -d "$dir" ]]; do
    rest="/${dir##*/}$rest"
    dir="${dir%/*}"
    [[ -n "$dir" ]] || dir=/
  done
  # A folder that does not exist yet cannot be resolved through '..', so its name must be plain.
  [[ "$rest/" != */./* && "$rest/" != */../* && "$rest" != *//* ]] || return 1
  IFS= read -r -d '' real < <(realpath -ez -- "$dir" 2>/dev/null) || return 1
  real="${real%/}$rest"
  [[ "$real" != *[[:cntrl:]]* ]] || return 1
  printf '%s' "${real:-/}"
}

web_folder() {
  local folder="$1" lower
  case "$folder/" in
    /var/www/*|/srv/www/*|/srv/http/*|/usr/share/nginx/*|/usr/share/httpd/*) return 0 ;;
  esac
  lower="$(printf '%s' "$folder" | tr '[:upper:]' '[:lower:]')"
  [[ "$lower/" =~ /(www|htdocs|html|public_html)/ ]]
}

# ⚑ REFUSE A FOLDER A WEB SERVER COULD PUBLISH, OR ONE THE SYSTEM EMPTIES OR MANAGES (#978). The folder
# holds .env (the database password and the app's secret) and the installer files: in a web server's
# folder anyone could download them. Mark's first install sat in /mnt/sda3/var/www/lesson3-download,
# really /srv/ares/resources/var/www, so the check reads the real path. scripts/school/install-services.sh
# asks the same question through --check-folder, so this is the one place that decides it.
check_install_folder() {
  local real lexical shown place reason='' home
  local suggest='Make a new folder such as /srv/content-manager, copy the release into it, and run this again from there.'
  real="$(real_folder "$1")" || die "cannot open the folder $1. $suggest"
  shown="$1"
  [[ "$shown" == "$real" ]] || shown="$1 (really $real)"
  # A web server can also publish a shortcut whose target is outside its web folder.
  lexical="$(realpath -ms -- "$1")" || die "cannot open the folder $1. $suggest"
  if web_folder "$real" || web_folder "$lexical"; then reason=web; fi
  for place in /var/lib/docker /tmp /var/tmp /dev/shm /run /media /proc /sys /boot; do
    if [[ -z "$reason" && ( "$real" == "$place" || "$real" == "$place"/* ) ]]; then reason="$place"; fi
  done
  if [[ -z "$reason" ]]; then
    if [[ "$real" == / || "$real" == /root || "$real" == /home || "$real" =~ ^/home/[^/]+$ ]]; then reason=top; fi
    if [[ -n "${HOME:-}" && "$(real_folder "$HOME" 2>/dev/null)" == "$real" ]]; then reason=top; fi
    # Under sudo, HOME may be root's. Check homes registered outside /home as well.
    if [[ -z "$reason" ]] && command -v getent >/dev/null 2>&1; then
      while IFS=: read -r _ _ _ _ _ home _; do
        if [[ "$home" == /* && "$(real_folder "$home" 2>/dev/null)" == "$real" ]]; then
          reason=top
          break
        fi
      done < <(getent passwd)
    fi
  fi
  case "$reason" in
    '') return 0 ;;
    web) die "Content Manager cannot be installed in $shown. It is a web server's folder, so anyone could download the private settings in .env. $suggest" ;;
    top) die "Content Manager cannot be installed in $shown. It is the top of the disk or a home folder; Content Manager needs a folder of its own. $suggest" ;;
    *) die "Content Manager cannot be installed in $shown. It is inside $reason, which the system empties or manages, so the installation could be lost. $suggest" ;;
  esac
}
if [[ -n "$check_folder" ]]; then
  check_install_folder "$check_folder"
  echo "install: $check_folder can hold Content Manager"
  exit 0
fi

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

[[ -f compose.yaml && -f .env.example && -f VERSION ]] \
  || die "incomplete release bundle (compose.yaml, .env.example and VERSION are required)"
[[ -f scripts/lib/compose-check.sh ]] \
  || die "incomplete release bundle (scripts/lib/compose-check.sh is required)"
# shellcheck source=scripts/lib/compose-check.sh disable=SC1091
source scripts/lib/compose-check.sh
# Checked before anything is written. --check-signing does not run Compose; it only checks signatures.
(( check_signing )) || require_compose_no_env_resolution compose.yaml
# Checked before anything is written. --check-images and --check-signing write nothing here.
(( check_images || check_signing )) || check_install_folder "$ROOT"

# Updates are signed (#847). Prove this server's ssh-keygen can check an update signature while the
# server can still install it: a school without internet could not install it before an update.
check_update_verifier() {
  local dir ok=0
  dir="$(mktemp -d)" || die "could not make a temporary folder"
  if command -v ssh-keygen >/dev/null 2>&1 && {
    ssh-keygen -q -t ed25519 -N '' -C check -f "$dir/key" &&
      printf 'check\n' >"$dir/file" &&
      ssh-keygen -Y sign -q -f "$dir/key" -n lesson3-update "$dir/file" &&
      printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(cut -d' ' -f1,2 "$dir/key.pub")" >"$dir/signers" &&
      ssh-keygen -Y verify -f "$dir/signers" -I ares-lesson3 -n lesson3-update -s "$dir/file.sig" <"$dir/file"
  } </dev/null >/dev/null 2>&1; then
    ok=1
  fi
  rm -rf "$dir"
  (( ok )) || die "this server cannot check signed updates. Install a current OpenSSH client (ssh-keygen; on Ubuntu or Debian: sudo apt-get install openssh-client), then run this again"
}
if (( check_signing )); then
  check_update_verifier
  echo "install: this server can check signed updates"
  exit 0
fi
# A terminal install checks it. School first start (--prepare-only) and the boot check
# (--check-images) run offline, where nothing could be installed: Preparing an ARES image checks it.
(( prepare_only || check_images )) || check_update_verifier

verify_local_images() {
  local images image digests tag config_id descriptor_id actual local_ref
  images="$(docker compose -f compose.yaml config --no-env-resolution --images 2>/dev/null)" \
    || die "could not read the release images from compose.yaml"
  [[ -n "$images" ]] || die "no release images were found in compose.yaml"
  while IFS= read -r image; do
    # An offline update can install a local name encoding both verified IDs. School boot
    # checks that name again before re-creating a container.
    if [[ "$image" =~ ^localhost/lesson3-offline/([0-9a-f]{64}):([0-9a-f]{64})$ ]]; then
      descriptor_id="sha256:${BASH_REMATCH[1]}" config_id="sha256:${BASH_REMATCH[2]}"
      actual="$(docker image inspect --format '{{.Id}}' "$image" 2>/dev/null)" || actual=
      [[ "$actual" == "$config_id" || "$actual" == "$descriptor_id" ]] \
        || die "the offline image is missing or has the wrong ID: $image"
      continue
    fi
    [[ "$image" =~ ^[a-zA-Z0-9./_:-]+@sha256:[0-9a-f]{64}$ ]] \
      || die "an image in compose.yaml is missing a valid digest pin"
    if [[ -n "$image_map" ]]; then
      # Even if the registry pin is already cached, verify the image just loaded from the file.
      read -r tag config_id descriptor_id < <(awk -v pin="$image" '$1 == pin {print $2, $3, $4}' "$image_map") \
        || die "the update file is missing an image: $image"
      [[ "$tag" =~ ^localhost/lesson3-offline:v[0-9.]+-[0-9a-f]{64}$ && \
        "$config_id" =~ ^sha256:[0-9a-f]{64}$ && "$descriptor_id" =~ ^sha256:[0-9a-f]{64}$ ]] \
        || die "the update has an invalid image ID for $image"
      actual="$(docker image inspect --format '{{.Id}}' "$tag" 2>/dev/null)" || actual=
      [[ "$actual" == "$config_id" || "$actual" == "$descriptor_id" ]] \
        || die "the loaded image is missing or has the wrong ID: $image"
    fi
    if digests="$(docker image inspect --format '{{range .RepoDigests}}{{println .}}{{end}}' "$image" 2>/dev/null)" \
      && grep -q "@${image##*@}$" <<<"$digests"; then
      continue
    fi
    [[ -n "$image_map" ]] \
      || die "the pre-loaded image is missing or has the wrong digest: $image. Load the pinned image before trying again"
    local_ref="localhost/lesson3-offline/${descriptor_id#sha256:}:${config_id#sha256:}"
    # Tag the checked ID directly so the runtime name cannot resolve a different image.
    docker image tag "$actual" "$local_ref"
    printf '%s\t%s\n' "$image" "$local_ref"
  done <<<"$images"
}

if (( offline || check_images )); then
  verify_local_images
fi
if (( check_images )); then
  exit 0
fi

[[ ! -e .env && ! -L .env ]] || die ".env already exists; keep its secrets when resuming or updating"
if (( offline )); then
  project="${COMPOSE_PROJECT_NAME:-lesson3}"
  volumes="$(docker volume ls --format '{{.Name}}' 2>/dev/null)" || die "could not check for an existing database"
  if grep -Eq "^${project}_lesson3_(pgdata|artifact_cache)(_[0-9a-f]{32})?$" <<<"$volumes"; then
    die "a Lesson3 database or cache volume already exists; recover its .env before starting it"
  fi
fi
need openssl
need curl

school_volume="${LESSON3_SCHOOL_VOLUME:-}"
if [[ -n "$school_volume" ]]; then
  [[ "$prepare_only" -eq 1 && "$school_volume" =~ ^lesson3_lesson3_pgdata(_[0-9a-f]{32})?$ ]] \
    || die "invalid database volume for school first start"
fi

payload_secret="$(openssl rand -hex 32)"
postgres_password="$(openssl rand -hex 32)"
admin_url="${LESSON3_URL:-http://localhost:3001}"
health_url="http://127.0.0.1:3001/login"
[[ "$admin_url" =~ ^https?://[^[:space:]]+$ ]] \
  || die "LESSON3_URL must be an http(s) URL with no spaces"

# ADMIN_URL becomes the base for links in outbound email (password resets), and nothing later in this
# script ever visits it — the health check below deliberately probes 127.0.0.1. So a wrong host here
# installs CLEANLY and SILENTLY, and the first symptom is a teacher receiving a reset link that goes
# nowhere. `http://SERVER_LAN_IP:3001`, copied straight from the README, satisfies the syntax check
# above, which is exactly why these two extra checks exist.
rest="${admin_url#*://}"
case "$rest" in
  \[*) ;; # bracketed IPv6 literal: an address, not a name — nothing to validate
  *)
    admin_host="${rest%%[:/]*}"
    [[ -n "$admin_host" ]] || die "LESSON3_URL has no host"
    # An underscore cannot appear in a DNS hostname (RFC 1123), so this rejects the documented
    # placeholder without enumerating placeholder names, and without depending on any tooling.
    [[ "$admin_host" != *_* ]] || die \
      "LESSON3_URL host '$admin_host' is not a valid hostname. Replace SERVER_LAN_IP with this server's LAN IP, e.g. LESSON3_URL=http://192.168.1.50:3001"
    # Resolution is a WARNING, never fatal. What actually has to resolve is the name in a teacher's
    # browser, not on this server — a school may publish the name in its own DNS, or hand it out by
    # hosts file, and the server itself need not know it. Refusing to install in that case would break
    # a correct configuration to catch a typo, so this reports and continues.
    if [[ ! "$admin_host" =~ ^[0-9]+(\.[0-9]+){3}$ ]] && command -v getent >/dev/null 2>&1; then
      getent hosts "$admin_host" >/dev/null 2>&1 || echo \
        "install: WARNING: '$admin_host' does not resolve on this server — confirm it resolves for teachers' browsers" >&2
    fi
    ;;
esac

umask 077
tmp_env="$(mktemp "$ROOT/.env.XXXXXX")"
trap 'rm -f "$tmp_env"' EXIT
{
  while IFS= read -r line || [[ -n "$line" ]]; do
    case "$line" in
      PAYLOAD_SECRET=*) printf 'PAYLOAD_SECRET=%s\n' "$payload_secret" ;;
      POSTGRES_PASSWORD=*) printf 'POSTGRES_PASSWORD=%s\n' "$postgres_password" ;;
      DATABASE_URI=*)
        printf '%s\n' "${line//REPLACE_WITH_POSTGRES_PASSWORD/$postgres_password}"
        ;;
      ADMIN_URL=*) printf 'ADMIN_URL=%s\n' "$admin_url" ;;
      # Compose resolves this relative to the installation, including after a move. Leaving the
      # absolute path out of .env also keeps its spaces, hashes and dollar signs out of dotenv syntax.
      SCHOOL_INCOMING_DIR=/srv/lesson3/incoming) printf 'SCHOOL_INCOMING_DIR=./incoming\n' ;;
      *) printf '%s\n' "$line" ;;
    esac
  done <.env.example
  if [[ -n "$school_volume" ]]; then
    printf '\nLESSON3_PGDATA_VOLUME=%s\nLESSON3_ARTIFACT_VOLUME=%s\nLESSON3_APP_RESTART=on-failure\n' \
      "$school_volume" "${school_volume/lesson3_pgdata/lesson3_artifact_cache}"
  fi
} >"$tmp_env"
# Flush the complete file before publishing it. The school boot script also flushes the
# directory entry before starting any container with these credentials.
if [[ -n "$school_volume" ]]; then sync -f "$tmp_env"; fi
mv -n "$tmp_env" .env
[[ ! -e "$tmp_env" ]] || die ".env was created by another process; keep its secrets"
trap - EXIT
chmod 600 .env
mkdir -p out/ops out/resource-library

echo "install: prepared $(cat VERSION) in $ROOT"
if [[ "$prepare_only" -eq 1 ]]; then
  echo "install: prepare-only requested; containers were not downloaded or started"
  exit 0
fi

if (( !offline )); then
  echo "install: downloading container images"
  docker compose pull
fi
echo "install: starting Postgres, applying migrations, then starting the app"
if (( offline )); then
  docker compose -f compose.yaml up -d --no-build --pull never >/dev/null 2>&1 \
    || die "offline startup failed; check Docker on this server"
else
  docker compose up -d --no-build
fi

deadline=$((SECONDS + 300))
for _ in $(seq 1 60); do
  remaining=$((deadline - SECONDS))
  ((remaining > 0)) || break
  if curl -fsS --max-time "$((remaining < 5 ? remaining : 5))" "$health_url" >/dev/null 2>&1; then
    login_url="${admin_url%/}/login"
    echo
    echo "install: Content Manager is ready."
    echo "install: NEXT STEP - create the first Site Administrator at:"
    echo "install:   $login_url"
    echo "install: There is no default Content Manager username or password."
    echo "install: On that page, enter the administrator's name, an email-format sign-in name,"
    echo "install: and a new password of at least 8 characters. The address need not receive email."
    echo "install: Store those credentials securely; they are not written to .env or printed here."
    echo "install: After signing in, create and test a second Site Administrator, then configure backups."
    echo "install:"
    echo "install: *** CONFIGURE BACKUPS BEFORE REAL USE ***"
    echo "install: The database holds all lesson plans and user accounts. Without encrypted backups,"
    echo "install: a disk failure is permanent data loss."
    echo "install:"
    echo "install:   1. Get ARES's public recovery key (it starts with age1) and add it to .env:"
    echo "install:        BACKUP_AGE_RECIPIENT=age1..."
    echo "install:   2. Plug in and mount the school's USB backup drive."
    echo "install:   3. Run: scripts/setup-school-backups.sh"
    echo "install:      It sets the backup password, makes the first backup and checks it."
    echo "install:   Full steps: 'Set up backups' in DEPLOYMENT.md, in this folder."
    echo "install:"
    echo "install: Manage -> System -> Backups shows what the backup records say once backups run."
    exit 0
  fi
  remaining=$((deadline - SECONDS))
  ((remaining > 0)) || break
  sleep "$((remaining < 5 ? remaining : 5))"
done

if (( !offline )); then docker compose logs --tail 100 >&2 || true; fi
die "the app did not become ready within five minutes"
