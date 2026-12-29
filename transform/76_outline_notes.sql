-- transform/76_outline_notes.sql
-- WHAT: one row for the whole AOI (no key): how recent the imagery behind the
--   building outlines is, which the map's About quotes, so it is not typed
--   there.
--
-- SOURCES: lake.silver_usa_structures (configs/16, the state's footprints) and
--   lake.silver_tiger_counties (the AOI counties; the same filter as
--   transform 40).
--
-- COLUMNS
--   footprints    footprints in the AOI
--   newest_year   the latest year of IMAGE_DATE (read in UTC); null when no
--                 footprint has a date
--   newest_pct    footprints from that year as a percentage of all of them;
--                 one with no date counts in the total
--
-- Reads lake tables only. Nothing is measured in space, so no measure_crs.
CREATE OR REPLACE TABLE lake.outline_notes AS
WITH f AS (
  SELECT year(IMAGE_DATE AT TIME ZONE 'UTC') AS image_year
  FROM lake.silver_usa_structures
  WHERE FIPS IN (SELECT GEOID FROM lake.silver_tiger_counties)
),
n AS (
  SELECT max(image_year) AS newest_year FROM f
)
SELECT count(*) AS footprints,
       any_value(n.newest_year) AS newest_year,
       100.0 * count(*) FILTER (WHERE f.image_year = n.newest_year) / nullif(count(*), 0) AS newest_pct
FROM f, n;
