#!/bin/bash
# Builds BoxTeam for macOS on this Mac, as one universal app (Apple Silicon
# and Intel), and adds it to the GitHub release of a tag, so the in-app updater also offers that version on Mac (CI only
# builds Windows and Linux).
#
#   scripts/release-mac.sh v0.21.0
#
# Run it while the Release workflow is still building (the release is a
# draft by then): the publish job then writes latest.json with macOS in it.
# After publishing it works too, but replacing latest.json on a published
# release lets GitHub's CDN serve the old copy (without macOS) for a while.
#
# Needs: the updater signing key (scripts/updater-key.sh), `gh` logged in to
# the account that owns the repo, and the checkout at that tag.
set -euo pipefail

TAG="${1:?uso: scripts/release-mac.sh vX.Y.Z}"
cd "$(dirname "$0")/.."

VERSION="$(node -p "require('./package.json').version")"
if [ "v$VERSION" != "$TAG" ]; then
  echo "package.json tiene $VERSION y el tag es $TAG: haz 'git checkout $TAG' primero" >&2
  exit 1
fi

source scripts/updater-key.sh
if [ "${#TAURI_BUILD_FLAGS[@]}" -ne 0 ]; then
  echo "Falta la clave de firma del actualizador; sin ella la app de Mac no aceptaría la actualización." >&2
  exit 1
fi

source ~/.nvm/nvm.sh
nvm use 22 --silent
npm ci
rustup target add aarch64-apple-darwin x86_64-apple-darwin
BUNDLE=src-tauri/target/universal-apple-darwin/release/bundle
# A reused checkout still has the installers of earlier versions here.
rm -rf "$BUNDLE"
npm run tauri build -- --target universal-apple-darwin --bundles app,dmg

# Without both architectures, one group of Macs would get an update that
# doesn't open.
# (One call per architecture: some versions of lipo take only one.)
for arch in arm64 x86_64; do
  lipo "$BUNDLE/macos/BoxTeam.app/Contents/MacOS/boxteam" -verify_arch "$arch"
done

OUT="$(mktemp -d)"
cp "$BUNDLE/macos/BoxTeam.app.tar.gz" "$OUT/BoxTeam_${VERSION}_universal.app.tar.gz"
cp "$BUNDLE/macos/BoxTeam.app.tar.gz.sig" "$OUT/BoxTeam_${VERSION}_universal.app.tar.gz.sig"

export GITHUB_REPOSITORY="${GITHUB_REPOSITORY:-$(gh repo view --json nameWithOwner -q .nameWithOwner)}"
export GITHUB_TOKEN="${GITHUB_TOKEN:-$(gh auth token)}"
shopt -s nullglob
node scripts/release-assets.mjs upload "$TAG" "$OUT"/* "$BUNDLE"/dmg/*.dmg
node scripts/release-assets.mjs updater-manifest "$TAG"
rm -rf "$OUT"

# The Telegram announcement waits for this installer. If the release was
# published before it arrived, nothing else will trigger it: ask for it now
# (it is never posted twice). While it is a draft, publishing it does.
if [ "$(gh release view "$TAG" --repo "$GITHUB_REPOSITORY" --json isDraft -q .isDraft)" = "false" ]; then
  gh workflow run telegram-release.yml --repo "$GITHUB_REPOSITORY" -f release_tag="$TAG" -f dry_run=false
fi
