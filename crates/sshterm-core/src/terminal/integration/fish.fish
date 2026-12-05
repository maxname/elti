# Elti shell integration for fish, for this session only: nothing on this
# host is changed. It tells the terminal where the shell is (OSC 7), where
# prompts and commands begin and end (OSC 133) and the Git branch (OSC 1337
# SetUserVar).

# This session's token, which the command marks carry so that Elti can tell
# them from the same sequences in a program's output. Written into this text
# by Elti, never in the environment: fish runs these hooks after config.fish,
# and what that starts would have inherited it.
set -g __elti_mark ELTI_MARK_TOKEN

if status is-interactive; and not set -q ELTI_SHELL_INTEGRATION
    set -g ELTI_SHELL_INTEGRATION 1

    function __elti_osc
        printf '\e]%s\a' $argv[1]
    end

    set -g __elti_branch_sent
    set -g __elti_branch_last
    function __elti_branch
        command -sq base64; or return 0
        set -l dir $PWD
        set -l head
        while true
            if test -d $dir/.git
                set head $dir/.git/HEAD
                break
            else if test -f $dir/.git
                read -l line <$dir/.git
                set line (string replace -r '^gitdir: ' '' -- $line)
                string match -q '/*' -- $line; or set line $dir/$line
                set head $line/HEAD
                break
            end
            test -z "$dir"; and break
            set dir (string replace -r '/[^/]*$' '' -- $dir)
        end
        set -l name
        if test -n "$head"; and test -r $head
            read -l line <$head
            if string match -q 'ref:*' -- $line
                set name (string replace -r '^ref: *(refs/heads/)?' '' -- $line)
            else
                set name (string sub -l 7 -- $line)
            end
        end
        if test -z "$__elti_branch_sent"; or test "$name" != "$__elti_branch_last"
            set -g __elti_branch_sent 1
            set -g __elti_branch_last $name
            # A substitution that gives nothing would take the whole word with it.
            set -l encoded (printf %s "$name" | base64 | string join '')
            __elti_osc "1337;SetUserVar=gitBranch=$encoded"
        end
    end

    function __elti_postexec --on-event fish_postexec
        __elti_osc "133;D;$status;elti=$__elti_mark"
    end

    function __elti_prompt --on-event fish_prompt
        set -l folder (string replace -a % %25 -- $PWD)
        __elti_osc "7;file://$hostname$folder"
        __elti_branch
        __elti_osc "133;A"
    end

    function __elti_preexec --on-event fish_preexec
        set -l line (string escape --style=url -- $argv[1])
        __elti_osc "133;C;elti=$__elti_mark;cmdline_url=$line"
    end
end
