-- transform/66_storm_flood_events.sql
-- WHAT: one row per flood event in the AOI (grain key: event_id).
--
-- PURPOSE: the NOAA Storm Events flood records of the AOI, typed and labelled,
--   for the timeline: the transforms that follow place each event in towns,
--   group events into episodes and match NFIP claims to them.
--
-- SOURCES: lake.silver_storm_events_details (NCEI Storm Events, one row per
--   event, key EVENT_ID, configs/21), lake.silver_tiger_counties (the AOI
--   counties) and lake.silver_nws_forecast_zones (today's NWS public forecast
--   zones of the AOI's state, configs/23).
--
-- EVENT TYPES: Flash Flood, Flood, Coastal Flood, Storm Surge/Tide and Debris
--   Flow, from 1996 (NCEI records these types from 1996). setting is
--     'inland'   Flash Flood, Flood, Debris Flow
--     'coastal'  Coastal Flood, Storm Surge/Tide
--
-- IN THE AOI: a county-based event (cz_type 'C') is kept when its county
--   (STATE_FIPS and CZ_FIPS) is an AOI county. A zone-based event (cz_type
--   'Z') is kept when its zone number (CZ_FIPS) is a zone in
--   lake.silver_nws_forecast_zones (zone_known true).
--
-- ZONES NOT IN THE ZONE TABLE: the table holds only today's zones, so an old
--   event can carry a zone number that no longer exists, and where that zone
--   was cannot be told.
--     AOI covers the whole state: the event is in the AOI wherever the zone
--       was, so it is kept with zone_known false; it can only count for the
--       whole AOI.
--     AOI is part of a state: it may or may not be in the AOI, so it is
--       dropped and counted (the query at the end).
--   WHOLE STATE means: every zone in the zone table (the whole state's zones)
--   has at least 95% of its area inside the AOI counties, measured in
--   EPSG:5070 (measure_crs, configs/_aoi.yaml). Rhode Island's zones are
--   99.8% to 100% covered; without any one of its counties, at least one
--   zone is under 0.1% covered.
--
-- COLUMNS:
--   county_fips   5 digits, county-based events only
--   zone_code     3 characters, as in the zone table; zone-based events only
--   zone_known    zone-based events only: false when the zone is not in the
--                 zone table (whole-state AOIs only); null for county events
--   begin_date, end_date
--     Parsed from BEGIN_DATE_TIME and END_DATE_TIME, text like
--     '29-MAR-10 16:00:00', and kept as dates in the event's local time zone:
--     no time-zone conversion (CZ_TIMEZONE, 'EST' or 'EST-5' in Rhode Island,
--     is not applied). The two-digit year is read as 19yy or 20yy by the
--     parser; the run stops if the year and month then differ from
--     BEGIN_YEARMONTH or END_YEARMONTH, or if a text does not parse.
--   begin_location, end_location, flood_cause
--     As NCEI wrote them; an empty text is null. BEGIN_LOCATION is the
--     reference place of the location point, not the flooded spot.
--   property_damage_usd
--     DAMAGE_PROPERTY in dollars ('26.64M' is 26,640,000; K, M and B are
--     thousands, millions and billions). Empty is null; a recorded zero is 0.
--     The run stops on any other form. Nominal dollars.
--     KEPT FOR THE RECORD, NOT SHOWN ON THE MAP:
--       - 63% of the flood records have no figure (Rhode Island, 2026-12-28:
--         215 of 344, 49 empty and 166 zero)
--       - every record from 2023 on is zero (63 of 63), although NFIP claims
--         were paid in those years
--       - a large figure can be a county-wide total attached to one village
--         (the March 2010 flood: figures of $25M to $27M, each on one place)
--
-- WHAT IT HELD AT DESIGN TIME (Rhode Island, 2026-12-28): 344 events.
-- Reads lake tables only. Nothing is measured in space, so no measure_crs.
CREATE OR REPLACE TABLE lake.storm_flood_events AS
WITH f AS (
  SELECT *,
         strptime(BEGIN_DATE_TIME, '%d-%b-%y %H:%M:%S') AS begin_ts,
         strptime(END_DATE_TIME, '%d-%b-%y %H:%M:%S') AS end_ts,
         nullif(trim(DAMAGE_PROPERTY), '') AS damage
  FROM lake.silver_storm_events_details
  WHERE EVENT_TYPE IN ('Flash Flood', 'Flood', 'Coastal Flood', 'Storm Surge/Tide', 'Debris Flow')
    AND year(strptime(BEGIN_DATE_TIME, '%d-%b-%y %H:%M:%S')) >= 1996
),
-- true when the AOI counties cover every zone of the state (header)
aoi AS (
  SELECT coalesce(bool_and(ST_Area(ST_Intersection(z.g, c.g)) >= 0.95 * ST_Area(z.g)), false) AS whole_state
  FROM (SELECT ST_Union_Agg(ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true)) AS g
        FROM lake.silver_nws_forecast_zones GROUP BY ZONE) z,
       (SELECT ST_Union_Agg(ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true)) AS g
        FROM lake.silver_tiger_counties) c
),
placed AS (
  SELECT f.*,
         CASE WHEN CZ_TYPE = 'C' THEN c.GEOID END AS county_fips,
         CASE WHEN CZ_TYPE = 'Z' THEN coalesce(z.ZONE, printf('%03d', f.CZ_FIPS)) END AS zone_code,
         CASE WHEN CZ_TYPE = 'Z' THEN z.ZONE IS NOT NULL END AS zone_known,
         a.whole_state
  FROM f
  CROSS JOIN aoi a
  LEFT JOIN lake.silver_tiger_counties c
    ON f.CZ_TYPE = 'C' AND c.GEOID = printf('%02d%03d', f.STATE_FIPS, f.CZ_FIPS)
  -- a zone can have several records in the zone table: one row per code.
  -- The table holds only the AOI's state, so the event's state must be it too
  LEFT JOIN (SELECT DISTINCT zn.ZONE, st.STATEFP
             FROM lake.silver_nws_forecast_zones zn
             CROSS JOIN (SELECT DISTINCT STATEFP FROM lake.silver_tiger_counties) st) z
    ON f.CZ_TYPE = 'Z' AND z.ZONE::INTEGER = f.CZ_FIPS AND z.STATEFP::INTEGER = f.STATE_FIPS
)
SELECT
  EVENT_ID AS event_id,
  EPISODE_ID AS episode_id,
  EVENT_TYPE AS event_type,
  CASE WHEN EVENT_TYPE IN ('Coastal Flood', 'Storm Surge/Tide') THEN 'coastal' ELSE 'inland' END AS setting,
  CZ_TYPE AS cz_type,
  CZ_FIPS AS cz_fips,
  county_fips,
  zone_code,
  zone_known,
  CASE WHEN strftime(begin_ts, '%Y%m') = BEGIN_YEARMONTH THEN begin_ts::DATE
       ELSE error('event ' || EVENT_ID || ': begin date ' || BEGIN_DATE_TIME || ' is not in ' || BEGIN_YEARMONTH)::DATE END AS begin_date,
  CASE WHEN strftime(end_ts, '%Y%m') = END_YEARMONTH THEN end_ts::DATE
       ELSE error('event ' || EVENT_ID || ': end date ' || END_DATE_TIME || ' is not in ' || END_YEARMONTH)::DATE END AS end_date,
  nullif(trim(BEGIN_LOCATION), '') AS begin_location,
  nullif(trim(END_LOCATION), '') AS end_location,
  nullif(trim(FLOOD_CAUSE), '') AS flood_cause,
  CASE
    WHEN damage IS NULL THEN NULL
    WHEN regexp_full_match(damage, '([0-9]+(\.[0-9]*)?|\.[0-9]+)[KMB]?') THEN
      round(rtrim(damage, 'KMB')::DECIMAL(18, 4)
            * CASE right(damage, 1) WHEN 'K' THEN 1000 WHEN 'M' THEN 1000000 WHEN 'B' THEN 1000000000 ELSE 1 END, 2)::DOUBLE
    ELSE error('event ' || EVENT_ID || ': unreadable DAMAGE_PROPERTY ' || damage)::DOUBLE
  END AS property_damage_usd
FROM placed
WHERE county_fips IS NOT NULL OR zone_known
   OR (CZ_TYPE = 'Z' AND whole_state
       AND STATE_FIPS IN (SELECT STATEFP::INTEGER FROM lake.silver_tiger_counties))
ORDER BY event_id;

-- Flood events of the source that were dropped as outside the AOI, and those
-- kept with an unknown zone
SELECT s.CZ_TYPE AS cz_type, count(*) AS flood_events, count(t.event_id) AS kept,
       count(*) - count(t.event_id) AS dropped,
       count(*) FILTER (t.zone_known = false) AS kept_unknown_zone
FROM lake.silver_storm_events_details s
LEFT JOIN lake.storm_flood_events t ON t.event_id = s.EVENT_ID
WHERE s.EVENT_TYPE IN ('Flash Flood', 'Flood', 'Coastal Flood', 'Storm Surge/Tide', 'Debris Flow')
  AND year(strptime(s.BEGIN_DATE_TIME, '%d-%b-%y %H:%M:%S')) >= 1996
GROUP BY s.CZ_TYPE
ORDER BY s.CZ_TYPE;
