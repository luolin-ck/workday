#!/bin/bash
# Invoked only in the protected macos-signing job on a fresh hosted runner.
set +x
set -euo pipefail
umask 077
team="${WORKDAY_MAC_TEAM_ID:-}"
pin="${WORKDAY_MAC_SELF_SIGN_SHA256:-}"
if [[ -n "$pin" ]]; then
  [[ -z "$team" && "$pin" =~ ^[A-F0-9]{64}$ ]] || { echo "Invalid or ambiguous self-signing identity" >&2; exit 1; }
else
  [[ "$team" =~ ^[A-Z0-9]{10}$ ]] || { echo "Invalid Apple Team ID" >&2; exit 1; }
fi
: "${WORKDAY_MAC_CERTIFICATE_P12_BASE64:?Missing macOS signing certificate}"
: "${WORKDAY_MAC_CERTIFICATE_PASSWORD:?Missing certificate password}"
certificate="$WORKDAY_MAC_CERTIFICATE_P12_BASE64"
password="$WORKDAY_MAC_CERTIFICATE_PASSWORD"
unset WORKDAY_MAC_CERTIFICATE_P12_BASE64 WORKDAY_MAC_CERTIFICATE_PASSWORD

dir="$(/usr/bin/mktemp -d "$RUNNER_TEMP/workday-sign.XXXXXXXX")"
chain="$dir/sign.keychain-db"
signed=no
cleanup() {
  /usr/bin/security delete-keychain "$chain" || { /bin/rm -rf "$dir"; exit 1; }
  /bin/rm -rf "$dir"
  [[ "$signed" == yes ]] || exit 1
}
trap cleanup EXIT
pass="$(/usr/bin/openssl rand -hex 32)"
/usr/bin/security create-keychain -p "$pass" "$chain"
/usr/bin/security unlock-keychain -p "$pass" "$chain"
printf '%s' "$certificate" | /usr/bin/base64 -D > "$dir/cert.p12"
/usr/bin/security import "$dir/cert.p12" -x -T /usr/bin/codesign -t cert -f pkcs12 -P "$password" -k "$chain"
/bin/rm "$dir/cert.p12"
/usr/bin/security set-key-partition-list -S apple-tool:,apple: -s -k "$pass" "$chain" >/dev/null
unset pass password certificate
# macOS 26 codesign also looks in the search list when --keychain is explicit.
# Only the disposable hosted signing job should replace its user search list.
if [[ "${WORKDAY_SIGNING_RUNNER:-}" == github-hosted ]]; then
  /usr/bin/security list-keychains -d user -s "$chain"
fi
/usr/bin/env -i HOME="$HOME" TMPDIR="${TMPDIR:-$RUNNER_TEMP}" PATH=/usr/bin:/bin \
  WORKDAY_MAC_TEAM_ID="$team" WORKDAY_MAC_SELF_SIGN_SHA256="$pin" \
  "$(command -v node)" scripts/release/package-mac.cjs --sign-only "$chain"
signed=yes
