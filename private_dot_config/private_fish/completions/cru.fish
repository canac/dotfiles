function __cru_complete
    set --local args (commandline --cut-at-cursor --tokens-expanded)[2..] (commandline --current-token)
    command cru __complete $args 2>/dev/null | string match --invert --regex '^:'
end

complete --command cru --no-files --arguments '(__cru_complete)'
