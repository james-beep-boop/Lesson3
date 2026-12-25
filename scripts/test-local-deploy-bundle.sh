#!/usr/bin/env bash
# Pure packaging checks for the GitHub Release deployment bundle. No images are pulled or started.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# In the checkout, not in /tmp: install.sh refuses to install in /tmp (#978).
TMP="$(mktemp -d "$ROOT/.test-local-deploy-bundle.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT

fail() { echo "test-local-deploy-bundle: FAIL: $*" >&2; exit 1; }

# The app Docker build context is `app/`, so its copy of the app's root grant must remain byte-exact.
# The minimal runner also needs both notices copied explicitly; Next's standalone trace omits them.
cmp "$ROOT/LICENSE" "$ROOT/app/LICENSE" \
  || fail "app/LICENSE differs from the repository's authoritative LICENSE"
grep -Fq '/app/LICENSE ./LICENSE' "$ROOT/app/Dockerfile" \
  || fail "production image omits the Content Manager license"
grep -Fq '/app/src/generator/vendor/LICENSE ./THIRD_PARTY_LICENSES/cbe-generation-system-MIT.txt' \
  "$ROOT/app/Dockerfile" || fail "production image omits the vendored generator license"

app_digest="sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"
migrate_digest="sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
"$ROOT/scripts/build-local-deploy-bundle.sh" \
  v0.0.0 "$TMP/assets" "$app_digest" "$migrate_digest" >/dev/null
(
  cd "$TMP/assets"
  if command -v sha256sum >/dev/null 2>&1; then
    sha256sum -c lesson3-online-deploy.tar.gz.sha256
  else
    expected="$(awk '{print $1}' lesson3-online-deploy.tar.gz.sha256)"
    actual="$(shasum -a 256 lesson3-online-deploy.tar.gz | awk '{print $1}')"
    [[ "$actual" == "$expected" ]] || fail "archive checksum mismatch"
  fi
  tar -xzf lesson3-online-deploy.tar.gz
)

BUNDLE="$TMP/assets/lesson3-deploy"
[[ "$(cat "$BUNDLE/VERSION")" == "v0.0.0" ]] || fail "VERSION was not packaged"
! grep -Eq '__LESSON3_(IMAGE_TAG|APP_DIGEST|MIGRATE_DIGEST)__|:latest' "$BUNDLE/compose.yaml" \
  || fail "release compose contains a mutable or unresolved image tag"
grep -Eq "lesson3-app:v0\\.0\\.0@$app_digest" "$BUNDLE/compose.yaml" \
  || fail "app tag or digest missing"
grep -Eq "lesson3-migrate:v0\\.0\\.0@$migrate_digest" "$BUNDLE/compose.yaml" \
  || fail "migrate tag or digest missing"
! grep -Eq '^[[:space:]]+build:' "$BUNDLE/compose.yaml" \
  || fail "release compose builds on the server"
grep -Fq 'gotenberg/gotenberg:9.13.0-libreoffice@sha256:a38a3414a8b22b78eb8f912a6160907907a6c9fd66db0bd2c0295089b469d33a' \
  "$BUNDLE/compose.yaml" || fail "release bundle does not pin the reviewed LibreOffice-only image"
for flag in \
  '--api-disable-download-from=true' \
  '--webhook-disable=true' \
  '--pdf-disable-routes=true' \
  '--pdf-disable-stages=true'; do
  grep -Fq -- "$flag" "$BUNDLE/compose.yaml" \
    || fail "release bundle omits Gotenberg hardening flag $flag"
done
! grep -Fq -- '--chromium-' "$BUNDLE/compose.yaml" \
  || fail "release bundle configures Chromium in a LibreOffice-only image"

for helper in "$ROOT/scripts/lib/"backup-*.sh; do
  cmp "$helper" "$BUNDLE/scripts/lib/${helper##*/}" || fail "backup helper $helper was not packaged"
done
cmp "$ROOT/deploy/online/offline-update.sh" "$BUNDLE/scripts/lib/offline-update.sh" || fail "offline update helper was not packaged"
cmp "$ROOT/scripts/setup-school-backups.sh" "$BUNDLE/scripts/setup-school-backups.sh" || fail "school setup was not packaged"
cmp "$ROOT/scripts/vendor/eff_large_wordlist.txt" "$BUNDLE/scripts/vendor/eff_large_wordlist.txt" || fail "EFF word list was not packaged"
cmp "$ROOT/NOTICE" "$BUNDLE/NOTICE" || fail "word-list attribution was not packaged"
cmp "$ROOT/deploy/online/update-signers" "$BUNDLE/update-signers" || fail "trusted update key was not packaged"

