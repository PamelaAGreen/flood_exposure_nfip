-- transform/72_gauge_episode_levels.sql
-- WHAT: one row per gauge and flood episode (grain key: gauge_id, episode_id):
--   the flood category the gauge reached around the episode. Every gauge of
--   lake.flood_gauges has a row for every episode, 'no record' included.
--
-- SOURCES: lake.flood_gauges (71), lake.storm_flood_events (66),
--   lake.silver_storm_events_details (the time zone of the event dates),
--   lake.silver_usgs_episode_levels (configs/27), lake.silver_noaa_episode_levels
--   (configs/29), lake.silver_usgs_peaks (configs/26) and
--   lake.silver_nws_gauges (configs/25, the historic crests).
--
-- EPISODE: as in transform 68, coalesce(episode_id, -event_id), from its first
--   event's begin date to its last one's end date.
--
-- LOCAL DATES: readings and crest times are UTC. Storm Events dates are local
--   standard time (CZ_TIMEZONE, for example EST-5), so the same offset is used
--   all year, taken from the AOI's flood events (the most common one, where an
--   AOI spans two zones).
--
-- WINDOW: from 1 day before the episode's start to 3 days after its end, cut
--   short where the next episode's window begins (1 day before it starts).
--   An episode's own days are never cut: they stay in its window even where the
--   next window has begun, and the next window then starts the day after them.
--   Episodes that overlap each other both keep the shared days.
--
-- LEVELS IN THE WINDOW
--   readings  river: USGS 15-minute gage height; tide: NOAA water level, MLLW
--   peak      river: USGS annual peak gage height (00065) with a known day, on
--             the gauge's current datum (not DIFFDATUM)
--   crest     NWS historic crest at the gauge's NWS point, not marked old datum.
--             A time of exactly 00:00:00 UTC is a date, not a time. A timed
--             crest is left out where the gauge has readings within 1 hour of
--             it and all are more than 0.5 ft below it: its own readings
--             contradict it.
--
-- THE ORDER OF RULES
--   1. The highest of the readings, peaks and crests in the window, compared
--      with the gauge's minor, moderate and major levels.
--   2. Exact where the readings are complete (they cover at least 90% of the
--      window AND have no gap of more than 2 hours anywhere in it, its start
--      and end included), or a dated peak or crest decides it (reaches the
--      same category). A gap can hide the peak even where coverage is high.
--   3. Incomplete readings, highest reaching a category: that category as a
--      minimum, at_least true ("minor or higher"). The map shows "major or
--      higher" as "major".
--   4. Otherwise (no readings, or incomplete ones below minor, and no dated
--      peak or crest): for a river gauge, below minor if the peak of every water
--      year the window touches was below minor; else no record. Never a guess.
--      A year's peak is not usable if it is on a different datum, or marked as
--      not the highest gage height (NOTMAXGH, GREATERTHAN). A day unknown does
--      not matter here. Tide gauges have no peak fallback.
--
-- COVERAGE: the share of the window's hours that hold at least one reading with
--   a value. So a few missing hours leave a window above 90%.
--
-- COLUMNS
--   category     major, moderate, minor, below minor, no record
--   at_least     true: the category is a minimum
--   source       readings, peak, crest, year peak; empty for no record
--   max_ft       the highest level in the window; empty for year peak and no
--                record. max_at: its local time (a peak or dated crest: the day)
--   provisional  the result rests on readings and some in the window are
--                provisional or preliminary

SELECT error('No numeric time zone (CZ_TIMEZONE) on the flood events: local dates cannot be set')
WHERE NOT EXISTS (
  SELECT 1 FROM lake.silver_storm_events_details d
  JOIN lake.storm_flood_events e ON e.event_id = d.EVENT_ID
  WHERE regexp_matches(d.CZ_TIMEZONE, '[+-]\d+$'));

CREATE OR REPLACE TABLE lake.gauge_episode_levels AS
WITH
tz AS (       -- hours from UTC of the Storm Events dates
  SELECT to_hours(mode(TRY_CAST(regexp_extract(d.CZ_TIMEZONE, '[+-]\d+$') AS INTEGER))) AS utc_offset
  FROM lake.silver_storm_events_details d
  JOIN lake.storm_flood_events e ON e.event_id = d.EVENT_ID
),
ep AS (
  SELECT coalesce(episode_id, -event_id) AS episode_id,
         min(begin_date) AS start_date, max(end_date) AS end_date
  FROM lake.storm_flood_events
  GROUP BY 1
),
neighbour AS (
  SELECT *,
         max(end_date) OVER (ORDER BY start_date, end_date, episode_id
                             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING) AS previous_end,
         lead(start_date) OVER (ORDER BY start_date, end_date, episode_id) AS next_start
  FROM ep
),
win AS (      -- greatest and least skip nulls: the first and last episodes
  SELECT episode_id,
         greatest(start_date - 1, least(previous_end + 1, start_date)) AS window_start,
         greatest(end_date, least(end_date + 3, next_start - 2)) AS window_end
  FROM neighbour
),
slot AS (
  SELECT g.gauge_id, g.gauge_type, g.nws_lid, g.usgs_site,
         g.minor_ft, g.moderate_ft, g.major_ft,
         w.episode_id, w.window_start, w.window_end
  FROM lake.flood_gauges g, win w
),

