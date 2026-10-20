function __local_env_profiles
    fnox profiles 2>/dev/null | string replace --regex --filter '^  (\S+) \((.*)\)$' '$1\t$2'
end

complete --command local-env --no-files --condition __fish_is_first_arg --arguments '(__local_env_profiles)'
complete --command local-env --condition 'not __fish_is_first_arg' --arguments '(__fish_complete_subcommand --fcs-skip=2)'
