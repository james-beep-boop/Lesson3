#!/usr/bin/env bash
# The technician's USB update script, with real files and the installed backup rules. The updater
# itself is a stand-in here: its own tests cover the signature, the backup and going back.
# shellcheck disable=SC2016
set -euo pipefail
here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export TEST_ROOT="$tmp" PATH="$tmp/bin:$PATH"
export LESSON3_UPDATE_STATE_DIR="$tmp/state" LESSON3_TECH_UPDATE_LOG="$tmp/update.log"
export LESSON3_TECH_UPDATE_UNITS="$tmp/units" LESSON3_TECH_UPDATE_OLD_BACKUPS="$tmp/old-backups"
export ARES_READY_MADE_DIR="$tmp/seal" ARES_READY_MADE_STATE="$tmp/first"
install="$tmp/install"
stick="$tmp/media/ARES stick"
saved="$tmp/state/usb-script"
finish="$tmp/state/finish-update.sh"
case "$(uname -m)" in
  x86_64) arch=amd64 other=arm64 ;;
  aarch64) arch=arm64 other=amd64 ;;
  *) exit 1 ;;
esac

mkdir -p "$tmp/bin"
stub() { printf '#!/usr/bin/env bash\n%s\n' "$(cat)" >"$tmp/bin/$1" && chmod +x "$tmp/bin/$1"; }
stub id <<<'if [[ "$*" != -u ]]; then exec /usr/bin/id "$@"; elif [[ -e "$TEST_ROOT/not-root" ]]; then echo 1000; else echo 0; fi'
stub sleep <<<'exec /bin/sleep 0.05'
# The app is off while app-off exists. With a number in it, the app answers after that many tries.
stub curl <<'STUB'
off="$TEST_ROOT/app-off"
[[ -e "$off" ]] || exit 0
left="$(<"$off")"
[[ -z "$left" ]] || if ((left > 1)); then echo "$((left - 1))" >"$off"; else rm "$off"; fi
exit 1
STUB
# docker-off: with a number in it, Docker answers after that many tries; empty, never.
stub docker <<'STUB'
if [[ "$1" == info ]]; then
  off="$TEST_ROOT/docker-off"
  [[ -e "$off" ]] || exit 0
  left="$(<"$off")"
  [[ -z "$left" ]] || if ((left > 1)); then echo "$((left - 1))" >"$off"; else rm "$off"; fi
  exit 1
fi
printf 'Example \033Secondary School\n'
STUB
stub df <<<'printf "x\nx 1 1 %s000000 1%% /\n" "$(cat "$TEST_ROOT/free-gb")"'
stub nft <<<'[[ -e "$TEST_ROOT/lockdown-on" ]]'
stub ares-school-setup <<<'exit 9'

