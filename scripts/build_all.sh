#!/usr/bin/env bash
# build_all.sh
# =============
# The first build from an empty clone: every layer from download to web
# file, including the ones the nightly run leaves to be landed by hand.
# It runs the step scripts in dependency order; it holds no pipeline logic.
#
# Usage (run from the repo root, with the project environment active and .env filled in):
#
# The options can be combined.
#
#   scripts/build_all.sh
#       Build from nothing. Stops if bronze files or a lake already exist.
#
#   scripts/build_all.sh --resume
#       Carry on after a failed run: a layer whose bronze file exists is
#       not downloaded again; everything after the download runs again
#       where its inputs changed. With every bronze file in place, nothing
#       is downloaded.
#
#   scripts/build_all.sh --with-land-cover
#       Also land the land cover raster (config 14). Left out by default:
#       nothing in the pipeline reads it, and its ZIP is about 1.5 GB.
#
# Order, and why there are two passes: three layers read the lake while
# they download.
#   usgs_peaks            gauge sites, from silver_nws_gauges
#   usgs_episode_levels   the same, and flood episodes from transform 66
#   noaa_episode_levels   stations from silver_noaa_tide_stations, and
#                         flood episodes from transform 66
# So pass 1 lands everything else, builds silver and the lake, and runs the
# transforms through 66. Pass 2 lands those three. The contract gate, all
# the transforms and the web export follow.
#
# A new config must be added to PASS1, PASS2 or OPTIONAL below (the script stops if
# one is missing), and to method_for in 01_ingest_bronze.sh.

set -euo pipefail
cd "$(dirname "$0")/.."

PASS1="fema_nfhl census_tracts tiger_counties
  usgs_gauge_locations usgs_gauge_series_catalog usgs_gauge_daily
  usace_nsi_structures usgs_wbd_huc12 usa_structures
  census_cb_counties census_cb_cousub nfip_claims nfip_policies
  storm_events_details storm_events_locations
  nws_forecast_zones gnis_places nws_gauges noaa_tide_stations"
PASS2="usgs_peaks usgs_episode_levels noaa_episode_levels"
OPTIONAL="mrlc_land_cover"                              # --with-land-cover
NO_SILVER="usgs_gauge_series_catalog mrlc_land_cover"   # no silver layer
EPISODE_TRANSFORM=66                                   # makes lake.storm_flood_events
UNUSED_WEB="huc12 huc12_occupancy gauges"               # layers the map no longer loads
CATALOG="data/catalog/groundwork.ducklake"

RESUME=0
LAND_COVER=0
for arg in "$@"; do
  case "$arg" in
    --resume)          RESUME=1 ;;
    --with-land-cover) LAND_COVER=1 ;;
    *) echo "Usage: $0 [--resume] [--with-land-cover]" >&2; exit 1 ;;
  esac
done

step() { echo; echo "######## $(date '+%H:%M:%S')  $1"; }
die()  { echo "build_all: $1" >&2; exit 1; }
has_bronze() {
  [[ -f "data/bronze/bronze_$1.parquet" ]] || compgen -G "data/bronze/rasters/bronze_$1_*.tif" > /dev/null
}
has_silver() { [[ " $NO_SILVER " != *" $1 "* ]]; }

# ---- Before anything is downloaded ----
step "checks before starting"
for tool in duckdb ogr2ogr gdal_translate gdalinfo curl jq unzip shasum python3 tippecanoe tippecanoe-decode tile-join; do
  command -v "$tool" > /dev/null || die "$tool is not on PATH (is the project environment active?)"
done
for cfg in configs/[0-9]*.yaml; do
  name=$(awk '$1 == "name:" { print $2; exit }' "$cfg")
  [[ " $(echo $PASS1 $PASS2 $OPTIONAL) " == *" $name "* ]] || die "$cfg ($name) is not in PASS1, PASS2 or OPTIONAL of this script"
done
if [[ $RESUME -eq 0 ]] && { [[ -e "$CATALOG" ]] || compgen -G "data/bronze/*.parquet" > /dev/null; }; then
  die "data/ is not empty. This script is for a first build; to carry on after a failed one, use --resume."
fi
[[ -n "${USGS_API_KEY:-}" ]] || grep -qE '^USGS_API_KEY=.+' .env 2> /dev/null \
  || echo "WARNING: no USGS_API_KEY (.env). The USGS layers will likely be refused after a few requests."
# DuckDB extensions, for the command line and for Python (their versions
# can differ). A no-op where they are already installed.
duckdb -c "INSTALL spatial; INSTALL httpfs; INSTALL ducklake;" > /dev/null
python3 -c "import duckdb; c = duckdb.connect(); c.execute('INSTALL spatial'); c.execute('INSTALL ducklake')"

land() {
  for layer in "$@"; do
    if [[ $RESUME -eq 1 ]] && has_bronze "$layer"; then
      echo "bronze ${layer}: already landed, not downloaded"
    else
      scripts/01_ingest_bronze.sh "$layer"
    fi
  done
}

silver() {
  for layer in "$@"; do
    has_silver "$layer" || continue
    scripts/02_optimize_silver.sh --force --if-changed "$layer"
  done
}

# The first call creates the catalog from every silver file there is; later
# calls create or reload one table at a time (unchanged files are skipped)
lake() {
  if [[ ! -e "$CATALOG" ]]; then
    scripts/03_build_datalake.sh setup
    return
  fi
  for layer in "$@"; do
    has_silver "$layer" || continue
    scripts/03_build_datalake.sh refresh "silver_${layer}"
  done
}

step "pass 1: bronze"; land $PASS1
if [[ $LAND_COVER -eq 1 ]]; then land $OPTIONAL; fi
step "pass 1: silver"; silver $PASS1
step "pass 1: lake";   lake $PASS1
step "pass 1: transforms through ${EPISODE_TRANSFORM}"; ./transform.sh --through "$EPISODE_TRANSFORM"

step "pass 2: bronze"; land $PASS2
step "pass 2: silver"; silver $PASS2
step "contract gate (every table)"; ./checks.sh
step "pass 2: lake";   lake $PASS2
step "all transforms"; ./transform.sh

step "web export"
LAYERS=$(scripts/10_export_web.sh list | awk 'NR > 1 { print $1 }')
for layer in $LAYERS; do
  [[ " $UNUSED_WEB " == *" $layer "* ]] || scripts/10_export_web.sh "$layer"
done

step "row counts"
ATTACH_RO="LOAD ducklake; LOAD spatial;
ATTACH 'ducklake:${CATALOG}' AS lake (DATA_PATH 'data/lake/', READ_ONLY);"
COUNTS=$(duckdb -noheader -list -c "${ATTACH_RO}
SELECT string_agg(format('SELECT ''{}'' AS lake_table, count(*) AS row_count FROM lake.{}', table_name, table_name),
                  ' UNION ALL ' ORDER BY table_name)
FROM duckdb_tables() WHERE database_name = 'lake';" | tail -1)
duckdb -c ".maxrows 200" -c "${ATTACH_RO}
${COUNTS} ORDER BY lake_table;"
echo
echo "Build finished. Look at the map with: python3 scripts/serve_web.py"
