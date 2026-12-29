-- transform/75_nfip_notes.sql
-- WHAT: one row for the whole AOI (no key): the share of flood claims that is
--   in no total, which the map's About quotes, so it is not typed there.
--
-- SOURCES: lake.silver_nfip_claims (configs/19, the state's claims) and
--   lake.silver_tiger_counties (the AOI counties).
--
-- IN NO TOTAL: as in transform 62, a claim's county is the first 5 digits of
--   censusGeoid, else countyCode. A claim with no county at all, or a county
--   outside the AOI, is in no row of transform 62.
--
-- COLUMNS
--   claims_all              claims in silver
--   claims_in_no_total      those in no total
--   claims_in_no_total_pct  the second as a percentage of the first; null when
--                           there are no claims
--
-- Reads lake tables only. Nothing is measured in space, so no measure_crs.
CREATE OR REPLACE TABLE lake.nfip_notes AS
WITH c AS (
  SELECT coalesce(left(censusGeoid, 5), countyCode) AS county_fips
  FROM lake.silver_nfip_claims
),
n AS (
  SELECT count(*) AS claims_all,
         count(*) FILTER (WHERE county_fips IS NULL
           OR county_fips NOT IN (SELECT GEOID FROM lake.silver_tiger_counties)) AS claims_in_no_total
  FROM c
)
SELECT claims_all, claims_in_no_total,
       100.0 * claims_in_no_total / nullif(claims_all, 0) AS claims_in_no_total_pct
FROM n;
