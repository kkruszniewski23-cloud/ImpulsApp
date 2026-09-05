#!/usr/bin/env bash
# Audit J8: Android's versionCode is auto-derived from git history
# (android/app/build.gradle's getVersionCode()) so it can never be
# forgotten before a release. CURRENT_PROJECT_VERSION (the iOS build
# number, which App Store Connect also requires to strictly increase on
# every upload) had no equivalent -- it was hardcoded to 1 in
# project.pbxproj with nothing to bump it. Xcode build settings can't run
# shell commands inline, so unlike Android this can't be automatic on
# every build; run this once before each `xcodebuild archive` /
# App Store Connect upload instead. Requires VERSIONING_SYSTEM =
# apple-generic on the App target (already set in project.pbxproj) for
# agvtool to work.
set -euo pipefail
cd "$(dirname "$0")/App"
count=$(git -C ../.. rev-list --count HEAD)
agvtool new-version -all "$count"
echo "CURRENT_PROJECT_VERSION set to $count"
