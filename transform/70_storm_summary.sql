-- transform/70_storm_summary.sql
-- WHAT: one row for the whole AOI (no key): the figures about the Storm Events
--   records that the map's text quotes, so none is typed there.
--
-- SOURCES: lake.storm_flood_events (66), lake.storm_name_check (69) and
--   lake.unit_nfip_claims (62, the AOI's claims, those in no town included).
--
-- COLUMNS:
--   flood_events          events of transform 66
--   damage_missing        those with no damage figure: DAMAGE_PROPERTY empty
--                         or zero
--   damage_missing_pct    damage_missing as a percentage of flood_events
--   damage_zero_from      the first year from which every flood event's damage
--                         is a recorded zero (an empty figure is not a zero),
--                         by the year the event begins; null when the latest
--                         year has an event with another figure or none
--   claims_paid_since_zero  whether any NFIP claim of the AOI with a loss in
--                         damage_zero_from or later was paid more than $0; null
--                         when damage_zero_from is null
--   name_compared         events of transform 69 with agrees known
--   name_agree_pct        percentage of them that agree
--   name_near_compared    the same, begin point within half a mile of the named
--                         place (BEGIN_RANGE <= 0.5)
--   name_near_agree_pct   percentage of them that agree
--   A percentage is null when there is nothing to compare.
--
-- Reads lake tables only. Nothing is measured in space, so no measure_crs.
CREATE OR REPLACE TABLE lake.storm_summary AS
WITH d AS (
  SELECT count(*) AS flood_events,
         count(*) FILTER (coalesce(property_damage_usd, 0) = 0) AS damage_missing
  FROM lake.storm_flood_events
),
z AS (   -- the years after the last one with anything but a recorded zero
  SELECT min(year(begin_date)) AS damage_zero_from
  FROM lake.storm_flood_events
  WHERE year(begin_date) > coalesce(
    (SELECT max(year(begin_date)) FROM lake.storm_flood_events
     WHERE property_damage_usd IS DISTINCT FROM 0), 0)
),
p AS (
  SELECT CASE WHEN z.damage_zero_from IS NOT NULL THEN EXISTS (
           SELECT 1 FROM lake.unit_nfip_claims c
           WHERE c.year_of_loss >= z.damage_zero_from AND c.paid_total > 0) END AS claims_paid_since_zero
  FROM z
),
n AS (
  SELECT count(agrees) AS name_compared,
         count(*) FILTER (agrees) AS agree,
         count(agrees) FILTER (begin_range_miles <= 0.5) AS name_near_compared,
         count(*) FILTER (agrees AND begin_range_miles <= 0.5) AS near_agree
  FROM lake.storm_name_check
)
SELECT flood_events, damage_missing,
       100.0 * damage_missing / nullif(flood_events, 0) AS damage_missing_pct,
       damage_zero_from,
       claims_paid_since_zero,
       name_compared,
       100.0 * agree / nullif(name_compared, 0) AS name_agree_pct,
       name_near_compared,
       100.0 * near_agree / nullif(name_near_compared, 0) AS name_near_agree_pct
FROM d CROSS JOIN z CROSS JOIN p CROSS JOIN n;