bash -n "$BUNDLE/install.sh" "$BUNDLE/update.sh" "$BUNDLE/scripts/"*.sh
grep -Fq 'There is no default Content Manager username or password.' "$BUNDLE/install.sh" \
  || fail "installer omits the no-default-credentials instruction"
grep -Fq 'a new password of at least 8 characters' "$BUNDLE/install.sh" \
  || fail "installer omits the first-administrator password instruction"
grep -Fq 'create and test a second Site Administrator' "$BUNDLE/install.sh" \
  || fail "installer omits the second-administrator commissioning instruction"
(
  cd "$BUNDLE"
  test_admin_url='http://lesson3-box:3001/base?first=one&second=two'
  LESSON3_URL="$test_admin_url" ./install.sh --prepare-only
  [[ "$(stat -c '%a' .env 2>/dev/null || stat -f '%Lp' .env)" == "600" ]] \
    || fail ".env permissions are not 600"
  secret="$(grep '^PAYLOAD_SECRET=' .env | cut -d= -f2-)"
  password="$(grep '^POSTGRES_PASSWORD=' .env | cut -d= -f2-)"
  [[ "$secret" =~ ^[0-9a-f]{64}$ ]] || fail "PAYLOAD_SECRET was not generated"
  [[ "$password" =~ ^[0-9a-f]{64}$ ]] || fail "POSTGRES_PASSWORD was not generated"
  grep -Eq "^DATABASE_URI=postgres://lesson3:${password}@postgres:5432/lesson3$" .env \
    || fail "DATABASE_URI password does not match POSTGRES_PASSWORD"
  grep -Fq "ADMIN_URL=$test_admin_url" .env \
    || fail "ADMIN_URL metacharacters were not preserved literally"
  docker compose config --quiet
  images="$(docker compose config --images)"
  [[ "$(printf '%s\n' "$images" | wc -l | tr -d '[:space:]')" == "4" ]] \
    || fail "release compose does not resolve exactly four images"
  while IFS= read -r image; do
    [[ "$image" =~ @sha256:[0-9a-f]{64}$ ]] \
      || fail "release image is not digest-pinned: $image"
  done <<<"$images"
  if ./install.sh --prepare-only >/dev/null 2>&1; then
    fail "installer overwrote an existing .env"
  fi
)

# The Compose project path may contain characters that would change an unquoted .env value.
(
  special="$TMP/content-manager # school"
  mkdir -p "$special"
  tar -C "$special" --strip-components=1 -xzf "$TMP/assets/lesson3-online-deploy.tar.gz"
  cd "$special"
  ./install.sh --prepare-only >/dev/null
  config="$(docker compose config --format json)"
  grep -Fq "\"source\": \"$special/incoming\"" <<<"$config" \
    || fail "Compose did not mount incoming files from the real installation folder: $(grep '"source":' <<<"$config")"
)

# LESSON3_URL becomes ADMIN_URL, the base for password-reset links, and nothing at install time
# visits it — so a wrong value installs cleanly and only surfaces later as a dead link in a teacher's
# inbox. `http://SERVER_LAN_IP:3001` copied from the README satisfies the installer's URL syntax check,
# so the placeholder is rejected explicitly. An underscore cannot appear in a DNS hostname, which is
# what makes this a rule rather than a list of placeholder names.
(
  cd "$TMP"
  rm -rf guard && cp -r "$BUNDLE" guard && cd guard && rm -f .env
  if LESSON3_URL=http://SERVER_LAN_IP:3001 ./install.sh --prepare-only >/dev/null 2>&1; then
    fail "installer accepted the unsubstituted SERVER_LAN_IP placeholder"
  fi
  [[ ! -e .env ]] || fail "installer wrote .env despite rejecting the URL"

  # ...and a real address still installs. An IP literal skips the resolution hint entirely.
  LESSON3_URL=http://192.168.1.50:3001 ./install.sh --prepare-only >/dev/null \
    || fail "installer rejected a valid LAN IP"
  grep -Fq 'ADMIN_URL=http://192.168.1.50:3001' .env \
    || fail "ADMIN_URL was not written from a valid LESSON3_URL"
)

