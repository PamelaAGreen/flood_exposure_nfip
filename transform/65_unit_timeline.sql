-- transform/65_unit_timeline.sql
-- WHAT: one row per unit and year (grain key: unit_id, year): NFIP claims,
--   dollars paid and policies in force by year, for each town and for the
--   whole area of interest.
--
-- PURPOSE: the timeline strip under the map. It joins nothing new: it lays
--   transforms 62 (claims) and 63 (policies) on one calendar, so the map draws
--   the rows as they are and computes no total.
--
-- UNITS: unit_id is the GEOID of a town (lake.reporting_units, unit_type
--   'county_subdivision'), or 'AOI' for the whole area. The AOI rows are the
--   sums of ALL rows of 62 and 63, the county not-assigned rows included, so
--   they are more than the sum of the towns by exactly what could not be
--   placed in a town. The not-assigned rows have no rows of their own here.
--
-- YEARS: every year from the first year of loss to the later of the last year
--   of loss and the reference year of the policies, computed from the data.
--   Every unit has a row for every year.
--
-- COLUMNS:
--   unit_id   town GEOID, or 'AOI'
--   year      year of loss (claims) and year of the policy date (policies)
--   claims    claims in the year (weighted by transform 60, so a town's can be
--             fractional); 0 when there are none. Includes claims that paid
--             nothing.
--   paid      dollars paid on them, as paid, not adjusted for inflation; 0
--             when there are none
--   policies  policies in force on 31 December of the year, or, for the
--             reference year, on the reference date (transform 63); 0 when
--             there are none. NULL before the first year of the policy series
--             (and after the reference year): not available, not zero.
--
-- ORDERED SUMS: every float sum is sum(x ORDER BY ...) in a fixed order, so a
--   rerun gives the same last digits.
--
-- Reads lake tables only. Nothing is measured in space, so no measure_crs.
CREATE OR REPLACE TABLE lake.unit_timeline AS
WITH
claims AS (   -- one row per town and year, and one per year for the AOI
  SELECT unit_id, year_of_loss AS year, claims, paid_total AS paid
  FROM lake.unit_nfip_claims
  WHERE unit_type = 'county_subdivision'
  UNION ALL
  SELECT 'AOI', year_of_loss,
         sum(claims ORDER BY unit_type, unit_id),
         sum(paid_total ORDER BY unit_type, unit_id)
  FROM lake.unit_nfip_claims
  GROUP BY year_of_loss
),
policies AS (   -- the year-end dates and the reference date: one date per year
  SELECT unit_id, year(as_of_date) AS year, policies
  FROM lake.unit_nfip_policies
  WHERE unit_type = 'county_subdivision'
  UNION ALL
  SELECT 'AOI', year(as_of_date), sum(policies ORDER BY unit_type, unit_id)
  FROM lake.unit_nfip_policies
  GROUP BY as_of_date
),
span AS (
  SELECT (SELECT min(year) FROM claims) AS first_year,
         greatest((SELECT max(year) FROM claims), (SELECT max(year) FROM policies)) AS last_year,
         (SELECT min(year) FROM policies) AS first_policy_year,
         (SELECT max(year) FROM policies) AS last_policy_year
),
units AS (
  SELECT unit_id FROM lake.reporting_units WHERE unit_type = 'county_subdivision'
  UNION ALL
  SELECT 'AOI'
),
grid AS (
  SELECT u.unit_id, r.year
  FROM units u, span s, range(s.first_year, s.last_year + 1) r(year)
)
SELECT g.unit_id, g.year,
       coalesce(c.claims, 0) AS claims,
       coalesce(c.paid, 0) AS paid,
       CASE WHEN g.year BETWEEN s.first_policy_year AND s.last_policy_year
            THEN coalesce(p.policies, 0) END AS policies
FROM grid g
CROSS JOIN span s
LEFT JOIN claims c ON c.unit_id = g.unit_id AND c.year = g.year
LEFT JOIN policies p ON p.unit_id = g.unit_id AND p.year = g.year
ORDER BY g.unit_id, g.year;