stub systemctl <<<'[[ "$*" == daemon-reload && ! -e "$TEST_ROOT/reload-broken" ]]'
# sync-broken: the command for a power cut cannot be written to the disk.
stub sync <<<'[[ ! -e "$TEST_ROOT/sync-broken" ]] || [[ "$*" != *finish-update* ]] || exit 1; exec /bin/sync "$@"'
# A new stand-in server and stick for each case.
fresh() {
  rm -rf "$install" "${tmp:?}/media" "$tmp/units" "$tmp/old-backups" "$tmp/state" "$tmp/seal" "$tmp/first" "$tmp/calls" "$tmp/app-off" "$tmp/not-root" \
    "$tmp/lockdown-on" "$tmp/hold" "$tmp/docker-off" "$tmp/update.log" "$tmp/sync-broken"
  mkdir -p "$install/scripts/lib" "$install/out/ops/update" "$stick"
  cp "$here/lib.sh" "$install/scripts/"
  cp "$here/lib/"*.sh "$install/scripts/lib/"
  cp "$here/school/tech-deploy-update.sh" "$stick/"
  printf 'v1.33\n' >"$install/VERSION"
  printf 'BACKUP_AGE_RECIPIENT=age1example\n' >"$install/.env"
  chmod 600 "$install/.env"
  printf 'x\n' >"$install/compose.yaml"
  printf 'ares-lesson3 namespaces="lesson3-update" %s\n' "$(<"$tmp/key.pub")" >"$install/update-signers"
  printf '100\n' >"$tmp/free-gb"
  printf 'good\n' >"$tmp/mode"
  printf 'echo "the installed updater ran" >&2; exit 1\n' >"$install/update.sh"
  mkdir -p "$tmp/release/lesson3-deploy"
  cat >"$tmp/release/lesson3-deploy/update.sh" <<'STUB'
#!/usr/bin/env bash
set -eu
[[ ! -e "$TEST_ROOT/docker-off" && "$1" == --from && "$HOME" == /root && -z "${ALLOW_UNSIGNED_UPDATE:-}${ALLOW_UNBACKED_UPDATE:-}" ]]
file="$2" target="$3"
printf '%s\n' "$file" >>"$TEST_ROOT/calls"
[[ "$file" =~ (v[0-9.]+)-[a-z0-9]+\.tar$ ]]
version="${BASH_REMATCH[1]}"
status() { printf '{"started":"%s","result":"%s","message":"%s"}\n' "$$" "$1" "$2" >"$target/out/ops/update/status.json"; }
status running 'Making a backup.'
/bin/sleep 0.3
while [[ -e "$TEST_ROOT/hold" ]]; do /bin/sleep 0.05; done
# As the real one installs it: a new file, with the umask it was started with.
rm "$target/compose.yaml"; printf 'x\n' >"$target/compose.yaml"
case "$(cat "$TEST_ROOT/mode")" in
  good) rm -rf "$target/.update-pending"; printf '%s\n' "$version" >"$target/VERSION"
    for phase in "$target/releases/"*/phase; do [[ ! -e "$phase" ]] || echo completed >"$phase"; done ;;
  back) echo 'update: ERROR: The new version did not start.' >&2; exit 3 ;;
  refused) echo 'update: ERROR: The signature is not from ARES.' >&2; exit 1 ;;
  cut) mkdir -p "$target/.update-pending"; printf 'file %s\n' "$(cut -d' ' -f1 "$file.sha256")" >"$target/.update-pending/update-file"
    echo 'update: ERROR: Docker stopped.' >&2; exit 1 ;;
esac
STUB
}
put() { # version, folder, processor
  local file="${2:-$stick}/lesson3-offline-update-$1-${3:-$arch}.tar"
  mkdir -p "${file%/*}"
  printf 'update %s\n' "$1" >"$tmp/release/note"
  tar -czf "$tmp/release/lesson3-online-deploy.tar.gz" -C "$tmp/release" lesson3-deploy
  tar -cf "$file" -C "$tmp/release" note lesson3-online-deploy.tar.gz
  (cd "${file%/*}" && sha256sum "${file##*/}" >"$file.sha256")
  rm -f "$file.sig"
  ssh-keygen -Y sign -q -f "${key:-$tmp/key}" -n lesson3-update "$file" </dev/null
}
case_name=''
bad() { printf 'FAIL [%s] %s\n' "$case_name" "$1" >&2; cat "$tmp/out" >&2; exit 1; }
args=()
export LESSON3_INSTALL_DIR="$install"
run() { # expected status, typed answer
  local want="$1" got=0
  printf '%s\n' "${2:-}" | bash "${script:-$stick/tech-deploy-update.sh}" "${args[@]}" >"$tmp/out" 2>&1 || got=$?
  [[ "$got" == "$want" ]] || bad "exit $got, expected $want"
}
shows() { grep -qF -- "$1" "$tmp/out" || bad "did not show: $1"; }
hides() { ! grep -qF -- "$1" "$tmp/out" || bad "showed: $1"; }
calls() { local n=0; [[ ! -e "$tmp/calls" ]] || n="$(wc -l <"$tmp/calls")"; ((n == $1)) || bad "$n updater calls, expected $1"; }
version() { [[ "$(<"$install/VERSION")" == "$1" ]] || bad "VERSION is not $1"; }
untouched() { calls 0; version v1.33; [[ ! -e "$saved" && ! -e "$finish" ]] || bad 'left a copy on the server'; }

ssh-keygen -q -t ed25519 -N '' -C test -f "$tmp/key"
ssh-keygen -q -t ed25519 -N '' -C other -f "$tmp/other-key"