reading AS (  -- one series per gauge, times in UTC
  SELECT g.gauge_id, l.time AT TIME ZONE 'UTC' AS utc, l.value AS ft,
         l.approval_status = 'Provisional' AS provisional
  FROM lake.flood_gauges g
  JOIN lake.silver_usgs_episode_levels l ON l.monitoring_location_id = 'USGS-' || g.usgs_site
  WHERE g.gauge_type = 'river' AND l.value IS NOT NULL
  UNION ALL
  SELECT g.gauge_id, l.t, l.v, l.verification = 'preliminary'
  FROM lake.flood_gauges g
  JOIN lake.silver_noaa_episode_levels l ON l.station_id = g.noaa_station
  WHERE g.gauge_type = 'tide' AND l.v IS NOT NULL
),
in_readings AS (   -- each window's readings, with the time of the one before
  SELECT s.gauge_id, s.episode_id, s.window_start, s.window_end, r.ft, r.utc, r.provisional,
         r.utc + tz.utc_offset AS local,
         lag(r.utc + tz.utc_offset) OVER (PARTITION BY s.gauge_id, s.episode_id ORDER BY r.utc) AS previous
  FROM slot s
  CROSS JOIN tz
  JOIN reading r ON r.gauge_id = s.gauge_id
    AND r.utc + tz.utc_offset >= s.window_start
    AND r.utc + tz.utc_offset < s.window_end + 1
),
readings AS (
  SELECT gauge_id, episode_id,
         max(ft) AS ft,
         arg_max(local, (ft, utc)) AS at,
         count(DISTINCT date_trunc('hour', utc))
           / (24.0 * (any_value(window_end) - any_value(window_start) + 1)) AS coverage,
         greatest(max(epoch(local) - epoch(previous)),                                   -- between readings
                  min(epoch(local)) - epoch(any_value(window_start)::TIMESTAMP),         -- at the start
                  epoch((any_value(window_end) + 1)::TIMESTAMP) - max(epoch(local))      -- at the end
                 ) / 3600 AS gap_hours,
         bool_or(provisional) AS provisional
  FROM in_readings
  GROUP BY gauge_id, episode_id
),

crest_listed AS (
  SELECT g.gauge_id,
         (c.crest->>'stage')::DOUBLE AS ft,
         (c.crest->>'occurredTime')[:19]::TIMESTAMP AS utc,
         (c.crest->>'occurredTime') LIKE '%T00:00:00Z' AS date_only
  FROM lake.flood_gauges g
  JOIN lake.silver_nws_gauges p ON p.lid = g.nws_lid,
       unnest(from_json(p.flood::JSON->'crests'->'historic', '["JSON"]')) c(crest)
  WHERE (c.crest->>'olddatum')::BOOLEAN IS NOT TRUE
    AND (c.crest->>'stage')::DOUBLE <> -9999
),
contradicted AS (
  SELECT c.gauge_id, c.utc, c.ft
  FROM crest_listed c
  JOIN reading r ON r.gauge_id = c.gauge_id
    AND r.utc BETWEEN c.utc - INTERVAL 1 HOUR AND c.utc + INTERVAL 1 HOUR
  WHERE NOT c.date_only
  GROUP BY c.gauge_id, c.utc, c.ft
  HAVING max(r.ft) < c.ft - 0.5
),
dated AS (    -- peaks and crests on their local day
  SELECT c.gauge_id, 'crest' AS source, c.ft,
         CASE WHEN c.date_only THEN c.utc ELSE c.utc + tz.utc_offset END AS at
  FROM crest_listed c
  CROSS JOIN tz
  ANTI JOIN contradicted x ON x.gauge_id = c.gauge_id AND x.utc = c.utc AND x.ft = c.ft
  UNION ALL
  SELECT g.gauge_id, 'peak', k.value, k.time::TIMESTAMP
  FROM lake.flood_gauges g
  JOIN lake.silver_usgs_peaks k ON k.monitoring_location_id = 'USGS-' || g.usgs_site
  WHERE k.parameter_code = '00065' AND k.day IS NOT NULL
    AND coalesce(k.qualifier, '') NOT LIKE '%DIFFDATUM%'
),
in_window AS (
  SELECT s.gauge_id, s.episode_id,
         max(d.ft) AS ft,
         arg_max(d.source, (d.ft, d.source, d.at)) AS source,   -- a peak before a crest
         arg_max(d.at, (d.ft, d.source, d.at)) AS at
  FROM slot s
  JOIN dated d ON d.gauge_id = s.gauge_id
    AND d.at >= s.window_start AND d.at < s.window_end + 1
  GROUP BY s.gauge_id, s.episode_id
),

