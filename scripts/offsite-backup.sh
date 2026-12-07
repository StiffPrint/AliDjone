#!/usr/bin/env bash
# Prepared integration; requires an administrator-provided destination and SSH key.
set -euo pipefail
: "${DATABASE_PATH:?Set DATABASE_PATH}"
: "${BACKUP_DIR:?Set BACKUP_DIR}"
: "${BACKUP_REMOTE:?Set BACKUP_REMOTE to user@host:/absolute/directory/}"
[[ "$BACKUP_REMOTE" =~ ^[a-zA-Z0-9._-]+@[a-zA-Z0-9.-]+:/[a-zA-Z0-9_./-]+/$ ]] || exit 2
node scripts/backup.mjs
# No remote deletion. Use provisioned SSH keys and pinned known_hosts.
rsync -a --chmod=F600,D700 -e 'ssh -o BatchMode=yes -o StrictHostKeyChecking=yes' \
  --include='warehouse-*.sqlite' --exclude='*' "$BACKUP_DIR/" "$BACKUP_REMOTE"
