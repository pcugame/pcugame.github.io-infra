#!/usr/bin/env bash
# Run once from a reviewed checkout as the existing rootless deployment user.
# Never replace host credentials, runtime files, active containers or DB data.
set -euo pipefail
umask 077
[[ "$EUID" != 0 && $# == 1 && "$1" =~ ^[0-9a-f]{40}$ ]] || {
  echo 'Expected: bash server/pull/install.sh <reviewed-commit> as the deployment user' >&2; exit 1;
}
cd "$(dirname "${BASH_SOURCE[0]}")/../.."
[[ "$(git rev-parse HEAD)" == "$1" ]]
base="$HOME/.local/share/pcu-release"
units="$HOME/.config/systemd/user"
deploy=/srv/graduationproject_v2
[[ -d "$deploy/cutover-state" && -w "$deploy" && -f "$deploy/.env" ]]
exec 9>"$deploy/cutover-state/operator-release.lock"
flock -n 9
[[ ! -e "$deploy/pull-state/active" && ! -L "$deploy/pull-state/active" && ! -e "$deploy/cutover-state/mutation-drained" ]]
mkdir -p "$base" "$units"
candidate="$(mktemp -d "$base/$1.XXXXXXXX")"
git archive "$1" server/pull server/verify-github-release-boundaries.mjs server/resolve-release-image.mjs |
  tar -xf - -C "$candidate"
cd "$candidate/server/pull"
# Check the same symlinked entry point as systemd before replacing anything.
# A successful exit without a lookup is not a readiness signal.
next="$base/.next-$$"
ln -s "$candidate" "$next"
trap 'rm -f -- "$next"' EXIT
report="$(/usr/bin/node "$next/server/pull/host.mjs" check)"
[[ "$report" == 'Host key and workflow lookup verified.'* ]] || {
  echo 'Missing pull listener readiness confirmation' >&2; exit 1;
}
printf '%s\n' "$report"
systemd-analyze --user verify "$PWD/pcu-release.service" "$PWD/pcu-release.timer"
for unit in pcu-release.service pcu-release.timer; do
  install -m 600 "$unit" "$units/.$unit.next"
  mv -T "$units/.$unit.next" "$units/$unit"
done
mv -T "$next" "$base/current"
trap - EXIT
systemctl --user daemon-reload
systemctl --user enable --now pcu-release.timer
systemctl --user is-active pcu-release.timer
printf 'Installed PCU pull listener from %s\n' "$1"
