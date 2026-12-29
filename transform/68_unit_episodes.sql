-- transform/68_unit_episodes.sql
-- WHAT: one row per unit and flood episode (grain key: unit_type, unit_id,
--   episode_id). The units are the towns/cities and one 'aoi' unit for the
--   whole area of interest.
--
-- PURPOSE: the flood episodes under the timeline, with the NFIP claims of
--   each, for a town/city and for the whole AOI.
--
-- SOURCES: lake.storm_flood_events (66), lake.storm_event_units (67),
--   lake.silver_nfip_claims, lake.silver_tiger_counties and
--   lake.tract_unit_weights (60).
--
-- EPISODES: the flood events of one NCEI EPISODE_ID. An episode runs from its
--   first event's begin date to its last event's end date; year is the year it
--   begins. An event with no EPISODE_ID is an episode of its own, with
--   episode_id = -event_id.
--
-- CLAIMS TO EPISODES: an AOI claim (as in transform 62: county from the first
--   5 digits of censusGeoid, else countyCode, among the AOI counties) matches
--   an episode when its date of loss is from 1 day before the episode's start
--   to 2 days after its end. A claim in two windows goes to the nearer episode
--   (days outside the episode, 0 inside), then to the one with more events,
--   then to the earlier one. Each claim goes to at most one episode.
--   WHY -1 / +2 DAYS: a date of loss and a storm report's date are recorded
--   separately; flooding can start the evening before the first report and go
--   on after the last one. Rhode Island, claims since 1996 (2026-12-28):
--     same days only   3,697 claims, $107.9M, none in two windows
--     -1 / +2 days     4,143 claims, $119.2M, 319 in two windows
--     -2 / +7 days     4,241 claims, $120.1M, 1,546 in two windows
--   -1 / +2 takes in most of what a wider window would, and a wider one puts
--   far more claims between two episodes, where the choice is a guess.
--   A MATCH IS BY DATE ONLY: it does not show that the episode caused the
--   claim, and a claim is not matched by place.
--
-- TOWN/CITY ROWS: one for each episode with any event placed in the town/city
--   (transform 67), and one for each episode that has matched claims in the
--   town/city but no event placed there. The dates and year are the whole
--   episode's.
--     With events: setting, event_types, n_events and the placements describe
--       THE EVENTS PLACED THERE.
--     No event recorded here: setting and event_types are the episode's,
--       n_events is 0, and the placement of each setting the episode had is
--       'none'. The claims are real, but no record puts the episode's flooding
--       in this town/city.
--   claims and paid are the town's share of the episode's matched claims,
--   split by lake.tract_unit_weights as in transform 62, so claims can be
--   fractional. A matched claim that cannot be placed in any town/city (no
--   block group, or a tract not in the weights) is in the 'aoi' row only, so
--   town rows plus those claims add up to the 'aoi' rows.
--
-- AOI ROWS: every episode, with all its events and all its matched claims,
--   those not placed in a town/city included. Its placements are the best of
--   the events placed in any town/city.
--
-- COLUMNS:
--   unit_type, unit_id, unit_name   'aoi', 'AOI', 'Area of interest' for the AOI
--   setting           'inland', 'coastal' or 'both'
--   event_types       the event types, sorted
--   inland_placement  how the inland events were placed, the most precise one:
--                     'points', then 'name', then 'zone' (transform 67); null
--                     when there is no inland event, or none was placed;
--                     'none' on a town row with no event recorded there
--   coastal_placement the same for the coastal events ('zone' where coastal
--                     events are zone-based, as in Rhode Island)
--   n_events          events
--   n_uncertain       of those, events marked location uncertain (transform 67)
--   claims            matched claims (every filed claim, also those that paid
--                     nothing); 0 when none
--   paid              dollars paid on them (building, contents and increased
--                     cost of compliance), nominal; 0 when none
--
-- ORDERED SUMS: float sums are sum(x ORDER BY id).
-- Reads lake tables only. Nothing is measured in space, so no measure_crs.
CREATE OR REPLACE TABLE lake.unit_episodes AS
WITH
ev AS (
  SELECT event_id, coalesce(episode_id, -event_id) AS episode_id, event_type, setting,
         begin_date, end_date
  FROM lake.storm_flood_events
),
ep AS (
  SELECT episode_id, min(begin_date) AS start_date, max(end_date) AS end_date, count(*) AS n_events
  FROM ev
  GROUP BY episode_id
),

claim AS (   -- the AOI claims, as in transform 62
  SELECT id, dateOfLoss::DATE AS loss_date,
         left(censusGeoid, 11) AS tract_geoid,
         coalesce(amountPaidOnBuildingClaim, 0) + coalesce(amountPaidOnContentsClaim, 0)
           + coalesce(amountPaidOnIncreasedCostOfComplianceClaim, 0) AS paid
  FROM lake.silver_nfip_claims
  WHERE coalesce(left(censusGeoid, 5), countyCode) IN (SELECT GEOID FROM lake.silver_tiger_counties)
),
matched AS (   -- one episode per claim
  SELECT c.id, c.tract_geoid, c.paid,
         arg_min(ep.episode_id,
                 (greatest(ep.start_date - c.loss_date, c.loss_date - ep.end_date, 0),
                  -ep.n_events, ep.start_date, ep.episode_id)) AS episode_id
  FROM claim c
  JOIN ep ON c.loss_date BETWEEN ep.start_date - 1 AND ep.end_date + 2
  GROUP BY c.id, c.tract_geoid, c.paid
),