case_name='normal run'
fresh; put v1.37; put v1.38 "$stick/ARES/lesson3-updates"; put v1.39 "$stick" "$other"
ALLOW_UNBACKED_UPDATE=1 run 0 yes
shows '(script of '; shows 'Example Secondary School'; shows 'Making a backup.'; shows 'DONE. Content Manager is now v1.38.'
shows "set up the school's backups"; shows 'After that, turn on Lockdown. Type  sudo ares-school-setup lockdown'
calls 1; version v1.38
grep -qx "$saved/lesson3-offline-update-v1.38-$arch.tar" "$tmp/calls" || bad 'did not run from the copy on the server'
[[ ! -e "$saved" && ! -e "$finish" ]] || bad 'left a copy on the server'
[[ "$(stat -c %a "$tmp/state") $(stat -c %a "$tmp/update.log")" == '755 600' ]] || bad 'wrong permissions'

readable() { [[ "$(stat -c %a "$install/compose.yaml") $(stat -c %a "$install/scripts/lib") $(stat -c %a "$install/.env")" == '644 755 600' ]] || bad 'wrong permissions in the installation'; }
readable; hides REPAIRED

case_name='second run'
run 0; shows 'already has v1.38'; calls 1

case_name='repair after an earlier update'
chmod 600 "$install/compose.yaml"; chmod 700 "$install/scripts/lib"
run 0; shows 'already has v1.38'; shows REPAIRED; readable; calls 1
run 0; hides REPAIRED

# The backup service as the real updater installs it, from a release with the fault or without.
backup_unit() {
  mkdir -p "$tmp/units/lesson3-backup-jobs@.service.d"
  printf '[Service]\nUser=%s\n' "$(/usr/bin/id -un)" >"$tmp/units/lesson3-backup-jobs@.service.d/backup-login.conf"
  printf '# Written by %s/scripts/school/install-services.sh. Change that, not this.\n[Service]\nPrivateTmp=yes\n%sUMask=0077\n' \
    "$install" "$1" >"$tmp/units/lesson3-backup-jobs@.service"
}
fault=$'StateDirectory=lesson3-backups-old\nStateDirectoryMode=0700\n'
unit_good() {
  [[ "$(sed 1d "$tmp/units/lesson3-backup-jobs@.service")" == $'[Service]\nPrivateTmp=yes\nUMask=0077' ]] || bad 'the backup service still has the fault'
  [[ "$(stat -c %a "$tmp/units/lesson3-backup-jobs@.service")" == 644 && "$(find "$tmp/units" -mindepth 1 -maxdepth 1 | wc -l)" == 2 ]] || bad 'the unit file is wrong'
}
case_name='backup service of v1.34, already installed'
backup_unit "$fault"; run 0; shows 'already has v1.38'; shows 'REPAIRED: a fault'; unit_good
[[ "$(stat -c '%a %U' "$tmp/old-backups")" == "700 $(/usr/bin/id -un)" ]] || bad 'no private folder for old backups'
run 0; hides REPAIRED
case_name='backup service: existing old backups stay'
touch "$tmp/old-backups/kept"; backup_unit "$fault"; run 0; unit_good; [[ -e "$tmp/old-backups/kept" ]] || bad 'lost old backups'
case_name='backup service: cannot be repaired, the rest goes on'
touch "$tmp/reload-broken"; backup_unit "$fault"; run 0; shows 'WARNING: setting up'; rm "$tmp/reload-broken"
backup_unit "$fault"; rm -r "$tmp/units/"*.d; run 0; shows 'WARNING: setting up'
case_name='backup service: brought by this update'
fresh; backup_unit "$fault"; mv "$tmp/units" "$tmp/new-units"
sed -i 's|^case "$(cat|mv "$TEST_ROOT/new-units" "$TEST_ROOT/units"\n&|' "$tmp/release/lesson3-deploy/update.sh"; put v1.37
run 0 YES; shows 'DONE.'; shows 'REPAIRED: a fault'; unit_good
case_name='backup service without the fault'
fresh; put v1.37; backup_unit ''; run 0 YES; hides REPAIRED; unit_good; [[ ! -e "$tmp/old-backups" ]] || bad 'changed something'

case_name='only Lockdown is left'
printf '{}\n' >"$install/out/ops/backup-setup.json"
run 0; shows 'NEXT: turn on Lockdown. Type  sudo ares-school-setup lockdown'

