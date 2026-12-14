#!/usr/bin/env bash
# Release one plugin: checks, then an annotated tag <plugin>/v<version> with the
# changelog section as its notes. It never pushes; it prints the commands.
#   scripts/release.sh <plugin> <version>
#   scripts/release.sh --dry-run <plugin> <version>   checks and notes, no tag
set -euo pipefail
cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"

die() { echo "release: $*" >&2; exit 1; }

dry_run=false
[[ "${1:-}" == "--dry-run" ]] && { dry_run=true; shift; }
[[ $# -eq 2 ]] || die "usage: scripts/release.sh [--dry-run] <plugin> <version>"
plugin=$1 version=${2#v}
tag="$plugin/v$version"

[[ -f "$plugin/package.json" ]] || die "no plugin directory '$plugin'"
[[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "version must be X.Y.Z, got '$version'"
[[ -z "$(git status --porcelain)" ]] || die "commit or remove local changes first"
[[ "$(git branch --show-current)" == "main" ]] || die "release from main"
git rev-parse -q --verify "refs/tags/$tag" >/dev/null && die "tag $tag exists; released tags never move"
manifest=$(node -p "require('./$plugin/package.json').version")
[[ "$manifest" == "$version" ]] || die "$plugin/package.json says $manifest, not $version"

notes=$(awk -v v="$version" '/^## /{ on = ($2 == v); next } on' "$plugin/CHANGELOG.md")
[[ -n "${notes//[[:space:]]/}" ]] || die "$plugin/CHANGELOG.md has no '## $version' section"

scripts/check.sh "$plugin"

name=$(node -p "require('./$plugin/package.json').bb.name")
printf '\n== Release notes: %s %s\n%s\n' "$name" "$version" "$notes"
$dry_run && { echo "Dry run: no tag created."; exit 0; }

printf '%s %s\n\n%s\n' "$name" "$version" "$notes" | TZ=UTC git tag -a "$tag" -F - --cleanup=verbatim
cat <<NEXT

Tag $tag created. Publishing is public and cannot be taken back:

  git push origin main
  git push origin $tag
  gh release create $tag --title "$name $version" --notes-from-tag

Then verify the listing:

  (cd $plugin && bb plugin publish --check)
NEXT
