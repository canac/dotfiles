#!/usr/bin/env fish

# Install pg-fork
deno install --global --force \
    --allow-env \
    --allow-read \
    --allow-write \
    --allow-run=git,psql,sh,wt \
    ~/dev/scripts/pg-fork.ts

pg-fork setup
