if [[ -n ${UTARU_SESSION_ID:-} ]]; then
    autoload -Uz add-zsh-hook
    zmodload zsh/parameter
    _utaru_before_command() {
        /usr/bin/python3 /opt/utaru/scripts/session-hook.py event shell-working
    }
    _utaru_before_prompt() {
        if (( ${#jobstates} )); then
            /usr/bin/python3 /opt/utaru/scripts/session-hook.py event shell-working
        else
            /usr/bin/python3 /opt/utaru/scripts/session-hook.py event shell-idle
        fi
    }
    add-zsh-hook preexec _utaru_before_command
    add-zsh-hook precmd _utaru_before_prompt
fi
