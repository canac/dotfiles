#!/usr/bin/env fish

# Install git-prep
deno install --global --force \
    --allow-read \
    --allow-write \
    --allow-env \
    --allow-run=fish,ensure-lines,git,mise \
    ~/dev/scripts/git-prep.ts
