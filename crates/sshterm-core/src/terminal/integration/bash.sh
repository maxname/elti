# Elti shell integration for bash, for this session only: nothing on this
# host is changed, and this file is removed as soon as bash has read it.
# It tells the terminal where the shell is (OSC 7), where prompts and
# commands begin and end (OSC 133) and the Git branch (OSC 1337 SetUserVar).

builtin command rm -rf -- "${ELTI_DIR:?}" 2>/dev/null
builtin unset ELTI_DIR
# This session's token, which the command marks carry so that Elti can tell
# them from the same sequences in a program's output. Not passed on.
__elti_mark=${ELTI_MARK-}
builtin unset ELTI_MARK

# What a login shell reads (bash --rcfile is not one).
if [ -r /etc/profile ]; then . /etc/profile; fi
if [ -r ~/.bash_profile ]; then
  . ~/.bash_profile
elif [ -r ~/.bash_login ]; then
  . ~/.bash_login
elif [ -r ~/.profile ]; then
  . ~/.profile
fi

# What a login shell does at the end, which this one is not told to be:
# ~/.bash_logout, unless the user's files set an exit trap of their own, and
# `logout`, which bash refuses outside a login shell.
__elti_logout() { if [ -r ~/.bash_logout ]; then . ~/.bash_logout; fi; }
if [[ -z $(builtin trap -p EXIT) ]]; then builtin trap __elti_logout EXIT; fi
if ! builtin declare -F logout >/dev/null && ! builtin alias logout >/dev/null 2>&1; then
  logout() { builtin exit "$@"; }
fi

if [[ $- == *i* && -z ${ELTI_SHELL_INTEGRATION-} ]]; then
  ELTI_SHELL_INTEGRATION=1

  __elti_osc() { builtin printf '\033]%s\007' "$1"; }

  # Only what would end the sequence or split its fields is escaped.
  __elti_url() {
    local s=$1
    s=${s//\%/%25}; s=${s//;/%3B}
    s=${s//$'\n'/%0A}; s=${s//$'\r'/%0D}; s=${s//$'\a'/%07}; s=${s//$'\e'/%1B}
    __elti_out=$s
  }

  __elti_branch_sent=
  __elti_branch_last=
  __elti_branch() {
    builtin command -v base64 >/dev/null 2>&1 || return 0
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
        name=${line:0:7}
      fi
    fi
    if [[ -z $__elti_branch_sent || $name != "$__elti_branch_last" ]]; then
      __elti_branch_sent=1
      __elti_branch_last=$name
      __elti_osc "1337;SetUserVar=gitBranch=$(builtin printf %s "$name" | base64 | builtin command tr -d '\r\n')"
    fi
  }

  __elti_running=
  __elti_ready=
  __elti_precmd() {
    local code=$?
    if [[ -n $__elti_running ]]; then __elti_osc "133;D;$code;elti=$__elti_mark"; fi
    __elti_running=
    __elti_osc "7;file://${HOSTNAME-}${PWD//\%/%25}"
    __elti_branch
    __elti_osc "133;A"
    return $code
  }

  __elti_preexec() {
    __elti_running=1
    __elti_url "$1"
    __elti_osc "133;C;elti=$__elti_mark;cmdline_url=$__elti_out"
  }

  if [[ -n ${bash_preexec_imported-}${__bp_imported-} ]]; then
    # bash-preexec is there: its hooks, as it asks.
    precmd_functions=(__elti_precmd "${precmd_functions[@]}")
    preexec_functions+=(__elti_preexec)
  else
    # The line about to run: the newest history entry, when history took
    # it (its number is new); else the first simple command of it, all the
    # DEBUG trap knows (a line history leaves out, history turned off).
    __elti_hist_seen=
    __elti_newest() {
      local entry
      entry=$(HISTTIMEFORMAT= builtin history 1)
      entry=${entry#"${entry%%[![:space:]]*}"}
      __elti_num=${entry%%[!0-9]*}
      # "  12  make && ./run", "  12* edited": the line after the number.
      __elti_line=${entry#*[[:digit:]][* ] }
    }
    __elti_newest
    __elti_hist_seen=$__elti_num

    # The first command after a prompt, from the DEBUG trap, unless one is
    # set already: then only the prompt is told.
    __elti_debug() {
      [[ -n $__elti_ready ]] || return 0
      __elti_ready=
      # An empty line: the prompt comes again, with nothing run.
      [[ $BASH_COMMAND == __elti_precmd* ]] && return 0
      __elti_newest
      if [[ -n $__elti_num && $__elti_num != "$__elti_hist_seen" ]]; then
        __elti_hist_seen=$__elti_num
        __elti_preexec "$__elti_line"
      else
        __elti_preexec "$BASH_COMMAND"
      fi
    }
    if [[ -z $(builtin trap -p DEBUG) ]]; then
      builtin trap '__elti_debug' DEBUG
    fi
    if [[ $(builtin declare -p PROMPT_COMMAND 2>/dev/null) == "declare -a"* ]]; then
      PROMPT_COMMAND=(__elti_precmd "${PROMPT_COMMAND[@]}" "__elti_ready=1")
    else
      PROMPT_COMMAND="__elti_precmd${PROMPT_COMMAND:+;$PROMPT_COMMAND};__elti_ready=1"
    fi
  fi
fi