# Updates are signed (#847). A terminal install, and the check in "Preparing an ARES image", prove
# ssh-keygen can verify a signature while the server can still install it.
(
  cd "$TMP"
  rm -rf signing && cp -r "$BUNDLE" signing && cd signing && rm -f .env
  ./install.sh --check-signing >/dev/null || fail "installer could not check signatures with a working ssh-keygen"
  mkdir "$TMP/old-ssh"
  # shellcheck disable=SC2016 # $1 belongs to the stub
  printf '#!/bin/sh\n[ "$1" != -Y ] || { echo "illegal option -- Y" >&2; exit 1; }\nexec %s "$@"\n' \
    "$(command -v ssh-keygen)" >"$TMP/old-ssh/ssh-keygen"
  chmod +x "$TMP/old-ssh/ssh-keygen"
  for args in --check-signing --offline ''; do
    # shellcheck disable=SC2086 # '' runs the plain terminal install
    if output="$(PATH="$TMP/old-ssh:$PATH" LESSON3_URL=http://192.168.1.50:3001 ./install.sh $args 2>&1)"; then
      fail "installer ($args) accepted an ssh-keygen that cannot check signatures"
    fi
    grep -Fq 'this server cannot check signed updates. Install a current OpenSSH client' <<<"$output" \
      || fail "installer ($args) did not explain the missing signature check: $output"
  done
  [[ ! -e .env ]] || fail "installer wrote .env without a working signature check"
  # School first start runs offline from a prepared image, which was checked when it was prepared.
  PATH="$TMP/old-ssh:$PATH" LESSON3_URL=http://192.168.1.50:3001 ./install.sh --prepare-only >/dev/null \
    || fail "school first start must not need ssh-keygen"
)

"$ROOT/scripts/build-local-deploy-bundle.sh" \
  v0.1 "$TMP/new-assets" "$app_digest" "$migrate_digest" >/dev/null
tar -C "$TMP/new-assets" -xzf "$TMP/new-assets/lesson3-online-deploy.tar.gz"
NEW_BUNDLE="$TMP/new-assets/lesson3-deploy"

# This is local Compose parsing only. A staged manifest has no .env beside it: the explicit project
# directory must resolve env_file and relative bind mounts against the existing installation.
staged_config="$(docker compose --project-directory "$BUNDLE" --env-file "$BUNDLE/.env" \
  -f "$NEW_BUNDLE/compose.yaml" config)"
grep -Fq "$BUNDLE/out/ops" <<<"$staged_config" \
  || fail "staged Compose resolved mounts outside the installation"

# The checks below run a new bundle's updater from its unpacked folder. Only an installation from
# before signed updates may do that (test-online-update.sh covers signed updates), so each target
# models one.
old_installation() {
  cp -R "$BUNDLE" "$1"
  rm "$1/update-signers"
}

# An incomplete helper directory must be refused before touching the installation.
missing_bundle="$TMP/missing-helper-bundle"
cp -R "$NEW_BUNDLE" "$missing_bundle"
helper="$(find "$missing_bundle/scripts/lib" -name 'backup-*.sh' -type f | head -n1)"
rm "$helper"
helper_target="$TMP/missing-helper-target"
old_installation "$helper_target"
if "$missing_bundle/update.sh" "$helper_target" >"$TMP/missing-helper.out" 2>&1; then
  fail "updater accepted a bundle missing a sourced backup helper"
fi
grep -Fq 'new release bundle is incomplete: missing scripts/lib/' "$TMP/missing-helper.out" \
  || fail "updater did not identify the missing backup helper"
[[ ! -e "$helper_target/.update-pending" ]] || fail "incomplete bundle changed the installation"

missing_target="$TMP/missing-key-target"
old_installation "$missing_target"
sed -i.bak '/^ADMIN_URL=/d' "$missing_target/.env"
rm "$missing_target/.env.bak"
if "$NEW_BUNDLE/update.sh" "$missing_target" >"$TMP/missing.out" 2>&1; then
  fail "updater accepted an environment missing a new-template key"
fi
grep -Eq 'existing \.env is missing keys' "$TMP/missing.out" \
  || fail "updater did not explain the missing environment key"

downgrade_target="$TMP/downgrade-target"
old_installation "$downgrade_target"
printf '%s\n' v0.0.1 >"$downgrade_target/VERSION"
if "$BUNDLE/update.sh" "$downgrade_target" >"$TMP/downgrade.out" 2>&1; then
  fail "updater accepted a version downgrade"
fi
grep -Eq 'refusing downgrade' "$TMP/downgrade.out" \
  || fail "updater did not explain the refused downgrade"

bash "$ROOT/scripts/test-online-update.sh"
bash "$ROOT/scripts/test-publish-release-bundle.sh"

echo "test-local-deploy-bundle: PASS"
