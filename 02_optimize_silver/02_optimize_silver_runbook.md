# 02 — Optimize Silver: Runbook

Earlier versions of this runbook, including work on sources later removed, are in the git history.

The prompts, in order. See `README.md` in this folder for what silver
means, the decisions behind these prompts, and the results.

Rhythm: paste one prompt at a time, and don't move on until the current
one lands and its verify table checks out.

## Setup (once)

- Cards at the repo root: `cards/02-card-geoparquet.md` (plus the COG
  and Zarr cards). The skills read `cards/`, so the folder must be at the
  root.
- Skill at `.claude/skills/02-write-optimal-geoparquet/SKILL.md`.
- `configs/_aoi.yaml` has `silver_crs` and `measure_crs` at the left
  margin.
- `data/silver/` exists.

---

## Prompt 0 — Prime

```
Read cards/02-card-geoparquet.md and list the seven decisions back to me
in one line each, with the starting value for each. Then tell me which
bronze files in data/bronze/ have a geometry column. Do not run anything.
```

**Should happen:** the card echoed accurately (this catches a model that
will later invent numbers). Bronze Parquet files with geometry
(fema_nfhl, census_tracts, tiger_counties, usgs_gauge_locations,
usace_nsi_structures, usgs_wbd_huc12) and without
(usgs_gauge_series_catalog, usgs_gauge_daily).

## Prompt 2 — CRS unification (census tracts)

```
/02-write-optimal-geoparquet

Optimize bronze_census_tracts. Config says native EPSG:4269, so this one
needs the transform to 4326.

- Drop geometry_bbox (ogr2ogr's bbox, in 4269) and build a new 4326 bbox.
- For the bronze timing query, transform the envelope into 4269.
- You may overwrite the existing silver file.

Show me the final command before running. Record the drop in the config
04 notes.
```

**Should happen:** the full template with `ST_Transform` and
`always_xy := true`.

**If the geometries land near (0, 0):** axis order went wrong. Confirm
`always_xy := true` survived into the command.

**Expect:** a small file that grows slightly (+21.7%), and a window query
so fast (0.028 s → 0.003 s) that it's within noise.

## Prompt 3 — The rest of the vectors

```
Optimize the remaining vector bronze files one at a time with the
02-write-optimal-geoparquet skill, in this order:
fema_nfhl (native 4269 — transform), tiger_counties (native 4269 —
transform), usgs_gauge_locations (native 4326), usace_nsi_structures
(native 4326), usgs_wbd_huc12 (native 4326)

One per task as the skill requires. Follow the skill's bbox rule for
each file. Verify table after each, then wait for me before starting
the next file.

For this batch, you may overwrite the existing silver file for each of
the five files; still show me each command and wait for my go before
running. Record any column drops or renames in that file's config notes.
```

**Should happen:** five more silver files. FEMA's bronze has one repeated
`FLD_AR_ID`, which config 03's `silver: merge_duplicates_on` key merges;
the skill and the script both do this (8,347 rows in, 8,346 out).

- **Transform files (FEMA, counties):** ogr2ogr's
  `geometry_bbox` is dropped and a 4326 `bbox` is rebuilt.
- **No-transform files (gauges, NSI, HUC12):** the outward-rounding
  check runs first; at 0 rows outside, `geometry_bbox` is kept and
  renamed to `bbox`.
- **Small files (counties, gauges, HUC12):** expect noise. The point is
  the pattern, not the savings.

## Prompt 4 — The proof post

```
Build one summary table for all vector silver files: file, bronze size,
silver size, size change, bronze rows, silver rows, and the timed
windowed query on each pair. Bronze queries use each file's native CRS
and geometry column. DuckDB, show the commands first.
```

**Should happen:** rows identical everywhere except FEMA (one fewer after
the merge), large layers smaller and faster. Screenshot it.

**For the post:** mention that bronze runs an exact `ST_Intersects` and
silver a cheaper bbox check.

## Prompt 6 — Stretch (optional): one COG

```
Grab any GeoTIFF you have lying around, then:
/02-write-optimal-cog — I'll answer the card's questions when you ask
```

**Should happen:** the skill asks the card's decision questions before
touching anything. Answering them is the exercise.

## Prompt 7 — Commit and push

```
Commit and push the changes from this step:
- Stage only configs/, cards/, and .claude/skills/ files that changed.
  Nothing in data/.
- Commit message: "Silver layer: unified CRS, sorted GeoParquet"
- Show me git status before committing.
- Push to origin main. If the push fails, stop and show me the error;
  don't retry or force.
```

---

## Without the agent

`scripts/02_optimize_silver.sh` writes the same silver files as the skill.
Run from the repo root with the project environment active:

```bash
scripts/02_optimize_silver.sh fema_nfhl cold_test        # write to a test folder
scripts/02_optimize_silver.sh --force census_tracts      # overwrite data/silver/
scripts/02_optimize_silver.sh --force --if-changed census_tracts   # skip if bronze unchanged
scripts/02_optimize_silver.sh --force fema_nfhl          # also merges same-ID rows (config 03)
scripts/02_optimize_silver.sh --force usgs_gauge_daily   # a table: casts and sort from config 11
```

It reads the AOI and `silver_crs` from `configs/_aoi.yaml`, applies the
bbox rule, writes safely (the old file stays until the new one checks
out), and prints row counts, sizes and a timed windowed query.

For a table (no geometry), it casts and sorts by the `silver:` keys in
the layer's config instead, with no Hilbert sort, bbox or timed query.