case_name='finished school'
touch "$tmp/lockdown-on"
run 0; hides NEXT

case_name='no YES'
fresh; put v1.37; run 1 no; shows 'Not started.'; untouched
case_name='no answer'
run 1 ''; untouched

case_name='without sudo'
fresh; put v1.37; touch "$tmp/not-root"; run 1 YES; shows 'sudo bash'; untouched

case_name='damaged file'
fresh; put v1.37; printf 'x' >>"$stick/lesson3-offline-update-v1.37-$arch.tar"
run 1 YES; shows 'incomplete or damaged'; untouched
case_name='missing small file'
fresh; put v1.37; rm "$stick"/*.sig; run 1 YES; shows '.tar.sig'; untouched
case_name='no file'
fresh; put v1.37 "$stick" "$other"; run 1 YES; shows 'another kind of server'; untouched
rm "$stick"/*.tar*; run 1 YES; shows 'No update was found'; untouched
case_name='newer version not complete'
fresh; put v1.37; put v1.38 "$stick/ARES/lesson3-updates"; rm "$stick/ARES/lesson3-updates"/*.sha256
run 1 YES; shows 'v1.38 on this stick is not complete'; untouched
put v1.38; run 0 YES; version v1.38

case_name='older file'
fresh; put v1.32; run 0; shows 'only v1.32, which is older'; untouched
case_name='a release whose updater can keep a cut go-back copy'
fresh; put v1.36; run 1 YES; shows 'v1.37 or newer'; untouched
printf '{}\n' >"$install/out/ops/backup-setup.json"; run 1 YES; shows 'v1.37 or newer'; untouched
case_name='not signed by ARES'
fresh; key="$tmp/other-key"; put v1.37; key=; run 1 YES; shows 'damaged or not from ARES'; shows 'still v1.33'; untouched
case_name='version order'
fresh; printf 'v1.9\n' >"$install/VERSION"; put v1.37; run 0 YES; version v1.37

case_name='no backup key'
fresh; put v1.37; : >"$install/.env"; printf '#\n' >"$install/.env"; run 1 YES; shows 'cannot make a backup yet'; untouched
case_name='no backup place'
fresh; put v1.37; printf 'BACKUP_DISK_DIR=\n' >>"$install/.env"; run 1 YES; shows 'cannot make a backup yet'; untouched
case_name='full disk'
fresh; put v1.37; printf '9\n' >"$tmp/free-gb"; run 1 YES; shows '9 GB free'; untouched
case_name='app not running'
fresh; put v1.37; touch "$tmp/app-off"; run 1 YES; shows 'not running yet'; untouched
case_name='image before its first start'
fresh; put v1.37; mkdir "$tmp/seal" "$tmp/first"; touch "$tmp/seal/master"; run 1 YES; shows 'not running yet'; untouched
touch "$tmp/first/done"; run 0 YES; version v1.37

case_name='went back'
fresh; put v1.37; printf 'back\n' >"$tmp/mode"; run 3 YES; shows 'went back to v1.33'
case_name='refused by the updater'
fresh; put v1.37; printf 'refused\n' >"$tmp/mode"; run 1 YES; shows 'The signature is not from ARES.'; shows 'still v1.33'

case_name='power cut, then the stick is gone'
fresh; put v1.37; printf 'cut\n' >"$tmp/mode"; run 1 YES; shows 'NOT FINISHED'; shows 'Docker stopped.'
shows "sudo bash $finish"
rm -r "${tmp:?}/media"; printf '3\n' | tee "$tmp/docker-off" >"$tmp/app-off"; printf 'good\n' >"$tmp/mode"
script="$finish"
run 0; shows 'carries on now'; shows 'DONE.'; version v1.37; [[ ! -e "$finish" ]] || bad 'left its copy'
script=
case_name='power cut, Docker stays off'
fresh; put v1.37; printf 'cut\n' >"$tmp/mode"; run 1 YES; touch "$tmp/docker-off"
run 1; shows 'not ready yet'; calls 1
case_name='power cut before the updater began'
fresh; mkdir -p "$saved"; put v1.37 "$saved"; cp "$stick/tech-deploy-update.sh" "$finish"; rm -r "${tmp:?}/media"
script="$finish"; run 0 YES; version v1.37; script=
case_name='power cut during an update from the page'
fresh; put v1.37 "$tmp/state/incoming/verified"; mkdir "$install/.update-pending"
printf 'file %s\n' "$(cut -d' ' -f1 "$tmp/state/incoming/verified/"*.sha256)" >"$install/.update-pending/update-file"
run 0; shows 'carries on now'; version v1.37
case_name='power cut, other files on the stick'
fresh; put v1.38; mkdir "$install/.update-pending"; printf 'file %064d\n' 1 >"$install/.update-pending/update-file"
run 1 YES; shows 'not on this stick'; untouched
case_name='power cut at the last notes'
fresh; put v1.37; printf 'v1.37\n' >"$install/VERSION"; mkdir -p "$install/releases/v1.33-to-v1.37/bundle"
printf 'activated\n' >"$install/releases/v1.33-to-v1.37/phase"
run 0; shows 'nearly finished'; calls 1; run 0; shows 'Nothing to do'; calls 1
case_name='going back not finished'
fresh; put v1.37; mkdir "$install/.go-back-pending"; run 1 YES; shows '--confirm GO-BACK'; untouched

case_name='two windows, and the first one closed'
fresh; put v1.37; touch "$tmp/hold"
printf 'YES\n' | setsid bash "$stick/tech-deploy-update.sh" >"$tmp/first-window" 2>&1 &
first=$!
for _ in {1..100}; do [[ ! -e "$tmp/calls" ]] || break; /bin/sleep 0.1; done
for link in "/proc/$first/fd/"*; do
  [[ "$(readlink "$link")" != "$stick"* ]] || { echo >"$tmp/out"; bad 'the stick is held open, so it cannot be ejected'; }
done
rm "$stick"/*.tar*
run 1 YES; shows 'already running'; calls 1
kill -HUP -- "-$first"; kill -INT -- "-$first"
/bin/sleep 0.3
rm "$tmp/hold"
wait "$first" || bad 'the closed window stopped the update'
grep -qF 'DONE.' "$tmp/first-window" || bad 'the first window did not finish'
version v1.37

case_name='two sticks'
fresh; put v1.37; args=("$tmp/media/second/tech-deploy-update.sh"); run 1 YES; shows 'take one out'; untouched; args=()
case_name='the command for a power cut cannot be kept'
fresh; put v1.37; touch "$tmp/sync-broken"; run 1 YES; hides 'You can take out the stick'; untouched
case_name='stick may leave only when the server has everything'
fresh; put v1.37; touch "$tmp/hold"
printf 'YES\n' | bash "$stick/tech-deploy-update.sh" >"$tmp/out" 2>&1 &
pid=$!
for _ in {1..200}; do ! grep -q 'You can take out' "$tmp/out" || break; /bin/sleep 0.02; done
shows 'You can take out'; cmp -s "$stick/tech-deploy-update.sh" "$finish" || bad 'the command was not on the server'
(cd "$saved" && sha256sum -c --quiet ./*.sha256) || bad 'the update was not on the server'
rm "$tmp/hold"; wait "$pid" || bad 'did not finish'
case_name='updated, but the app does not answer'
fresh; sed -i '/good)/s/good)/good) touch "$TEST_ROOT\/app-off";/' "$tmp/release/lesson3-deploy/update.sh"; put v1.37
run 1 YES; shows 'does not answer'; version v1.37; [[ -e "$saved" && -e "$finish" ]] || bad 'deleted the copies'
run 1; shows 'does not answer'; [[ -e "$saved" && -e "$finish" ]] || bad 'deleted the copies'
rm -r "${tmp:?}/media" "$tmp/app-off"; script="$finish"; run 0; shows 'already has v1.37'; script=
[[ ! -e "$saved" && ! -e "$finish" ]] || bad 'left a copy on the server'
case_name='carrying on from the stick'
fresh; put v1.37; mkdir "$install/.update-pending"
printf 'file %s\n' "$(cut -d' ' -f1 "$stick/"*.sha256)" >"$install/.update-pending/update-file"
run 0; shows 'Leave the stick in until you see DONE.'; version v1.37

echo 'test-tech-deploy-update: PASS'
