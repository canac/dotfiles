complete --command kill-port --no-files --arguments '(lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null | string replace --regex --filter \'^(\S+)\s.*:(\d+) \(LISTEN\)$\' \'$2\t$1\' | sort -un)'
