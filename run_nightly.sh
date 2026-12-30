#!/bin/sh
# run_nightly.sh — the whole pipeline, in order, loudly: the cron version of
# nightly_flow.py (choose one; see "Scheduling the nightly" in README.md).
# Schedule: cron runs in this machine's LOCAL time. "0 2 * * *" = 2:00 AM
# local (TZ printed in the log header). A server running UTC would fire at 2:00 UTC.
# The contract gate (checks.sh) runs between optimize and refresh;
# transform.sh runs after refresh.
#
# A partial ingest (ingest.sh exit 3: some layers failed, their bronze files
# kept) does not stop the night. If everything after it succeeds, the run
# ends DEGRADED: exit status 3 and logs/LAST_RUN_DEGRADED names the layers.
# Any other failure stops the run: exit status 1 and logs/LAST_RUN_FAILED.
#
# Only one nightly run at a time: this script and nightly_flow.py lock
# logs/nightly.lock. A second run does nothing, notes it in logs/skipped.log
# and exits 0.

set -e
cd "$(dirname "$0")"
mkdir -p logs

# Take the lock by running this script again under lockf (macOS) or flock
# (Linux), which holds it until the run ends, however it ends. 75 = someone
# else has it. Both use the same kind of lock as nightly_flow.py.
if [ -z "${NIGHTLY_LOCKED:-}" ]; then
  rc=0
  if [ -x /usr/bin/lockf ]; then LOCK_CMD="/usr/bin/lockf -s -k -t 0"; else LOCK_CMD="flock -n -E 75"; fi
  NIGHTLY_LOCKED=1 $LOCK_CMD logs/nightly.lock /bin/sh "./$(basename "$0")" || rc=$?
  if [ "$rc" -eq 75 ]; then
    echo "$(date '+%Y-%m-%d %H:%M:%S')  another nightly run holds logs/nightly.lock; nothing was run." | tee -a logs/skipped.log
    exit 0
  fi
  exit "$rc"
fi

# cron starts with a bare environment. scripts/04_pipeline_orchestration.sh
# cron-install saves this machine's tool paths in .nightly_env (gitignored),
# whatever the environment is called or however the tools were installed.
# Without that file, a run by hand uses the shell it was started from.
if [ -f .nightly_env ]; then . ./.nightly_env; fi
PATH="$PATH:/usr/bin:/bin:/usr/sbin:/sbin"
PROJ_NETWORK=ON
export PATH PROJ_NETWORK

# Keep a Mac from idle-sleeping until this script exits
if command -v caffeinate > /dev/null; then caffeinate -i -w $$ & fi

LOG="logs/run_$(date +%Y%m%d_%H%M).log"

# Returns 0 (all good), 3 (partial ingest, everything else good) or 1
run_steps() {
  echo "=== nightly run started $(date) ==="
  for tool in duckdb ogr2ogr jq python3; do
    command -v "$tool" > /dev/null || {
      echo "$tool is not on PATH: activate the project environment, then run scripts/04_pipeline_orchestration.sh cron-install"
      return 1
    }
  done
  ingest=0
  ./ingest.sh || ingest=$?
  if [ "$ingest" -ne 0 ] && [ "$ingest" -ne 3 ]; then return 1; fi
  ./optimize.sh &&
  ./checks.sh &&
  ./refresh_lake.sh &&
  ./transform.sh || return 1
  return "$ingest"
}

status=0
run_steps >> "$LOG" 2>&1 || status=$?

# Exit 3 counts as partial only with the line that names the layers
failed_layers=$(sed -n 's/^INGEST PARTIAL: failed layers: *//p' "$LOG" | tail -1)

if [ "$status" -eq 0 ]; then
  echo "=== finished OK $(date) ===" >> "$LOG"
  rm -f logs/LAST_RUN_FAILED logs/LAST_RUN_DEGRADED
elif [ "$status" -eq 3 ] && [ -n "$failed_layers" ]; then
  echo "=== finished DEGRADED $(date): failed layers: ${failed_layers} ===" >> "$LOG"
  echo "$failed_layers" > logs/LAST_RUN_DEGRADED
  rm -f logs/LAST_RUN_FAILED
  exit 3
else
  echo "=== FAILED $(date) — see above ===" >> "$LOG"
  touch logs/LAST_RUN_FAILED
  rm -f logs/LAST_RUN_DEGRADED
  exit 1
fi
