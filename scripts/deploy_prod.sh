#!/usr/bin/env bash
# Fetches the current main branch fresh and deploys Cloud Functions +
# Firestore/Storage rules to the crypto-cirrus-ncf5x production project.
#
# Written for running from Google Cloud Shell (shell.cloud.google.com) on a
# phone, where the terminal's clipboard paste is often unreliable -- this
# lets the whole deploy happen as one short, typeable command instead of a
# multi-line script pasted in by hand:
#
#   curl -fsSL https://raw.githubusercontent.com/kkruszniewski23-cloud/ImpulsApp/main/scripts/deploy_prod.sh | bash
#
# Requires `gcloud auth application-default login` to have been run once
# already in this Cloud Shell session/account (persists across sessions).
set -euo pipefail

REPO_DIR="$HOME/ImpulsApp"
rm -rf "$REPO_DIR"
git clone --depth 1 https://github.com/kkruszniewski23-cloud/ImpulsApp.git "$REPO_DIR"

cd "$REPO_DIR/functions"
npm install

cd "$REPO_DIR"
npx firebase-tools@15.29.0 deploy \
  --only functions,firestore:rules,firestore:indexes,storage:rules \
  --project crypto-cirrus-ncf5x
