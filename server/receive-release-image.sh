#!/usr/bin/env bash
# Run as the deployment user. The expected identity comes from the verified
# Actions run, never from the contents of a downloaded archive.
set -euo pipefail
umask 077
repo=ghcr.io/pcugame/pcu-graduationproject-v2-api-public
state="${DEPLOY_DIR:-/srv/graduationproject_v2}/cutover-state"
[[ $# == 1 && -f "$1" && ! -L "$1" ]] || { echo 'Expected the sealed api.oci.gpg file' >&2; exit 1; }
[[ "${RELEASE_SOURCE_SHA:-}" =~ ^[0-9a-f]{40}$ ]]
[[ "${FINAL_IMAGE:-}" == "$repo@"* && "${FINAL_IMAGE#*@}" =~ ^sha256:[0-9a-f]{64}$ ]]
export GNUPGHOME="$state/transfer-gnupg"
[[ -d "$GNUPGHOME" && -O "$GNUPGHOME" && ! -L "$GNUPGHOME" ]]

work="$(mktemp -d "$state/receive-XXXXXXXX")"
gpg --batch --no-options --output "$work/api.oci" --decrypt "$1"
id="$(podman pull --quiet "oci-archive:$work/api.oci")"
[[ "$id" =~ ^[0-9a-f]{64}$ ]]
[[ "$(podman image inspect "$id" --format '{{.Digest}}')" == "${FINAL_IMAGE#*@}" ]]
[[ "$(podman image inspect "$id" --format '{{index .Labels "org.opencontainers.image.revision"}}')" == "$RELEASE_SOURCE_SHA" ]]
# A unique local tag lets Podman resolve the repository@digest without moving latest.
podman tag "$id" "$repo:transfer-${FINAL_IMAGE#*@sha256:}"
[[ "$(podman image inspect "$FINAL_IMAGE" --format '{{.Id}}')" == "$id" ]]
printf 'Verified local image %s for %s\n' "$FINAL_IMAGE" "$RELEASE_SOURCE_SHA"
