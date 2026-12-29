---
name: 04-schedule-with-prefect
description: Wrap the same pipeline in a Prefect flow - tasks with retries, a cron schedule, run history in a UI, and visible failures. Rung two of orchestration. Use when the user says "set up prefect," "give the pipeline retries," "I want to see my runs," or has outgrown the cron marker-file. Wraps existing commands; never rewrites them.
---

Source: Pamela Green, updated from Matt Forrest, SpatialLab pipelines roadmap skills (https://forrest.nyc/go/spatial-lab/), adapted to run for US states and county AOIs; Rhode Island is the worked example.

# Schedule with Prefect

Same three primitives as cron — scheduler, compute, state — but now
state has a face: a UI with run history, durations, and red/green
states, plus retries when a government server hiccups at 2 AM. The
flow wraps the SAME commands cron ran. If the pipeline logic changes
while adding Prefect, something went wrong.

## Steps

1. Confirm Prefect is standing: `prefect version` works and the server
   answers at http://127.0.0.1:4200. If either fails, stop and point
   the user at 04-stand-up-prefect first — setup and scheduling are
   different tasks.
2. This repo already has `nightly_flow.py`: show it and compare it with
   the template. Change it only with approval, and never drop a step,
   the lock or the DEGRADED handling. In a repo without one, show the
   flow built from the template, wait for approval, and save it.
3. Test run: `python3 nightly_flow.py --once` equivalent (call the flow
   directly). Show the run going green in the terminal output.
4. Start the two long-lived pieces (user runs these, two terminals):
   - `prefect server start` → UI at http://localhost:4200
   - `python3 nightly_flow.py` → serves the deployment on its cron schedule
5. Verify in the UI: the deployment exists, the manual run is green.
   Report and stop.

## The flow template (fixed — fill commands and schedule only)

```python
from prefect import flow, task
from prefect.schedules import Cron
from prefect.states import Completed
import fcntl, os, subprocess, sys

PARTIAL = 3                                        # ingest.sh: ran, but some layers failed
# One nightly run at a time: this flow and run_nightly.sh lock the same file
LOCK = os.path.join(os.path.dirname(os.path.abspath(__file__)), "logs", "nightly.lock")

@task(retries=2, retry_delay_seconds=120, task_run_name="{step_name}")
def run(step_name: str, cmd: str, partial_ok: bool = False):
    print(f"--- {step_name} ---")
    # Stream the script's stdout and stderr into the Prefect run log, line by line
    proc = subprocess.Popen(cmd, shell=True, stdout=subprocess.PIPE,
                            stderr=subprocess.STDOUT, text=True)
    partial = None
    for line in proc.stdout:
        print(line.rstrip("\n"))
        if line.startswith("INGEST PARTIAL:"):
            partial = line.strip()
    rc = proc.wait()
    if rc == PARTIAL and partial_ok and partial:   # the one exit that is not a crash
        return partial
    if rc != 0:                                    # loud failures
        raise subprocess.CalledProcessError(rc, cmd)

@flow(name="nightly-ri", log_prints=True)
def nightly_ri():
    os.makedirs(os.path.dirname(LOCK), exist_ok=True)
    with open(LOCK, "a") as lock:                  # held until the file closes
        try:
            fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except BlockingIOError:
            message = "another nightly run holds logs/nightly.lock; nothing was run"
            print(message)
            return Completed(name="Skipped", message=message)
        steps()

def steps():
    # ingest retries failed layers itself (25 min apart), so no task retries;
    # a partial ingest lets the rest of the night run, then flags the run
    degraded = run.with_options(retries=0)("ingest", "./ingest.sh", partial_ok=True)
    run("optimize",     "./optimize.sh")
    # a broken promise is not a network hiccup: no retries
    run.with_options(retries=0)("contract gate", "./checks.sh")
    run("refresh lake", "./refresh_lake.sh")
    run("transform",    "./transform.sh")
    if degraded:                                   # every task ran; the run is still not green
        raise RuntimeError(f"DEGRADED: {degraded}")

if __name__ == "__main__":
    if "--once" in sys.argv:
        nightly_ri()                               # manual test run
    else:
        # 2:00 AM local (America/New_York, this Mac's zone); without a
        # timezone Prefect would run it at 2:00 UTC = 10 PM EDT / 9 PM EST
        nightly_ri.serve(name="nightly-ri",
                         schedule=Cron("0 2 * * *", timezone="America/New_York"))
```

Rules for the fill-in:
- The commands are the same scripts cron ran (or the same per-config
  commands from weeks 1-3). Wrapping is the whole job.
- Step order: ingest, optimize, contract gate, refresh lake, transform.
- Retries live on tasks. Two retries, two minutes apart, is the default.
  Two tasks have none: ingest (`ingest.sh` retries failed layers itself)
  and the contract gate (a broken contract is not a network hiccup).
- The lock: the flow and `run_nightly.sh` both take `logs/nightly.lock`.
  A run that finds it held ends as Skipped and runs nothing.
- DEGRADED: `ingest.sh` exits 3 and prints `INGEST PARTIAL:` when some
  layers failed. The other steps still run, then the flow ends red.
- No try/except inside tasks. Prefect's red state IS the error handling.
  The one `try` in the flow only detects a held lock.
- The cron string: same schedule-math honesty as rung one; say what
  2 AM means on this machine, and always give the timezone (without it
  Prefect uses UTC, so "0 2" would run at 10 PM New York time).

## What Prefect adds over cron (say it in the report)

- Retries: a 504 from a government server at 2 AM no longer kills the night
- State with a face: every run, every duration, red or green, at
  localhost:4200 — instead of ls-ing a logs directory
- The trade: two processes must stay alive (server + serve). On a
  laptop that sleeps, runs don't happen — fine for learning, and the
  reason real deployments live on an always-on machine.

## Verify block

- Terminal: the --once run completed with all five tasks green
- UI: deployment "nightly-ri" listed with the cron schedule; the run
  visible in history
- The kill test: stop the serve process, note that the UI shows it —
  state outliving the process is the point

## This skill never

- Rewrites pipeline commands while wrapping them
- Adds Prefect Cloud, work pools, or Docker — serve + local server is
  rung two; the rest is a graduation for another day
- Buries a failure: a nonzero exit always ends the run red
