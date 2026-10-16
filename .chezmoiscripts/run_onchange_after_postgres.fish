#!/usr/bin/env fish

# action is start or restart
function brew_service --argument-names action pg_version pg_bin
    brew services $action postgresql@$pg_version

    for i in (seq 30)
        $pg_bin/pg_isready --quiet; and return
        sleep 1
    end
    echo "postgresql did not become ready" >&2
    return 1
end

function setup_db
    set --local pg_version $argv[1]
    set --local pg_bin (brew --prefix postgresql@$pg_version)/bin

    brew_service start $pg_version $pg_bin; or return 1

    # Delete the Homebrew-created database and create a new one with username postgres
    if not $pg_bin/psql --username=postgres --dbname=postgres --command "select 1" &>/dev/null
        set --local data_dir (brew --prefix)/var/postgresql@$pg_version
        trash $data_dir
        $pg_bin/initdb --locale=C --encoding=UTF-8 --username=postgres $data_dir
        brew_service restart $pg_version $pg_bin; or return 1
    end
end

setup_db 18
