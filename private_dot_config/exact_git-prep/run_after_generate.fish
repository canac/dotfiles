#!/usr/bin/env fish

for file in (fd . ~/.config/git-prep --type=executable)
    ~/dev/scripts/generate-cached.fish $file >/dev/null
end
