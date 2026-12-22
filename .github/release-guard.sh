#!/usr/bin/env bash
# Stops the release workflow when the version in TAG already has a published release, a draft release or a git
# tag, so a second start cannot create a duplicate draft. Needs GH_TOKEN with contents: write, because drafts are
# not listed for a read-only token, and GITHUB_REPOSITORY.
set -euo pipefail
: "${TAG:?}" "${GITHUB_REPOSITORY:?}"
fail() { echo "::error::$1"; exit 1; }
if gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$TAG" >/dev/null 2>&1; then
  fail "Tag $TAG already exists, so this version has been published. Raise the version in package.json and add release notes for it."
fi
found=$(gh api "repos/$GITHUB_REPOSITORY/releases?per_page=100" --jq ".[] | select(.tag_name == \"$TAG\") | (if .draft then \"draft\" else \"release\" end) + \": \" + .name + \" (\" + .html_url + \")\"")
if [ -n "$found" ]; then
  fail "There is already a release or draft for $TAG: $found. Publish or delete it instead of building again."
fi
echo "No release, draft or tag for $TAG yet."
