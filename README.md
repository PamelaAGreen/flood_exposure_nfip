# flood_exposure_nfip

A spatial data pipeline for flood exposure and NFIP flood insurance analysis in
a user-defined area of interest: one state or a list of counties within one
state, set in `configs/_aoi.yaml`.
The first area is Rhode Island. It downloads public data every night, turns
it into analysis-ready GeoParquet, catalogs it in a versioned data lake, and
refuses to update the lake when the data breaks its promises.

The pipeline runs from plain shell scripts. The rules, skills and prompts
to build and run it with an AI agent are in the repo too, and are
optional. Both read the same configs and write the same files.

**The live map:** <https://pamelaagreen.github.io/flood_exposure_nfip/>
(a static web map of Rhode Island flood exposure and flood insurance by town, built in step 10).

The flood exposure and NFIP insurance analysis, its methods and the web map
are my own work. I learned to build the ETL pipeline and its agentic workflow
(prompts, skills and the step-by-step organization) by working through the
exercises in [Matt Forrest's SpatialLab (Modern GIS)](https://forrest.nyc/go/spatial-lab/),
then extended them for this analysis.

## Status

**Foundations: complete.** The data is landed, stored, named, scheduled
and trusted (steps 01 to 05 below). Steps 06 to 08 add the architecture,
the transforms and the spatial joins. Step 10 adds the web map.

**The gold tables:** `structures_master`, `huc12_summary` and
`huc12_occupancy` (steps 07 and 08), then `buildings` and `aoi_outline`
(step 10), and the town tables `unit_flood_exposure`, `unit_nfip_claims`,
`unit_nfip_policies` and `unit_flood_summary` (transforms 59 to 64),
`unit_timeline` (65), and the flood episode tables `storm_flood_events`,
`storm_event_units`, `unit_episodes`, `storm_name_check` and `storm_summary` (66 to 70), and the
river and tide gauge tables `flood_gauges`, `gauge_episode_levels`,
`episode_gauge_summary` and `gauge_notes` (71 to 74), and `nfip_notes` (75),
all built by the nightly transforms. The map reads `unit_flood_summary`, `unit_timeline`,
`unit_episodes` and the four gauge tables.

The results are screening-level estimates from public data, not a risk
assessment; see "Limits of the data" in
[`08_spatial_joins/README.md`](08_spatial_joins/README.md#limits-of-the-data).

**Next:** more gold layers built on this foundation: analysis and
classification.

## How the data flows

```mermaid
%%{init: {"theme": "base", "layout": "dagre", "look": "classic", "flowchart": {"curve": "basis", "wrappingWidth": 340}, "themeVariables": {"fontSize": "14px", "primaryColor": "#ffffff", "primaryBorderColor": "#1f2937", "primaryTextColor": "#111827", "lineColor": "#374151", "titleColor": "#111827", "edgeLabelBackground": "#e5e7eb"}}}%%
flowchart LR
  subgraph SCHEDULE["Nightly, 2 AM (one run at a time)"]
    PREFECT["Prefect: nightly_flow.py, flow nightly-ri<br/>(used here)"]
    CRON["cron: run_nightly.sh<br/>(alternative)"]
  end

  subgraph SOURCES["Sources (external, public)"]
    direction TB
    SN["Fetched nightly<br/>FEMA flood zones (03)<br/>Census tracts and counties (04, 06)<br/>USGS gauges and daily values (09-11)<br/>FEMA NFIP claims and policies (19, 20)<br/>NOAA Storm Events (21, 22)<br/>NWS flood stages and crests (25)<br/>USGS and NOAA water levels (27, 29)"]
    SH["Fetched on new release<br/>USACE National Structure Inventory (12)<br/>USGS watersheds (13)<br/>MRLC land cover (14) (optional, not yet used)<br/>USA Structures buildings (16)<br/>Census counties and county subdivisions (17, 18)<br/>NWS forecast zones (23), GNIS places (24)<br/>USGS peaks (26), NOAA tide stations (28)"]
  end

  subgraph INGEST["Ingest (downloads only)"]
    I1["ingest.sh and scripts/01_ingest_bronze.sh<br/>GDAL, curl, DuckDB, Python"]
  end

  subgraph LAKE["Lake"]
    BRONZE["Bronze: data/bronze/<br/>raw, native CRS<br/>(land cover raster and gauge series catalog stop here)"]
    SILVER["Silver: data/silver/, 21 files<br/>EPSG:4326, repaired, sorted"]
    GATE{"Contract gate: checks.sh<br/>21 contracts"}
    CATALOG["DuckLake: data/catalog/ and data/lake/<br/>21 lake.silver_* tables"]
    subgraph GOLD["Gold: 25 tables, transform/10-76"]
      direction TB
      G1["Structures and buildings (10-50, 76)<br/>structures_master, buildings, structure_points,<br/>building_points, huc12_summary, huc12_occupancy,<br/>aoi_outline, outline_notes"]
      G2["Towns and NFIP (59-65, 75)<br/>reporting_units, tract_unit_weights,<br/>unit_flood_exposure, unit_nfip_claims,<br/>unit_nfip_policies, unit_flood_summary,<br/>unit_timeline, nfip_notes"]
      G3["Flood episodes (66-70)<br/>storm_flood_events, storm_event_units,<br/>unit_episodes, storm_name_check, storm_summary"]
      G4["River and tide gauges (71-74)<br/>flood_gauges, gauge_episode_levels,<br/>episode_gauge_summary, gauge_notes"]
    end
    BRONZE -->|"optimize.sh"| SILVER
    SILVER --> GATE
    GATE -->|"refresh_lake.sh"| CATALOG
    CATALOG -->|"transform.sh"| GOLD
  end

  NEXT["Flood episode dates from the<br/>gold tables, for the next night"]

  subgraph SERVING["Serving"]
    EXPORT["Web export (run after checks pass)<br/>scripts/10_export_web.sh: PMTiles and JSON in web/data/"]
    PAGES["GitHub Pages: static map, MapLibre<br/>published by GitHub Actions"]
    EXPORT -->|"commit and push"| PAGES
  end

  subgraph DELIVERY["Delivery"]
    ME["Me: DuckDB CLI and UI"]
    ANYONE["Anyone: the public map in a browser"]
  end

  BASEMAPS["Basemaps: OpenFreeMap, USGS imagery"]

  subgraph CHECKS["Check scripts (run on demand)"]
    direction TB
    C1["check_lake.sh<br/>is the lake consistent with itself?"]
    C2["check_sources.py<br/>does it agree with outside figures?"]
    C3["check_map.py<br/>does the map load and work?"]
    C4["verify_rebuild.sh<br/>does a rebuild from bronze match?"]
    C5["07_double_run.sh<br/>does a second run change nothing?"]
  end

  SN --> I1
  SH --> I1
  I1 --> BRONZE
  NEXT -.-> I1
  GOLD -->|"gold tables"| EXPORT
  CATALOG -->|"silver flood zones"| EXPORT
  CATALOG --> ME
  PAGES --> ANYONE
  BASEMAPS --> ANYONE

  SCHEDULE -.->|"ingest, optimize, gate, refresh, transform"| I1

  C1 -.-> CATALOG
  C2 -.-> GOLD
  C3 -.->|"local copy of the map"| PAGES
  C4 -.-> LAKE
  C5 -.-> SCHEDULE

  style SOURCES fill:#fdf2f8,stroke:#e879c6
  style INGEST fill:#f0fdf9,stroke:#5eead4
  style LAKE fill:#fff7ed,stroke:#fdba74
  style GOLD fill:#ffedd5,stroke:#fdba74
  style SERVING fill:#eff8ff,stroke:#7dd3fc
  style DELIVERY fill:#f0fdf4,stroke:#86efac
  style SCHEDULE fill:#f3f4f6,stroke:#9ca3af
  style CHECKS fill:#f3f4f6,stroke:#9ca3af
```

[Open the full-size diagram](https://raw.githubusercontent.com/PamelaAGreen/flood_exposure_nfip/main/docs/architecture.png)

| Layer | Where | What it is |
|---|---|---|
| **Bronze** | `data/bronze/` | the source data as landed, raw: native CRS, fields as delivered, saved as (Geo)Parquet (rasters as GeoTIFF) |
| **Silver** | `data/silver/` | one Parquet file per layer: GeoParquet in EPSG:4326 with a `bbox` column, Hilbert-sorted over the area of interest, ZSTD (valid MULTIPOLYGONs, or POINTs for gauges and structures); the daily gauge values are a plain table |
| **Lake** | `data/catalog/` and `data/lake/` | a DuckLake catalog over the silver tables, with every change kept as a snapshot, plus the 25 gold tables built by `transform/` |

`data/` is not in git; the pipeline rebuilds it.

## The steps

Each step has its own folder with a `README.md` (what it does, the
decisions behind it, results and lessons) and a runbook (the agent
prompts, in order). Start there for the details.

| Step | What it does | Folder and script (in scripts/ unless ./) | Agent skills |
|---|---|---|---|
| **01 Ingest bronze** | Downloads every source into bronze, safely: an unchanged file is kept, a failed download never replaces a good file | [`01_ingest_bronze/`](01_ingest_bronze/)<br>`01_ingest_bronze.sh` | `.claude/skills/01-*` |
| **02 Optimize silver** | Reprojects, repairs geometry and writes optimized GeoParquet | [`02_optimize_silver/`](02_optimize_silver/)<br>`02_optimize_silver.sh` | `02-write-optimal-geoparquet` |
| **03 Build the data lake** | Registers silver in DuckLake: table names, snapshots, rollback | [`03_build_datalake/`](03_build_datalake/)<br>`03_build_datalake.sh` | `03-set-up-ducklake`, `03-refresh-a-table`, `03-time-travel` |
| **04 Orchestration** | Runs the whole pipeline every night at 2 AM and makes failures visible | [`04_pipeline_orchestration/`](04_pipeline_orchestration/)<br>`04_pipeline_orchestration.sh` | `04-schedule-with-cron`, `04-stand-up-prefect`, `04-schedule-with-prefect`, `04-check-last-night` |
| **05 Contracts and the gate** | Tests each silver table against its contract before the lake is refreshed | [`05_data_contracts_gates/`](05_data_contracts_gates/)<br>`./checks.sh` | `05-write-a-contract`, `05-run-the-gate` |
| **06 Architecture** | Draws the system as it runs today and defends every box: a diagram, a decision log and named risks. No code | [`06_architecture/`](06_architecture/)<br>no script | `06-draw-the-architecture` |
| **07 Idempotency and transforms** | Proves the nightly run is safe to rerun, then builds derived lake tables from numbered SQL files, each with a grain check | [`07_idempotency_determinism/`](07_idempotency_determinism/)<br>`./transform.sh` | `07-make-it-idempotent`, `07-add-a-transform`, `07-dev-sandbox` |
| **08 Spatial joins** | Joins the structures to HUC12 watersheds and FEMA flood bands (SFHA, 0.2%, outside), summarizes each watershed with its gauges, and benchmarks the join in DuckDB and SedonaDB | [`08_spatial_joins/`](08_spatial_joins/)<br>`./transform.sh` | `07-add-a-transform`, `07-dev-sandbox` |
| **10 Web map** | Exports the gold tables as PMTiles and JSON and publishes a static MapLibre map with GitHub Pages: towns colored by flood exposure, flood insurance policies and claims, a timeline with NOAA flood episodes and river and tide gauge flood categories, flood zones, one polygon per building, an outline of the area, and four basemaps | [`10_web_map/`](10_web_map/)<br>`10_export_web.sh` | `10-export-web-layers`, `07-add-a-transform`, `07-dev-sandbox` |

**Architecture:** how the pieces fit together is in [`docs/architecture.mmd`](docs/architecture.mmd) (Mermaid diagram), with the reasons and named risks in [`docs/architecture-decisions.md`](docs/architecture-decisions.md).

## Repo layout

```
flood_exposure_nfip/
├── README.md                  ← this file
├── CLAUDE.md                  ← rules Claude Code loads in every session
├── rules/                     ← the rules CLAUDE.md imports
├── .claude/skills/            ← agent skills, one folder per skill (optional)
├── cards/                     ← reference cards (for example, GeoParquet settings)
├── configs/                   ← one YAML per data source, plus _aoi.yaml and _lake.yaml
├── contracts/                 ← one YAML contract per silver table
├── transform/                 ← numbered SQL files that build derived lake tables
├── scripts/                   ← the numbered step scripts and lake helpers
├── 01_ingest_bronze/          ← step docs: README and runbook
├── 02_optimize_silver/
├── 03_build_datalake/
├── 04_pipeline_orchestration/
├── 05_data_contracts_gates/
├── 06_architecture/
├── 07_idempotency_determinism/
├── 08_spatial_joins/
├── 10_web_map/                ← step docs: README and runbook
├── web/                       ← the static map: index.html, css/, js/, and data/ (PMTiles and JSON)
├── docs/                      ← the architecture diagram and the decision log
├── .github/workflows/         ← pages.yml, publishes web/ with GitHub Pages
├── ingest.sh                  ← nightly step: download
├── optimize.sh                ← nightly step: build silver
├── checks.sh                  ← nightly step: the contract gate
├── refresh_lake.sh            ← nightly step: refresh the lake, expire old snapshots
├── transform.sh               ← nightly step: run the transforms, skipping any whose inputs are unchanged
├── nightly_flow.py            ← the Prefect flow that runs the five steps (live scheduler)
├── run_nightly.sh             ← the cron version of the same run (fallback)
├── environment.yml            ← the project environment (conda/mamba)
└── .env.example               ← the API keys the pipeline needs, without values
```

Not in git: `data/`, `logs/`, `cold_test/`, `.env`, `.nightly_env`,
`CLAUDE.local.md`.

## Setup (once)

### Requirements

The "Tested with" column lists the versions the pipeline is tested with;
other versions may work but have not been tried. It is tested on macOS. The
scripts, the cron option included, are written to work on Linux too, but
have not been run there.

| Requirement | Tested with | Used for |
|---|---|---|
| Python | 3.14 | the Python scripts and the Prefect flow |
| Python packages in [`environment.yml`](environment.yml) | as pinned there; Prefect 3.9 | the scripts import `duckdb` 1.5.3, `pyarrow`, `pyyaml`, `websockets` and `prefect` |
| DuckDB command line (`duckdb`) | 1.5.6 | the lake, the transforms and the checks |
| GDAL (`ogr2ogr`, `gdalinfo`, `gdal_translate`), with the Parquet driver | 3.12 | downloads and silver files |
| tippecanoe (with `tippecanoe-decode` and `tile-join`) | 2.79 | the map tiles |
| jq | 1.7 | reading API responses |
| curl, unzip, shasum | any recent | downloads and file checks |
| Google Chrome (optional) | any recent | `scripts/check_map.py` |
| mermaid-cli (optional) | 12.2 | `scripts/export_diagram.sh` |

### One way to set it up: conda/mamba

From the repo root:

```bash
mamba env create -f environment.yml
mamba activate flood-nfip
```

This creates the project environment (named in `environment.yml`) with
Python, DuckDB, GDAL, tippecanoe, jq and the Python packages from
conda-forge, plus Prefect from pip. `conda` takes the same commands.

The same requirements can be installed other ways, for example Homebrew or
apt for the command-line tools and pip for the Python packages. Those routes
have not been tested here; check that GDAL has the Parquet driver, which
some builds leave out (`ogrinfo --formats | grep -i parquet`).

### Keys and the first build

**1. The API key.** Copy `.env.example` to `.env` and fill in
`USGS_API_KEY` (a free key from api.waterdata.usgs.gov). `.env` stays
out of git.

Optional: `CENSUS_API_KEY` (a free key from
api.census.gov/data/key_signup.html), used only by
`scripts/check_sources.py`.

**2. The DuckDB UI** (optional, for browsing the lake):

```bash
duckdb -c "INSTALL ui;"
```

**3. The first build,** from the repo root:

```bash
scripts/build_all.sh
```

It downloads every layer, including the ones the nightly run leaves out
(NSI structures, building outlines, watersheds and the other rarely
changing sources), then builds silver and the lake, checks the
contracts, runs the transforms and exports the web files. It works in two
passes, because three gauge layers read the lake while they download.
Expect large downloads. If a source fails, run
`scripts/build_all.sh --resume`: layers already landed are not downloaded
again. The land cover raster (config 14) is skipped, because nothing in
the pipeline reads it; add `--with-land-cover` to download it too (its ZIP
is about 1.5 GB).

**For another area of interest,** change these before building:

- `configs/_aoi.yaml`: the area.
- `configs/_place_names.csv`: a per-area file. It maps place names in NOAA
  flood reports to towns by hand, and its rows are Rhode Island's. Keep the
  header lines, delete the rows, and add your own as needed; the build
  stops if a row names a town that isn't in your area.
- `contracts/`: the row floors (`min_rows`) were set from Rhode Island's
  counts, so the contract gate may fail on a smaller area.
- `web/js/config.js`: the subtitle and other text that names Rhode Island,
  and `localImagery` under `basemaps`. That optional entry adds the area's own
  imagery at close zooms (service address, label, dates, attribution, minimum
  and maximum zoom); Rhode Island's is RIGIS 2020, photographed April 29 to
  May 2, 2020. Point it at your area's service, or delete it to use the USGS
  imagery only.

## Running the steps

Run from the repo root, with the project environment (named in
`environment.yml`) active or the requirements otherwise on your `PATH`:

```bash
scripts/01_ingest_bronze.sh list                       # the layers it knows
scripts/01_ingest_bronze.sh <layer>                    # download one layer
scripts/02_optimize_silver.sh --force <layer>          # rebuild one silver layer
scripts/03_build_datalake.sh refresh <table>           # refresh one lake table
scripts/03_build_datalake.sh history                   # the snapshot history
scripts/03_build_datalake.sh rollback <table> <snapshot>
scripts/lake.sh                                        # a DuckDB session with the lake attached
scripts/lake_ui.sh                                     # the same, in the DuckDB UI
./checks.sh                                            # run the contract gate
scripts/export_diagram.sh                              # redraw the architecture diagram: SVG, PDF, PNG and the copy above
scripts/check_lake.sh                                  # grain checks and totals that must agree, read-only
python3 scripts/check_sources.py                       # compare with Census, NOAA and gauge figures, read-only
python3 scripts/check_map.py                           # open the map in headless Chrome at four sizes and check it
scripts/verify_rebuild.sh                              # rebuild from bronze in a scratch copy and compare with this one
scripts/04_pipeline_orchestration.sh check             # the morning check
scripts/07_double_run.sh                               # prove a rerun changes nothing: runs the real nightly twice
```

The numbered step scripts 01 to 04 print their usage when run with no arguments.

## The nightly run

The pipeline runs at 2 AM:

```
ingest ──▶ optimize ──▶ contract gate ──▶ refresh lake ──▶ transform
```

Each step skips work when nothing has changed, so a quiet night takes a
few minutes and adds no snapshots. If the gate finds a broken promise,
the run stops before the lake is touched, and the lake keeps the last
good data.

## Scheduling the nightly

Choose **one**: Prefect or cron. Both lock `logs/nightly.lock`, so two runs
never overlap, but with both on, the pipeline runs twice a night.

### Prefect (what this repo uses)

Run history, retries and a web interface. Two terminals stay open, each with
the project environment active:

```bash
# Terminal 1: the Prefect server (dashboard at http://localhost:4200)
prefect server start

# Terminal 2: the flow, waiting for 2 AM (from the repo root)
python3 nightly_flow.py
```

The schedule is 2 AM New York time, set in `nightly_flow.py`. After editing
that file, restart terminal 2. Changes to the step scripts, configs or
contracts take effect on the next run.

### Cron

Nothing stays open; logs go to `logs/`. It runs at 2 AM on the machine's clock.

1. Stop the Prefect flow if it is running.
2. With the project environment active:

```bash
scripts/04_pipeline_orchestration.sh cron-install   # add the line
scripts/04_pipeline_orchestration.sh cron-status    # show the crontab
scripts/04_pipeline_orchestration.sh cron-remove    # take it out
```

`cron-install` saves that shell's tool paths in `.nightly_env`, which
`run_nightly.sh` reads, so nothing needs editing. Run it again if the tools
move.

On Linux, `run_nightly.sh` locks with `flock` instead of `lockf` and does
not use `caffeinate`; that path has not been run on Linux.

### Each morning

`scripts/04_pipeline_orchestration.sh check`, or `/04-check-last-night` with
an agent. **DEGRADED** means some downloads failed and their last good files
were kept; **SKIPPED** means the run did nothing because another one held the
lock.

### On macOS

- Neither option wakes a sleeping Mac: keep it plugged in and awake. Cron
  skips a run it sleeps through.
- For a repo under Desktop or Documents, cron needs Full Disk Access: System
  Settings → Privacy & Security → Full Disk Access → **+** → ⌘⇧G →
  `/usr/sbin/cron`.

## Working with an AI agent (optional)

The pipeline runs without an agent. The skills in `.claude/skills` are
written for Claude Code (in a terminal or in an editor such as VS Code), but
they are Markdown that any agent can read. The project rules are in
`CLAUDE.md` and `rules/`: run commands in the project environment, take the
bounding box from `configs/_aoi.yaml`, measure areas and distances in
`measure_crs`, land data raw, and show a plan before acting and every
command before running it. If your environment has another name, say so in
`CLAUDE.local.md`.

In Claude Code, skills are called by name, for example:

```
/05-run-the-gate
```

Each step's runbook lists the prompts in order, with what should happen
after each one. Paste one at a time, and don't move on until the current
one lands.

### Which skills to run

**Once, to set up:**

- `04-stand-up-prefect`: install and start the Prefect server.
- `03-set-up-ducklake`: create the lake catalog, after silver is built.
- `04-schedule-with-prefect` or `04-schedule-with-cron`: the nightly run.
  Choose one. Both `nightly_flow.py` and `run_nightly.sh` are already in
  the repo.

**Everyday workflow:**

| Task | Skills |
|---|---|
| Add a source | `01-add-a-pipeline`, `01-run-a-pipeline`, `02-write-optimal-geoparquet` |
| Contracts | `05-write-a-contract`, `05-run-the-gate` |
| Lake tables | `03-refresh-a-table` |
| Transforms | `07-dev-sandbox`, `07-add-a-transform` |
| Nightly check | `04-check-last-night` |
| Web map | `10-export-web-layers` |

`07-dev-sandbox` runs `scripts/dev_transform.sh <transform.sql> [--keep]`,
which also works by hand: it compares a changed transform with the live
table without touching it.

**Occasionally:** `03-time-travel` (snapshots and rollback),
`06-draw-the-architecture`, `07-make-it-idempotent`, and for rasters
`02-write-optimal-cog`, `02-write-optimal-zarr` and
`09-write-a-raster-script`.

## The data

The area of interest is a box computed from the TIGER boundaries of the
counties listed in `configs/_aoi.yaml` (currently Rhode Island, state 44),
set there with the CRS settings (`silver_crs: EPSG:4326` for storage,
`measure_crs: EPSG:5070` for areas and distances).

| Config | Source | In the lake |
|---|---|---|
| `03` | FEMA flood hazard zones (NFHL) | `silver_fema_nfhl` |
| `04` | Census tracts, 2020 | `silver_census_tracts` |
| `06` | TIGER counties (the AOI counties) | `silver_tiger_counties` |
| `09` | USGS stream gauge locations | `silver_usgs_gauge_locations` |
| `10` | USGS gauge series catalog | no, a lookup for config 11 |
| `11` | USGS daily gauge values, 2015 to now | `silver_usgs_gauge_daily` |
| `12` | USACE National Structure Inventory | `silver_usace_nsi_structures` |
| `13` | USGS watersheds (WBD HUC12) | `silver_usgs_wbd_huc12` |
| `14` | MRLC land cover (raster) | not run |
| `16` | USA Structures building outlines (FEMA and Oak Ridge National Laboratory), by hand | `silver_usa_structures` |
| `17` | Census cartographic boundary counties (clipped to the shoreline), by hand | `silver_census_cb_counties` |
| `19` | FEMA OpenFEMA NFIP redacted flood insurance claims, the AOI's state | `silver_nfip_claims` |
| `20` | FEMA OpenFEMA NFIP redacted flood insurance policies, the AOI's state | `silver_nfip_policies` |
| `21` | NOAA NCEI Storm Events, event records from 1996 | `silver_storm_events_details` |
| `22` | NOAA NCEI Storm Events, location points | `silver_storm_events_locations` |
| `23` | National Weather Service public forecast zones, by hand | `silver_nws_forecast_zones` |
| `24` | USGS GNIS populated places (place-name mapping only), by hand | `silver_gnis_places` |
| `25` | National Weather Service river and tide gauges, with flood stages and historic crests | `silver_nws_gauges` |
| `26` | USGS annual peaks at those gauges' sites, by hand | `silver_usgs_peaks` |
| `27` | USGS 15-minute gage height around each flood episode | `silver_usgs_episode_levels` |
| `28` | NOAA CO-OPS tide stations, with flood thresholds and datums, by hand | `silver_noaa_tide_stations` |
| `29` | NOAA CO-OPS water levels around each flood episode | `silver_noaa_episode_levels` |

Building outlines come from USA Structures, chosen over Overture, which left
2.4% of NSI points without a building against 1.0%
([why](docs/architecture-decisions.md)).

## Choosing an AOI

The area of interest is set in `configs/_aoi.yaml`. It is either one state
or a list of counties within one state, never several states. Rhode Island
(state 44, five counties) is the worked example, and it is the only AOI the
pipeline has been run on. The AOI counties are not typed into the transforms:
they come from the lake tables that `configs/_aoi.yaml` fills.

Changing to another state or to a smaller AOI is not yet a one-line edit.
What does not work yet:

- **State-wide downloads.** Config 16 (USA Structures) filters by state, and
  configs 19 and 20 (NFIP claims and policies) filter by state. For Harris
  County, Texas, they would still download all of Texas. Policies have no
  county field, so a county filter would need the `censusGeoid` prefix, which
  is untested. Paging and the yearly completeness counts could time out on a
  large state.
- **Contract row floors.** The floors in `contracts/` are set for Rhode Island.
  The exact counts (counties 5, county subdivisions 39, tracts 250, HUC12s 76)
  and the percentage floors (NSI, structures, flood hazard layer,
  gauges, NFIP) all fail the gate for a different AOI until they are reset.
- **EPSG:5070 is for the lower 48 only.** `measure_crs` and the `EPSG:5070`
  typed in transforms 10, 40, 60 and 61 are CONUS Albers. They would give
  wrong areas and distances for Alaska, Hawaii or Puerto Rico.
- **Full land-cover download.** Config 14 downloads the whole CONUS bundle
  (about 1.5 GB) whatever the AOI, then clips it.
- **Rhode Island wording in the map.** The subtitle (`page.subtitle`) and the
  imagery percentage in the About text in `web/js/config.js`, and the subtitle
  in `web/index.html`, say Rhode Island, and so does the documentation of the
  web layers. The unit noun (`unit`: town) and the "county subdivision" text
  also fit New England better than other states, where Census county
  subdivisions can be townships, districts or precincts. The map's starting
  view follows the tile bounds, so it does not need changing.

This list comes from reading the configs, contracts, transforms and web code.
It has not been tested with a second AOI.

## Publishing your own copy

The map is the folder `web/`, so any host that serves files and honors HTTP
Range requests works. To publish a copy on GitHub Pages: fork or push the
repo, then in the repository go to Settings, Pages, and set Source to
"GitHub Actions". `.github/workflows/pages.yml` publishes `web/` whenever
`main` changes anything under it, and you can run it by hand from the Actions
tab. To try the map locally, run `python3 scripts/serve_web.py 8765` and open
<http://localhost:8765/>; Python's built-in `http.server` does not serve Range
requests, so the map will not start with it. To rebuild the tiles for your own
area, change `configs/_aoi.yaml`, rebuild the lake, and run
`scripts/10_export_web.sh all`; the details are in
[`10_web_map/`](10_web_map/).

## How this was built

This project was built with Claude Code. Working from the prompts, rules and
skills in this repo, the agent wrote most of the shell scripts, configs and
docs; I directed the work and reviewed and approved each change.

## License

The code in this repo is under the [MIT License](LICENSE). The
license does not cover the data: each source keeps its own terms
(see Credits). USA Structures (FEMA, ORNL) is used under CC BY 4.0.
This product uses the Federal Emergency Management Agency's OpenFEMA
API, but is not endorsed by FEMA.

## Credits

The data comes from the public sources listed above.

The ETL skills in `.claude/skills` began as skills from
[Matt Forrest's SpatialLab pipelines roadmap](https://forrest.nyc/go/spatial-lab/); the Source line in each says
whether I adapted it, and `10-export-web-layers` is my own.
