---
name: 07-dev-sandbox
description: Test a transform against dev tables before it touches the real ones - write to a dev_ prefix, compare, promote or throw away. Use when the user says "try this safely," "dev version," "test the transform first," or is changing a transform that downstream things already read. The lightest possible dev/prod separation.
---

Source: Matt Forrest, SpatialLab pipelines roadmap (https://forrest.nyc/go/spatial-lab/).

# Dev Sandbox

Dev/prod separation without a second environment: the sandbox is a
naming convention plus discipline. A changed transform writes to
`dev_{table}` first, gets compared against the real table, and is
promoted only when the diff is understood. Nothing goes straight to
prod — even here, even solo.

## Steps

`scripts/dev_transform.sh` does the building, comparing and dropping.

1. Save the changed transform as a copy OUTSIDE `transform/`, for example
   `data/_tmp/76_outline_notes.sql`: the nightly run executes every
   `transform/NN_*.sql`. Keep its `CREATE OR REPLACE TABLE lake.<name>`
   line as it is; the script redirects it to `lake.dev_<name>`.
2. Show the command, then run it:
   ```bash
   scripts/dev_transform.sh data/_tmp/76_outline_notes.sql
   ```
   It reports row counts, columns added, removed or changed in type, rows
   found on one side only, and examples, then drops the dev table. Add
   `--keep` only if the user wants to query it. It refuses to run for a
   transform whose table does not exist yet: a new transform has nothing
   to compare with (use 07-add-a-transform).
3. Make the diff EXPLAINABLE, not just visible: say which edit causes each
   difference. For one you cannot explain, run the unedited transform
   through the script: differences there mean the inputs are newer than the
   real table, or the transform does not give the same result twice.
4. The user reads the diff and says one of two words:
   - "promote": the real transform file gets the change and `./transform.sh`
     runs once
   - "discard": the real file never changes
5. Either way, no dev table stays behind: drop a kept one with
   `DROP TABLE lake.dev_<name>;`. A dev table older than a day is litter; if
   any dev_* tables exist at the start of this skill, list them and ask
   before anything else.

## Why this counts as dev/prod

- The real guarantee was never the second server — it's that nothing
  downstream reads your experiment until a human compared it to
  reality and said promote
- At team scale this same idea gets machinery (dbt targets, SQLMesh
  virtual environments, a staging warehouse). The discipline you're
  building is the part that transfers; the machinery is a rental.

## This skill never

- Lets a transform write to a real table on its first run after a change
- Promotes without the explained diff and the explicit word
- Leaves dev_* tables behind
