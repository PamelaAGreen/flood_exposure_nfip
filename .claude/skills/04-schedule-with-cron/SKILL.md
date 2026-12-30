---
name: 04-schedule-with-cron
description: Wrap the existing pipeline commands in one run script and schedule it nightly with cron - rung one of orchestration. Use when the user says "schedule the pipeline," "set up cron," "run this nightly," or "automate the ingest the simple way." Creates run_nightly.sh, a logs/ convention, and one crontab line. Never rewrites pipeline logic.
---

Source: Pamela Green, updated from Matt Forrest, SpatialLab pipelines roadmap skills (https://forrest.nyc/go/spatial-lab/), adapted to run for US states and county AOIs; Rhode Island is the worked example.

# Schedule with Cron

Cron is a scheduler and nothing else: something fires, your script runs.
This skill wraps the commands you already have (week 1 ingest, week 2
optimize, week 3 refresh) into one script and puts one line in the
crontab. The orchestrator never becomes the work.

## Steps

1. Ask which steps belong in the nightly run (default: ingest all
   configs → optimize changed silver files → refresh the lake tables).
   The commands come from the existing skills and configs — reuse them
   verbatim, never rewrite them.
2. This repo already has `run_nightly.sh`: show it. It needs no
   editing: `cron-install` (step 4) saves the tool paths of the active
   project environment in `.nightly_env`. Write it from the
   template below only if it is missing; wait for approval, `chmod +x`.
3. Show the crontab line with the schedule math written out (cron is
   local time on your machine — say what 2 AM means here, and note
   servers usually run UTC). Wait for approval.
4. Install it with `scripts/04_pipeline_orchestration.sh cron-install`,
   which keeps existing entries and refuses while Prefect is serving
   `nightly_flow.py` for this repo (choose one scheduler).
5. Verify: run the script once by hand, show the log it produced, then
   show `crontab -l`. Report and stop.

## The run script template

The repo's `run_nightly.sh` also does three things a new one must keep:
it continues after a partial ingest (exit 3) and ends DEGRADED, it takes the
lock `logs/nightly.lock` that `nightly_flow.py` also takes (a second run
exits 0 and notes it in `logs/skipped.log`), and it sets `PATH` and the GDAL
and PROJ variables that activating the environment would set. Never replace
it with this shorter skeleton.

```bash
#!/bin/sh
# run_nightly.sh — the whole pipeline, in order, loudly.
set -e                       # first failure stops everything
cd "$(dirname "${0}")"       # braces on purpose: skill arguments replace the unbraced form when this file loads
mkdir -p logs
LOG="logs/run_$(date +%Y%m%d_%H%M).log"

{
  echo "=== nightly run started $(date) ==="

  # 1. ingest (the week 1 commands, per config, verbatim)
  ./ingest.sh

  # 2. optimize what changed (week 2 command for any rebuilt bronze)
  ./optimize.sh

  # 3. refresh lake tables from new silver (week 3 refresh commands)
  ./refresh_lake.sh

  echo "=== finished OK $(date) ==="
} >> "$LOG" 2>&1 || {
  echo "=== FAILED $(date) — see above ===" >> "$LOG"
  touch logs/LAST_RUN_FAILED
  exit 1
}
rm -f logs/LAST_RUN_FAILED
```

If ingest.sh / optimize.sh / refresh_lake.sh don't exist yet as
scripts, create them by pasting the already-approved commands from the
earlier weeks into files — pasting, not rewriting.

## The crontab line (installs without clobbering)

```bash
(crontab -l 2>/dev/null; echo "0 2 * * * /full/path/to/repo/run_nightly.sh") | crontab -
```

Always `crontab -l` first and show the user what's already there.
Never replace the whole crontab with just our line.

## The honest limitation (say it in the report)

Cron has no memory and no voice: state is a log file, and the "alert"
is the `logs/LAST_RUN_FAILED` marker — which only helps if someone
looks. Check it each morning (the 04-check-last-night skill does), or
accept the risk consciously. A pipeline that fails silently is worse
than no pipeline; this marker-file pattern is the minimum honest
version, and outgrowing it is exactly why Prefect exists (rung two).

## Verify block

```bash
./run_nightly.sh && tail -5 logs/run_*.log | tail -8
crontab -l | grep run_nightly
ls logs/
```

Report: the manual run's tail, the installed line, and whether
LAST_RUN_FAILED exists (it shouldn't after a green run).

## This skill never

- Rewrites or "improves" pipeline commands while wrapping them
- Replaces the user's existing crontab entries
- Hides failures: set -e stays, and no step gets a `|| true`
