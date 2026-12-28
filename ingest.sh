#!/bin/sh
# ingest.sh — nightly step 1: land bronze, one layer at a time, in config
# order. A layer whose new file is byte-identical to its bronze file is
# kept and logged as "unchanged".
#
# A layer that fails does NOT stop the night. Its bronze file is left as
# it was (01_ingest_bronze.sh never replaces bronze on failure), and the
# other layers carry on. Layers that failed are then retried, only those,
# RETRIES times, RETRY_WAIT seconds apart. If any layer still fails, the
# run ends with
#     INGEST PARTIAL: failed layers: <names>
# and exit status 3, so nothing mistakes it for green. Any other nonzero
# status would be a bug in this script.
#
# First, failed-download folders in data/_tmp/failed/ older than
# FAILED_KEEP_DAYS days are deleted; each removal is printed and logged in
# data/bronze/ingest_bronze.log. Age is the folder's modification time (when
# a file last moved into it), not the date in its name, which can be older.
#
# nws_gauges and the two episode_levels layers come last. The episode layers read
# lake tables (the flood episodes of transform 66, silver_nws_gauges,
# silver_noaa_tide_stations) as the previous run left them, so a new episode gets
# its readings the following night. On a new setup those tables must exist first:
# land them by hand, or the episode layers fail and the night ends DEGRADED.
#
# Run by hand, not nightly (large downloads that change yearly, or sources
# that no longer change; the WBD service often returns 504s):
#   scripts/01_ingest_bronze.sh usace_nsi_structures
#   scripts/01_ingest_bronze.sh mrlc_land_cover
#   scripts/01_ingest_bronze.sh usgs_wbd_huc12
# Configs 07 and 08 (Python rasters) are not run by 01_ingest_bronze.sh.
set -e
cd "$(dirname "$0")"

LAYERS="overture_buildings fema_nfhl census_tracts usfs_wildfire tiger_counties usgs_gauge_locations usgs_gauge_series_catalog usgs_gauge_daily nfip_claims nfip_policies storm_events_details storm_events_locations nws_gauges usgs_episode_levels noaa_episode_levels"
RETRIES=2
RETRY_WAIT="${INGEST_RETRY_WAIT:-1500}"   # seconds; 1500 = 25 minutes (override only to test)

# Seconds one curl try may take in this nightly run (a hung request, as on
# Dec 16, would otherwise sit for 10 minutes). Hand runs leave it unset: no cap.
CURL_MAX_TIME=300
export CURL_MAX_TIME

# Old evidence of failed downloads: only the dated folders 01_ingest_bronze.sh
# makes, directly under data/_tmp/failed/
FAILED_KEEP_DAYS=14
if [ -d data/_tmp/failed ]; then
  find data/_tmp/failed -mindepth 1 -maxdepth 1 -type d -name '[0-9]*_[0-9]*' -mtime +"$FAILED_KEEP_DAYS" |
  while IFS= read -r DIR; do
    FILES=$(find "$DIR" -type f | wc -l | tr -d ' ')
    rm -rf "$DIR"
    mkdir -p data/bronze
    echo "$(date '+%Y-%m-%d %H:%M:%S')  ingest  removed $DIR (${FILES} files, older than ${FAILED_KEEP_DAYS} days)" | tee -a data/bronze/ingest_bronze.log
  done
fi

FAILED=""
for L in $LAYERS; do
  scripts/01_ingest_bronze.sh "$L" || FAILED="$FAILED $L"
done

TRY=0
while [ -n "$FAILED" ] && [ "$TRY" -lt "$RETRIES" ]; do
  TRY=$((TRY + 1))
  echo "Layers failed:$FAILED. Retry $TRY of $RETRIES for those layers only, in $((RETRY_WAIT / 60)) minutes."
  sleep "$RETRY_WAIT"
  STILL=""
  for L in $FAILED; do
    scripts/01_ingest_bronze.sh "$L" || STILL="$STILL $L"
  done
  FAILED="$STILL"
done

if [ -n "$FAILED" ]; then
  echo "INGEST PARTIAL: failed layers:$FAILED"
  exit 3
fi
echo "INGEST OK: every layer landed"
