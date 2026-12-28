#!/bin/sh
# optimize.sh — nightly step 2: rebuild each silver layer whose
# bronze file is newer than its silver file (--if-changed), overwriting
# the old silver file (--force). Unchanged layers are skipped.
#
# Run by hand, not nightly (its bronze is only re-landed by hand):
#   scripts/02_optimize_silver.sh --force --if-changed usace_nsi_structures
#   scripts/02_optimize_silver.sh --force --if-changed usa_structures
#   scripts/02_optimize_silver.sh --force --if-changed census_cb_counties
#   scripts/02_optimize_silver.sh --force --if-changed census_cb_cousub
#   scripts/02_optimize_silver.sh --force --if-changed nws_forecast_zones
#   scripts/02_optimize_silver.sh --force --if-changed gnis_places
#   scripts/02_optimize_silver.sh --force --if-changed nws_gauges
#   scripts/02_optimize_silver.sh --force --if-changed usgs_peaks
#   scripts/02_optimize_silver.sh --force --if-changed usgs_episode_levels
#   scripts/02_optimize_silver.sh --force --if-changed noaa_tide_stations
#   scripts/02_optimize_silver.sh --force --if-changed noaa_episode_levels
# usfs_wildfire and usgs_gauge_series_catalog are tables with no silver layer.
set -e
cd "$(dirname "$0")"

scripts/02_optimize_silver.sh --force --if-changed overture_buildings
scripts/02_optimize_silver.sh --force --if-changed fema_nfhl
scripts/02_optimize_silver.sh --force --if-changed census_tracts
scripts/02_optimize_silver.sh --force --if-changed tiger_counties
scripts/02_optimize_silver.sh --force --if-changed usgs_gauge_locations
scripts/02_optimize_silver.sh --force --if-changed usgs_gauge_daily
scripts/02_optimize_silver.sh --force --if-changed usgs_wbd_huc12
scripts/02_optimize_silver.sh --force --if-changed nfip_claims
scripts/02_optimize_silver.sh --force --if-changed nfip_policies
scripts/02_optimize_silver.sh --force --if-changed storm_events_details
scripts/02_optimize_silver.sh --force --if-changed storm_events_locations