year_peak AS (   -- per river gauge and water year; null where not usable
  SELECT g.gauge_id, k.water_year,
         CASE WHEN arg_max(coalesce(k.qualifier, ''), k.value) SIMILAR TO '.*(NOTMAXGH|GREATERTHAN).*'
              THEN NULL ELSE max(k.value) END AS ft
  FROM lake.flood_gauges g
  JOIN lake.silver_usgs_peaks k ON k.monitoring_location_id = 'USGS-' || g.usgs_site
  WHERE k.parameter_code = '00065' AND coalesce(k.qualifier, '') NOT LIKE '%DIFFDATUM%'
  GROUP BY g.gauge_id, k.water_year
),
slot_year AS (   -- the water years (October to September) a window touches
  SELECT gauge_id, episode_id, minor_ft,
         unnest(range(year(window_start + INTERVAL 3 MONTH),
                      year(window_end + INTERVAL 3 MONTH) + 1)) AS water_year
  FROM slot
),
quiet_year AS (  -- every water year of the window has a usable peak below minor
  SELECT s.gauge_id, s.episode_id
  FROM slot_year s
  LEFT JOIN year_peak y ON y.gauge_id = s.gauge_id AND y.water_year = s.water_year
  GROUP BY s.gauge_id, s.episode_id
  HAVING bool_and(coalesce(y.ft < s.minor_ft, false))
),

highest AS (
  SELECT s.*,
         greatest(r.ft, d.ft) AS max_ft,
         CASE WHEN r.ft >= d.ft OR d.ft IS NULL THEN r.at ELSE d.at END AS max_at,
         CASE WHEN r.ft >= d.ft OR d.ft IS NULL THEN CASE WHEN r.ft IS NOT NULL THEN 'readings' END
              ELSE d.source END AS max_source,
         d.ft AS dated_ft,
         coalesce(r.coverage, 0) AS coverage,
         coalesce(r.coverage >= 0.9 AND r.gap_hours <= 2, false) AS complete,
         coalesce(r.provisional, false) AS provisional,
         q.gauge_id IS NOT NULL AS quiet_year
  FROM slot s
  LEFT JOIN readings r USING (gauge_id, episode_id)
  LEFT JOIN in_window d USING (gauge_id, episode_id)
  LEFT JOIN quiet_year q USING (gauge_id, episode_id)
),
ranked AS (      -- 0 below minor, 1 minor, 2 moderate, 3 major
  SELECT *,
         CASE WHEN max_ft >= major_ft THEN 3 WHEN max_ft >= moderate_ft THEN 2
              WHEN max_ft >= minor_ft THEN 1 ELSE 0 END AS rank,
         CASE WHEN dated_ft >= major_ft THEN 3 WHEN dated_ft >= moderate_ft THEN 2
              WHEN dated_ft >= minor_ft THEN 1 WHEN dated_ft IS NOT NULL THEN 0 END AS dated_rank
  FROM highest
),
decided AS (
  SELECT *,
         CASE WHEN max_ft IS NOT NULL
                   AND (complete OR coalesce(dated_rank = rank, false)) THEN 'exact'
              WHEN rank > 0 THEN 'at least'
              WHEN gauge_type = 'river' AND quiet_year THEN 'year peak'
              ELSE 'no record' END AS outcome
  FROM ranked
)
SELECT gauge_id, gauge_type, episode_id, window_start, window_end,
       CASE WHEN outcome IN ('exact', 'at least') THEN max_ft END AS max_ft,
       CASE WHEN outcome IN ('exact', 'at least') THEN max_at END AS max_at,
       CASE WHEN outcome = 'no record' THEN 'no record'
            WHEN outcome = 'year peak' THEN 'below minor'
            ELSE ['below minor', 'minor', 'moderate', 'major'][rank + 1] END AS category,
       outcome = 'at least' AS at_least,
       CASE outcome WHEN 'year peak' THEN 'year peak' WHEN 'no record' THEN NULL ELSE max_source END AS source,
       round(coverage, 3) AS coverage,
       outcome IN ('exact', 'at least') AND max_source = 'readings' AND provisional AS provisional
FROM decided
ORDER BY episode_id, gauge_type, gauge_id;
