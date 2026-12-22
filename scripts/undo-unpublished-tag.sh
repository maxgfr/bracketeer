#!/bin/bash
# Removes the tag of a release that failed before its version reached npm, and
# puts the version back, so that the next run publishes the same number.
#
# Usage: undo-unpublished-tag.sh <commit the workflow started from>
#
# It acts only on a tag this run made, and only when the registry clearly says
# that it does not have the version. An outage is no such answer.
set -euo pipefail

started_from="$1"
version="$(node -p "require('./packages/cli/package.json').version")"
tag="v$version"

if ! git rev-parse --verify --quiet "refs/tags/$tag" >/dev/null; then
  echo "No $tag was created: nothing to undo."
  exit 0
fi

if git merge-base --is-ancestor "refs/tags/$tag^{commit}" "$started_from"; then
  echo "$tag was there before this run: nothing to undo."
  exit 0
fi

# Not `npm view`: it fails in the same way for a missing version and an outage.
# A version that was just published can take a moment to show.
for attempt in 1 2 3 4 5 6; do
  status="$(curl --silent --show-error --max-time 30 --output /dev/null \
    --write-out '%{http_code}' "https://registry.npmjs.org/bracketeer-cli/$version")" ||
    status="no answer"
  if [ "$status" = 200 ]; then
    echo "$version is on npm: the tag is correct and stays."
    exit 0
  fi
  [ "$attempt" = 6 ] || sleep "${UNDO_WAIT:-20}"
done

if [ "$status" != 404 ]; then
  echo "::error::Cannot tell whether npm has $version ($status): $tag stays. If it is not there, delete the tag and run this workflow again."
  exit 1
fi

echo "$version was tagged but never published. Removing $tag."
git push --delete origin "refs/tags/$tag"
git tag -d "$tag"

if [[ "$(git log -1 --pretty=%s)" == "chore(release): $version "* ]]; then
  git -c user.name="github-actions[bot]" \
    -c user.email="41898282+github-actions[bot]@users.noreply.github.com" \
    revert --no-edit HEAD
  git push origin HEAD:main
fi
