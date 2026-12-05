# Elti shell integration for zsh, for this session only: nothing on this
# host is changed. It tells the terminal where the shell is (OSC 7), where
# prompts and commands begin and end (OSC 133) and the Git branch (OSC 1337
# SetUserVar).

if [[ -o interactive && -z ${ELTI_SHELL_INTEGRATION-} ]]; then
  ELTI_SHELL_INTEGRATION=1

  __elti_osc() { builtin printf '\033]%s\007' "$1"; }

  __elti_branch_sent=
  __elti_branch_last=
  __elti_branch() {
    (( $+commands[base64] )) || return 0
    local dir=$PWD head= line= name=
    while :; do
      if [[ -d $dir/.git ]]; then
        head=$dir/.git/HEAD
        break
      elif [[ -f $dir/.git ]]; then
        builtin read -r line <"$dir/.git"
        line=${line#gitdir: }
        [[ $line == /* ]] || line=$dir/$line
        head=$line/HEAD
        break
      fi
      [[ -z $dir ]] && break
      dir=${dir%/*}
    done
    if [[ -n $head && -r $head ]]; then
      builtin read -r line <"$head"
      if [[ $line == ref:* ]]; then
        name=${line#ref:}; name=${name# }; name=${name#refs/heads/}
      else
        name=${line[1,7]}
      fi
    fi
    if [[ -z $__elti_branch_sent || $name != "$__elti_branch_last" ]]; then
      __elti_branch_sent=1
      __elti_branch_last=$name
      __elti_osc "1337;SetUserVar=gitBranch=$(builtin printf %s "$name" | base64 | tr -d '\r\n')"
    fi
  }

  __elti_running=
  __elti_precmd() {
    local code=$?
    if [[ -n $__elti_running ]]; then __elti_osc "133;D;$code;elti=$__elti_mark"; fi
    __elti_running=
    __elti_osc "7;file://${HOST-}${PWD//\%/%25}"
    __elti_branch
    __elti_osc "133;A"
    return $code
  }

  __elti_preexec() {
    __elti_running=1
    local s=$1
    # Only what would end the sequence or split its fields is escaped.
    s=${s//\%/%25}; s=${s//;/%3B}
    s=${s//$'\n'/%0A}; s=${s//$'\r'/%0D}; s=${s//$'\a'/%07}; s=${s//$'\e'/%1B}
    __elti_osc "133;C;elti=$__elti_mark;cmdline_url=$s"
  }

  # First among the prompt's hooks, so that it sees how the command ended.
  typeset -ga precmd_functions preexec_functions
  precmd_functions=(__elti_precmd ${precmd_functions:#__elti_precmd})
  preexec_functions+=(__elti_preexec)
fi
