# One non-interactive exec channel, no agent or software installed on the host.
export LC_ALL=C
case $(uname -s) in
  Linux)
    echo Linux
    cat /proc/loadavg /proc/uptime
    grep -E '^(MemTotal|MemAvailable|MemFree|Buffers|Cached):' /proc/meminfo
    ;;
  Darwin)
    echo Darwin
    sysctl -n vm.loadavg hw.memsize kern.boottime
    date +%s
    vm_stat
    ;;
  *) exit 1 ;;
esac
echo ELTI_DISKS
df -Plk
