-- transform/69_storm_name_check.sql
-- WHAT: one row per county-based flood event that has location points and a
--   begin_location (grain key: event_id).
--
-- PURPOSE: a check on the records, not a step in placing events: does the place
--   a report names lie in the same town/city as its begin point?
--
-- THIS MEASURES CONSISTENCY, NOT ACCURACY: it compares two things NCEI wrote,
--   the reported place and the coordinates. Both can be wrong together, and
--   they can differ rightly: the coordinates are often a range and direction
--   from the named place, so a flood some miles off lies in another town.
--
-- SOURCES: lake.storm_flood_events (66), lake.silver_storm_events_details
--   (BEGIN_LAT, BEGIN_LON, BEGIN_RANGE), lake.silver_storm_events_locations
--   (to keep events with points), lake.reporting_units (59),
--   lake.silver_gnis_places (configs/24) and configs/_place_names.csv.
--
-- COLUMNS:
--   mapped_unit_id, mapped_unit_name, match
--                 the town/city begin_location maps to, and how: 'town',
--                 'hand' or 'gnis', by the same rules as the 'name' method of
--                 transform 67 (keep the two in step). Null when it does not
--                 map.
--   point_unit_id, point_unit_name
--                 the town/city of the begin point (BEGIN_LAT, BEGIN_LON): the
--                 one holding it, else the nearest within 500 m, as in 67
--   begin_range_miles
--                 NCEI's BEGIN_RANGE, miles from the named place to the point
--   distance_m    from the GNIS populated place that carries the name, in the
--                 mapped town/city, to the begin point, in EPSG:5070
--                 (measure_crs, configs/_aoi.yaml). Null when GNIS has no such
--                 place there. GNIS coordinates are used only for this
--                 distance and to find the town/city: never as an event's
--                 location.
--   agrees        mapped town/city = point town/city; null when either is
--                 unknown
--
-- Reads lake tables and the hand list only.

-- the form names are compared in (as in transform 67)
CREATE OR REPLACE TEMP MACRO name_key(s) AS
  regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(regexp_replace(
    regexp_replace(regexp_replace(regexp_replace(upper(s),
      '\bVLY\b', 'VALLEY', 'g'), '\bSHRS\b', 'SHORES', 'g'), '\bPT\b', 'POINT', 'g'),
      '\bVLG\b', 'VILLAGE', 'g'), '\bJCT\b', 'JUNCTION', 'g'), '\bARPT\b', 'AIRPORT', 'g'),
      '\bIS\b', 'ISLAND', 'g'),
    '[^A-Z0-9]', '', 'g');

CREATE OR REPLACE TABLE lake.storm_name_check AS
WITH
u AS (
  SELECT unit_id, unit_name, county_fips,
         ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true) AS g
  FROM lake.reporting_units
),
ev AS (
  SELECT e.event_id, e.county_fips, e.begin_location, name_key(e.begin_location) AS k,
         TRY_CAST(d.BEGIN_RANGE AS DOUBLE) AS begin_range_miles,
         CASE WHEN nullif(trim(d.BEGIN_LAT), '') IS NOT NULL AND nullif(trim(d.BEGIN_LON), '') IS NOT NULL
              THEN ST_Transform(ST_Point(d.BEGIN_LON::DOUBLE, d.BEGIN_LAT::DOUBLE),
                                'EPSG:4326', 'EPSG:5070', true) END AS g
  FROM lake.storm_flood_events e
  JOIN lake.silver_storm_events_details d ON d.EVENT_ID = e.event_id
  WHERE e.cz_type = 'C' AND e.begin_location IS NOT NULL
    AND EXISTS (SELECT 1 FROM lake.silver_storm_events_locations l WHERE l.EVENT_ID = e.event_id)
),
point_unit AS (
  SELECT ev.event_id, arg_min(u.unit_id, (ST_Distance(u.g, ev.g), u.unit_id)) AS unit_id
  FROM ev JOIN u ON ST_DWithin(u.g, ev.g, 500)
  GROUP BY ev.event_id
),
place AS (   -- GNIS populated places and the town/city of each
  SELECT p.feature_id, name_key(any_value(p.feature_name)) AS k, any_value(p.g) AS g,
         arg_min(u.unit_id, (ST_Distance(u.g, p.g), u.unit_id)) AS unit_id
  FROM (SELECT feature_id, feature_name,
               ST_Transform(geometry, 'EPSG:4326', 'EPSG:5070', true) AS g
        FROM lake.silver_gnis_places) p
  JOIN u ON ST_DWithin(u.g, p.g, 500)
  GROUP BY p.feature_id
),
known AS (
  SELECT 1 AS rank, 'town' AS way, name_key(split_part(unit_name, ', ', 1)) AS k, unit_id FROM u
  UNION ALL
  SELECT 2, 'hand', name_key(h.place_name), u.unit_id
  FROM read_csv('configs/_place_names.csv', header = true, comment = '#', all_varchar = true) h
  JOIN u ON u.unit_name = h.unit_name
  UNION ALL
  SELECT 3, 'gnis', k, unit_id FROM place
),
candidate AS (
  SELECT DISTINCT ev.event_id, ev.county_fips, m.rank, m.way, m.unit_id, u.county_fips AS unit_county
  FROM ev
  JOIN known m ON m.k = ev.k
  JOIN u ON u.unit_id = m.unit_id
),
settled AS (
  SELECT event_id, rank, way,
         CASE WHEN count(*) = 1 THEN min(unit_id)
              WHEN count(*) FILTER (unit_county = county_fips) = 1
              THEN min(unit_id) FILTER (unit_county = county_fips) END AS unit_id
  FROM candidate
  GROUP BY event_id, rank, way
),
mapped AS (
  SELECT event_id, arg_min(way, rank) AS way, arg_min(unit_id, rank) AS unit_id
  FROM settled
  WHERE unit_id IS NOT NULL
  GROUP BY event_id
),
reference AS (   -- the GNIS place of that name in the mapped town/city
  SELECT ev.event_id, arg_min(ST_Distance(p.g, ev.g), p.feature_id) AS distance_m
  FROM ev
  JOIN mapped m ON m.event_id = ev.event_id
  JOIN place p ON p.k = ev.k AND p.unit_id = m.unit_id
  GROUP BY ev.event_id
)
SELECT ev.event_id, ev.begin_location,
       m.unit_id AS mapped_unit_id, mu.unit_name AS mapped_unit_name, m.way AS match,
       pu.unit_id AS point_unit_id, u2.unit_name AS point_unit_name,
       ev.begin_range_miles,
       round(r.distance_m) AS distance_m,
       m.unit_id = pu.unit_id AS agrees
FROM ev
LEFT JOIN mapped m ON m.event_id = ev.event_id
LEFT JOIN u mu ON mu.unit_id = m.unit_id
LEFT JOIN point_unit pu ON pu.event_id = ev.event_id
LEFT JOIN u u2 ON u2.unit_id = pu.unit_id
LEFT JOIN reference r ON r.event_id = ev.event_id
ORDER BY ev.event_id;
