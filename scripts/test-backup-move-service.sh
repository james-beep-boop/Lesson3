#!/usr/bin/env bash
# Moving old backups aside, under the real systemd with the settings of the shipped backup service. Running
# the script in a shell cannot show what systemd does to the folders inside a service: v1.34 passed every
# stubbed test and still could not move an update's backup (found 2027-01-02).
#
# It needs systemd and sudo, and makes only /var/lib/lesson3-move-probe* and a unit of that name in /run.
set -euo pipefail
unit="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/deploy/school/lesson3-backup-jobs@.service"
name=lesson3-move-probe
place="/var/lib/$name"
probe="/run/systemd/system/$name.service"
cleanup() { sudo rm -rf -- "$place" "$place-old" "$probe"; sudo systemctl daemon-reload; }
[[ ! -e "$place" && ! -e "$place-old" && ! -e "$probe" ]] || { echo "$name is already there" >&2; exit 1; }
trap cleanup EXIT

sudo install -d -m 0700 -o "$(id -un)" "$place" "$place/premigrate" "$place-old"
# The shipped [Service] settings, with this login, the probe's folder names and one rename as the work.
sed -e "s/lesson3-backups-old/$name-old/; s/^User=.*/User=$(id -un)/; /^Requires/d; /^After=/d; /^Standard/d" \
  -e "s|^ExecStart=.*|ExecStart=/usr/bin/perl -e 'rename(q($place/premigrate), q($place-old/premigrate)) or die qq(\$!\\\\n)'|" \
  "$unit" | sudo tee "$probe" >/dev/null
sudo systemctl daemon-reload
if ! sudo systemctl start "$name.service"; then
  sudo journalctl -u "$name.service" --no-pager -n 10 -o cat >&2 || true
  echo 'test-backup-move-service: the backup service cannot move old backups aside' >&2
  exit 1
fi
sudo test -d "$place-old/premigrate" && sudo test ! -e "$place/premigrate"
echo 'test-backup-move-service: PASS'
