-- transform/74_gauge_notes.sql
-- WHAT: one row for the whole AOI (no key): the gauge figures that the map's
--   "?" and About quote, so none is typed there.
--
-- SOURCES: lake.gauge_episode_levels (72), lake.flood_gauges (71),
--   lake.storm_flood_events (66), lake.silver_usgs_episode_levels (configs/27)
--   and lake.silver_noaa_episode_levels (configs/29).
--
-- COLUMNS
--   nos_date      the start of the episode where NOAA's National Ocean Service
--                 (NOS) thresholds rate a tide gauge higher than the NWS ones
--                 do. Compared at the tide gauges that have both, the highest
--                 category at any of them, on each set. Of the episodes where
--                 NOS is higher: the highest NOS category, then the highest NWS
--                 one, then the highest water (feet above a gauge's NOS minor
--                 level). Empty where none is higher
--   nos_category, nws_category   what each set calls that episode
--   sparse_place  the town/city (or the gauge's name) of the gauge with the
--                 most episodes without a record
--   sparse_readings_from   the year that gauge's readings begin

CREATE OR REPLACE TABLE lake.gauge_notes AS
WITH
tide AS (    -- per episode, the highest rank on each set: 0 below minor ... 3 major
  SELECT l.episode_id,
         max(list_position(['below minor', 'minor', 'moderate', 'major'], l.category) - 1) AS nws_rank,
         max(CASE WHEN l.max_ft >= g.nos_major_ft THEN 3 WHEN l.max_ft >= g.nos_moderate_ft THEN 2
                  WHEN l.max_ft >= g.nos_minor_ft THEN 1 ELSE 0 END) AS nos_rank,
         max(l.max_ft - g.nos_minor_ft) AS above_minor_ft
  FROM lake.gauge_episode_levels l
  JOIN lake.flood_gauges g ON g.gauge_id = l.gauge_id
  WHERE g.gauge_type = 'tide' AND g.nos_minor_ft IS NOT NULL AND l.category <> 'no record'
  GROUP BY l.episode_id
),
ep AS (
  SELECT coalesce(episode_id, -event_id) AS episode_id, min(begin_date) AS start_date
  FROM lake.storm_flood_events
  GROUP BY 1
),
higher AS (
  SELECT ep.start_date AS nos_date,
         ['below minor', 'minor', 'moderate', 'major'][t.nos_rank + 1] AS nos_category,
         ['below minor', 'minor', 'moderate', 'major'][t.nws_rank + 1] AS nws_category
  FROM tide t
  JOIN ep USING (episode_id)
  WHERE t.nos_rank > t.nws_rank
  ORDER BY t.nos_rank DESC, t.nws_rank DESC, t.above_minor_ft DESC, ep.start_date DESC
  LIMIT 1
),
first_reading AS (
  SELECT g.gauge_id, year(min(l.time)) AS year
  FROM lake.flood_gauges g
  JOIN lake.silver_usgs_episode_levels l ON l.monitoring_location_id = 'USGS-' || g.usgs_site
  GROUP BY g.gauge_id
  UNION ALL
  SELECT g.gauge_id, year(min(l.t))
  FROM lake.flood_gauges g
  JOIN lake.silver_noaa_episode_levels l ON l.station_id = g.noaa_station
  GROUP BY g.gauge_id
),
sparse AS (
  SELECT coalesce(g.unit_name, g.name) AS sparse_place, f.year AS sparse_readings_from
  FROM lake.gauge_episode_levels l
  JOIN lake.flood_gauges g ON g.gauge_id = l.gauge_id
  JOIN first_reading f ON f.gauge_id = l.gauge_id
  WHERE l.category = 'no record'
  GROUP BY g.gauge_id, g.unit_name, g.name, f.year
  ORDER BY count(*) DESC, g.gauge_id
  LIMIT 1
)
SELECT h.nos_date, h.nos_category, h.nws_category, s.sparse_place, s.sparse_readings_from
FROM (SELECT 1) one
LEFT JOIN higher h ON true
LEFT JOIN sparse s ON true;
