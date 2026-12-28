-- transform/71_flood_gauges.sql
-- WHAT: one row per river or tide gauge inside the AOI (grain key: gauge_id).
--
-- PURPOSE: the gauges that can rate a flood episode, with the levels of each
--   flood category, for the gauge lines of the timeline.
--
-- SOURCES: lake.silver_nws_gauges (configs/25), lake.silver_noaa_tide_stations
--   (configs/28), lake.silver_tiger_counties (the AOI counties, with their
--   water), lake.reporting_units (59), lake.silver_usgs_peaks (configs/26) and
--   lake.silver_usgs_episode_levels (configs/27), the last two for record_from.
--
-- WHICH GAUGES COUNT, AND WHY
--   river  an NWS point inside the AOI counties with a minor flood stage (a
--          category needs a stage) and a USGS site number (the readings come
--          from USGS). Points without a stage are not shown.
--   tide   a NOAA water level station inside the AOI counties with an NWS
--          coastal minor threshold. A station over county water is inside.
--   "Inside" is inside lake.silver_tiger_counties, which holds the AOI's
--   counties only; a gauge just outside is left out however near it is.
--
-- LEVELS ARE TODAY'S STAGES: NWS changes them now and then, and a past flood is
--   rated against the current ones. River levels are feet of gage height, from
--   the NWS point; NWS gives -9999 for a level it does not define (empty here).
--
-- THE MLLW CONVERSION: the CO-OPS thresholds are on station datum (STND), so
--   the station's MLLW value is subtracted from each. Tide levels are then feet
--   above MLLW, the datum of the water levels of config 29. The NWS coastal
--   thresholds are the ones used; the NOS ones are kept for the About text.
--   CO-OPS gives no action level, so tide gauges have none.
--
-- THE 500 M RULE: unit_id is the town/city (lake.reporting_units) the gauge is
--   in, or the nearest within 500 m, otherwise empty. unit_distance_m is 0
--   inside, measured in EPSG:5070 (measure_crs, configs/_aoi.yaml). A category
--   applies at the gauge, not across the town/city.
--
-- COLUMNS
--   gauge_id         river: the NWS point id; tide: the NOAA station id
--   nws_lid          the NWS point id (tide: the station's SHEF code)
--   top_category     the highest category the gauge defines
--   datum            MLLW for tide gauges, empty for river gage height
--   record_from      river: first USGS gage height held, annual peak (except
--                    those on a different datum, DIFFDATUM) or reading;
--                    tide: the day the station was established
--   record_to        tide: the day the station was removed; empty while it
--                    operates. River: empty, no source here says a gauge ended
--
-- WHAT IT HELD AT DESIGN TIME (Rhode Island, 2026-12-28): 9 river, 4 tide.

-- the units the levels are assumed to be in
SELECT error('silver_nws_gauges: stageUnits of ' || lid || ' is not ft')
FROM lake.silver_nws_gauges
WHERE (flood::JSON->>'stageUnits') IS DISTINCT FROM 'ft';

-- a tide threshold cannot be converted without the station's MLLW value
SELECT error('silver_noaa_tide_stations: station ' || id || ' has thresholds but no MLLW value in feet')
FROM lake.silver_noaa_tide_stations
WHERE (floodlevels::JSON->>'nws_minor') IS NOT NULL
  AND ((datums::JSON->>'units') IS DISTINCT FROM 'feet'
       OR NOT list_contains(from_json(datums::JSON->'datums', '[{"name":"VARCHAR","value":"DOUBLE"}]')
                            .list_transform(lambda d: CASE WHEN d.value IS NOT NULL THEN d.name END), 'MLLW'));

CREATE OR REPLACE TABLE lake.flood_gauges AS
WITH
river AS (
  SELECT lid AS gauge_id, 'river' AS gauge_type, name, lid AS nws_lid,
         usgsId AS usgs_site, NULL::VARCHAR AS noaa_station,
         nullif((flood::JSON->'categories'->'action'->>'stage')::DOUBLE, -9999) AS action_ft,
         nullif((flood::JSON->'categories'->'minor'->>'stage')::DOUBLE, -9999) AS minor_ft,
         nullif((flood::JSON->'categories'->'moderate'->>'stage')::DOUBLE, -9999) AS moderate_ft,
         nullif((flood::JSON->'categories'->'major'->>'stage')::DOUBLE, -9999) AS major_ft,
         NULL::DOUBLE AS nos_minor_ft, NULL::DOUBLE AS nos_moderate_ft, NULL::DOUBLE AS nos_major_ft,
         NULL::VARCHAR AS datum, NULL::DATE AS established, NULL::DATE AS removed,
         geometry
  FROM lake.silver_nws_gauges
  WHERE usgsId <> '' AND (flood::JSON->'categories'->'minor'->>'stage')::DOUBLE <> -9999
),
station AS (
  SELECT id, name, shefcode, geometry,
         floodlevels::JSON AS f, details::JSON AS d,
         list_filter(from_json(datums::JSON->'datums', '[{"name":"VARCHAR","value":"DOUBLE"}]'),
                     lambda x: x.name = 'MLLW')[1].value AS mllw
  FROM lake.silver_noaa_tide_stations
  WHERE (floodlevels::JSON->>'nws_minor') IS NOT NULL
),
tide AS (
  SELECT id AS gauge_id, 'tide' AS gauge_type, name, nullif(shefcode, '') AS nws_lid,
         NULL::VARCHAR AS usgs_site, id AS noaa_station,
         NULL::DOUBLE AS action_ft,
         round((f->>'nws_minor')::DOUBLE - mllw, 2) AS minor_ft,
         round((f->>'nws_moderate')::DOUBLE - mllw, 2) AS moderate_ft,
         round((f->>'nws_major')::DOUBLE - mllw, 2) AS major_ft,
         round((f->>'nos_minor')::DOUBLE - mllw, 2) AS nos_minor_ft,
         round((f->>'nos_moderate')::DOUBLE - mllw, 2) AS nos_moderate_ft,
         round((f->>'nos_major')::DOUBLE - mllw, 2) AS nos_major_ft,
         'MLLW' AS datum,
         nullif(d->>'established', '')[:10]::DATE AS established,
         nullif(d->>'removed', '')[:10]::DATE AS removed,
         geometry
  FROM station
),
gauge AS (
  SELECT * FROM river
  UNION ALL
  SELECT * FROM tide
),
inside AS (   -- the AOI counties; a point on a county line takes the lower FIPS
  SELECT g.gauge_id, min(c.GEOID) AS county_fips
  FROM gauge g
  JOIN lake.silver_tiger_counties c ON ST_Intersects(g.geometry, c.geometry)
  GROUP BY g.gauge_id
),
u AS (
  SELECT unit_id, unit_name, ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true) AS g
  FROM lake.reporting_units
),
near AS (     -- the town/city holding the gauge, else the nearest within 500 m
  SELECT p.gauge_id,
         arg_min(struct_pack(id := u.unit_id, name := u.unit_name, m := ST_Distance(u.g, p.g)),
                 (ST_Distance(u.g, p.g), u.unit_id)) AS unit
  FROM (SELECT gauge_id, ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true) AS g FROM gauge) p
  JOIN u ON ST_DWithin(u.g, p.g, 500)
  GROUP BY p.gauge_id
),
river_first AS (   -- first day a gage height is held, per USGS site
  SELECT monitoring_location_id AS site, min(day) AS first_day
  FROM (SELECT monitoring_location_id, time AS day
        FROM lake.silver_usgs_peaks
        WHERE parameter_code = '00065' AND coalesce(qualifier, '') NOT LIKE '%DIFFDATUM%'
        UNION ALL
        SELECT monitoring_location_id, CAST(min(time) AT TIME ZONE 'UTC' AS DATE)
        FROM lake.silver_usgs_episode_levels
        GROUP BY monitoring_location_id)
  GROUP BY monitoring_location_id
)
SELECT g.gauge_id, g.gauge_type, g.name, g.nws_lid, g.usgs_site, g.noaa_station,
       i.county_fips,
       n.unit.id AS unit_id,
       n.unit.name AS unit_name,
       round(n.unit.m)::INTEGER AS unit_distance_m,
       g.action_ft, g.minor_ft, g.moderate_ft, g.major_ft,
       CASE WHEN g.major_ft IS NOT NULL THEN 'major'
            WHEN g.moderate_ft IS NOT NULL THEN 'moderate'
            ELSE 'minor' END AS top_category,
       g.nos_minor_ft, g.nos_moderate_ft, g.nos_major_ft,
       g.datum,
       coalesce(g.established, r.first_day) AS record_from,
       g.removed AS record_to
FROM gauge g
JOIN inside i ON i.gauge_id = g.gauge_id
LEFT JOIN near n ON n.gauge_id = g.gauge_id
LEFT JOIN river_first r ON r.site = 'USGS-' || g.usgs_site
ORDER BY g.gauge_type, g.gauge_id;
