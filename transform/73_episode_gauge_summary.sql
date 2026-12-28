-- transform/73_episode_gauge_summary.sql
-- WHAT: one row per area and flood episode (grain key: unit_type, unit_id,
--   episode_id). The areas are the 'aoi' unit and each town/city that has a
--   gauge in lake.flood_gauges; each has a row for every episode.
--
-- PURPOSE: the gauge lines of the timeline, for example "River gauges: major at
--   6 of 9".
--
-- SOURCES: lake.gauge_episode_levels (72), lake.flood_gauges (71),
--   lake.reporting_units (59) and lake.storm_flood_events (66), for the year.
--
-- CATEGORIES ARE AT THE GAUGES, not across the town/city or the AOI. A
--   town/city row describes only the gauges assigned to it (flood_gauges.
--   unit_id); a gauge with no town/city counts in the 'aoi' rows only.
--
-- THE COUNTS, separately for river and tide gauges (river_, tide_)
--   top_category   the highest category reached at any of the area's gauges of
--                  that type: major, moderate, minor, below minor. A minimum
--                  ("minor or higher") counts as that category. 'no record'
--                  where the area has such gauges but none has a record; empty
--                  where it has no gauge of the type
--   n_at_top       the gauges at top_category; empty without a record
--   n_with_record  the gauges with a result for the episode
--   n_total        the area's gauges of that type, with a record or not
--   n_minor_only   of n_total, those whose highest defined category is minor:
--                  they can never count towards moderate or major
--   "major at 6 of 9" is top_category, n_at_top, n_with_record. The gauges
--   without a record are n_total - n_with_record.
--
-- YEAR: the year the episode starts, as in transform 68.

CREATE OR REPLACE TABLE lake.episode_gauge_summary AS
WITH
member AS (   -- which gauges each area holds
  SELECT 'aoi' AS unit_type, 'AOI' AS unit_id, 'Area of interest' AS unit_name,
         gauge_id, gauge_type, top_category AS gauge_top
  FROM lake.flood_gauges
  UNION ALL
  SELECT u.unit_type, u.unit_id, u.unit_name, g.gauge_id, g.gauge_type, g.top_category
  FROM lake.flood_gauges g
  JOIN lake.reporting_units u ON u.unit_id = g.unit_id
),
ep AS (
  SELECT coalesce(episode_id, -event_id) AS episode_id, year(min(begin_date)) AS year
  FROM lake.storm_flood_events
  GROUP BY 1
),
level AS (    -- 0 below minor, 1 minor, 2 moderate, 3 major; empty: no record
  SELECT m.*, l.episode_id,
         list_position(['below minor', 'minor', 'moderate', 'major'], l.category) - 1 AS rank
  FROM member m
  JOIN lake.gauge_episode_levels l ON l.gauge_id = m.gauge_id
),
highest AS (
  SELECT *, max(rank) OVER (PARTITION BY unit_type, unit_id, episode_id, gauge_type) AS top_rank
  FROM level
),
by_type AS (
  SELECT unit_type, unit_id, episode_id, gauge_type,
         coalesce(['below minor', 'minor', 'moderate', 'major'][any_value(top_rank) + 1],
                  'no record') AS top_category,
         CASE WHEN any_value(top_rank) IS NOT NULL THEN count(*) FILTER (rank = top_rank) END AS n_at_top,
         count(rank) AS n_with_record,
         count(*) AS n_total,
         count(*) FILTER (gauge_top = 'minor') AS n_minor_only
  FROM highest
  GROUP BY unit_type, unit_id, episode_id, gauge_type
),
area AS (
  SELECT DISTINCT unit_type, unit_id, unit_name FROM member
)
SELECT a.unit_type, a.unit_id, a.unit_name, ep.episode_id, ep.year,
       r.top_category AS river_top_category,
       r.n_at_top AS river_n_at_top,
       coalesce(r.n_with_record, 0) AS river_n_with_record,
       coalesce(r.n_total, 0) AS river_n_total,
       coalesce(r.n_minor_only, 0) AS river_n_minor_only,
       t.top_category AS tide_top_category,
       t.n_at_top AS tide_n_at_top,
       coalesce(t.n_with_record, 0) AS tide_n_with_record,
       coalesce(t.n_total, 0) AS tide_n_total,
       coalesce(t.n_minor_only, 0) AS tide_n_minor_only
FROM area a
CROSS JOIN ep
LEFT JOIN by_type r ON r.unit_type = a.unit_type AND r.unit_id = a.unit_id
                   AND r.episode_id = ep.episode_id AND r.gauge_type = 'river'
LEFT JOIN by_type t ON t.unit_type = a.unit_type AND t.unit_id = a.unit_id
                   AND t.episode_id = ep.episode_id AND t.gauge_type = 'tide'
ORDER BY a.unit_type, a.unit_id, ep.episode_id;
