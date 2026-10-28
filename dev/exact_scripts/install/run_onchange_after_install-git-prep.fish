#!/usr/bin/env fish

# Install git-prep
deno install --global --force \
    --allow-read \
    --allow-write \
    --allow-env \
    --allow-run \
    ~/dev/scripts/git-prep.ts
