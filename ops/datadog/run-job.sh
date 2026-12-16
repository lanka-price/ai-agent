#!/usr/bin/env bash
# Wrap a scheduled job and keep its original output and exit status.
set -u

if [[ $# -lt 2 || ! "$1" =~ ^[a-z][a-z0-9_]*$ ]]; then
  echo "Usage: run-job.sh <job_name> <command> [args...]" >&2
  exit 64
fi
job=$1
shift
start_ms=$(date +%s%3N)

"$@"
result=$?
elapsed_ms=$(( $(date +%s%3N) - start_ms ))

if (( result == 0 )); then
  status=success
  check=0
else
  status=failure
  check=2
fi

tags="env:${DD_ENV:-production},service:lankaprice-jobs,job:${job}"
# Send to the VM collector only. A collector outage must not affect the job.
{
  printf '%s\n%s\n%s' \
    "lankaprice.job.runs:1|c|#${tags},status:${status}" \
    "lankaprice.job.duration_ms:${elapsed_ms}|d|#${tags},status:${status}" \
    "_sc|lankaprice.job.status|${check}|#${tags}"
} 2>/dev/null >/dev/udp/127.0.0.1/8125 || true

exit "$result"