-- what happened where: each event once per unit it counts for
here AS (
  SELECT x.unit_type, x.unit_id, x.unit_name, ev.episode_id, ev.event_id, ev.event_type, ev.setting,
         x.method, x.location_uncertain
  FROM lake.storm_event_units x
  JOIN ev ON ev.event_id = x.event_id
  WHERE x.unit_type <> 'aoi'
  UNION ALL
  SELECT 'aoi', 'AOI', 'Area of interest', ev.episode_id, ev.event_id, ev.event_type, ev.setting,
         x.method, coalesce(x.location_uncertain, false)
  FROM ev
  LEFT JOIN lake.storm_event_units x ON x.event_id = ev.event_id AND x.unit_type <> 'aoi'
),
unit_ep AS (
  SELECT unit_type, unit_id, unit_name, episode_id,
         CASE WHEN count(DISTINCT setting) > 1 THEN 'both' ELSE min(setting) END AS setting,
         list_sort(list(DISTINCT event_type)) AS event_types,
         -- 1 points, 2 name, 3 zone
         min(CASE method WHEN 'points' THEN 1 WHEN 'name' THEN 2 WHEN 'zone' THEN 3 END)
           FILTER (setting = 'inland') AS inland_rank,
         min(CASE method WHEN 'points' THEN 1 WHEN 'name' THEN 2 WHEN 'zone' THEN 3 END)
           FILTER (setting = 'coastal') AS coastal_rank,
         count(DISTINCT event_id) AS n_events,
         count(DISTINCT event_id) FILTER (location_uncertain) AS n_uncertain
  FROM here
  GROUP BY unit_type, unit_id, unit_name, episode_id
),

unit_claims AS (
  SELECT w.unit_type, w.unit_id, m.episode_id,
         sum(w.weight ORDER BY m.id) AS claims,
         sum(m.paid * w.weight ORDER BY m.id) AS paid
  FROM matched m
  JOIN lake.tract_unit_weights w ON w.tract_geoid = m.tract_geoid
  GROUP BY w.unit_type, w.unit_id, m.episode_id
  UNION ALL
  SELECT 'aoi', 'AOI', episode_id, count(*)::DOUBLE, sum(paid ORDER BY id)
  FROM matched
  GROUP BY episode_id
)
,
episode_kind AS (   -- what the whole episode was
  SELECT episode_id, setting, event_types, inland_rank, coastal_rank,
         (SELECT count(*) FROM ev WHERE ev.episode_id = unit_ep.episode_id AND ev.setting = 'inland') AS inland_events,
         (SELECT count(*) FROM ev WHERE ev.episode_id = unit_ep.episode_id AND ev.setting = 'coastal') AS coastal_events
  FROM unit_ep
  WHERE unit_type = 'aoi'
),
no_event AS (   -- claims in a town/city, no event placed there
  SELECT c.unit_type, c.unit_id, r.unit_name, c.episode_id, k.setting, k.event_types,
         CASE WHEN k.inland_events > 0 THEN 4 END AS inland_rank,
         CASE WHEN k.coastal_events > 0 THEN 4 END AS coastal_rank,
         0 AS n_events,
         0 AS n_uncertain
  FROM unit_claims c
  JOIN lake.reporting_units r ON r.unit_type = c.unit_type AND r.unit_id = c.unit_id
  JOIN episode_kind k ON k.episode_id = c.episode_id
  WHERE c.claims > 0
    AND NOT EXISTS (SELECT 1 FROM unit_ep e
                    WHERE e.unit_type = c.unit_type AND e.unit_id = c.unit_id AND e.episode_id = c.episode_id)
),
unit_rows AS (
  SELECT * FROM unit_ep
  UNION ALL BY NAME
  SELECT * FROM no_event
)

SELECT u.unit_type, u.unit_id, u.unit_name, u.episode_id,
       ep.start_date, ep.end_date, year(ep.start_date) AS year,
       u.setting, u.event_types,
       ['points', 'name', 'zone', 'none'][u.inland_rank] AS inland_placement,
       ['points', 'name', 'zone', 'none'][u.coastal_rank] AS coastal_placement,
       u.n_events,
       u.n_uncertain,
       coalesce(c.claims, 0) AS claims,
       coalesce(c.paid, 0) AS paid
FROM unit_rows u
JOIN ep ON ep.episode_id = u.episode_id
LEFT JOIN unit_claims c
  ON c.unit_type = u.unit_type AND c.unit_id = u.unit_id AND c.episode_id = u.episode_id
ORDER BY u.unit_type, u.unit_id, ep.start_date, u.episode_id;
