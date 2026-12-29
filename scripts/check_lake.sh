#!/usr/bin/env bash
# check_lake.sh
# ==============
# Is the lake consistent with itself? Grain checks on every table the
# transforms build, and the totals that must agree between buildings,
# exposure, NFIP claims and policies, the town summary and the timeline,
# as the transform headers state them. Read-only: the lake is attached
# READ_ONLY and nothing is written.
#
# Usage (run from the repo root, with duckdb on your PATH):
#   scripts/check_lake.sh
#
# Prints one row per check and exits 1 if any fails. No number here is
# specific to an area: each total is compared with another table.
#
#   got / expected   grain: rows / distinct keys
#                    total: the two totals
#                    rows that differ: how many, against 0
#
# A transform that creates a new table needs a grain line below.

set -euo pipefail
cd "$(dirname "$0")/.."

CATALOG="data/catalog/groundwork.ducklake"
[[ -e "$CATALOG" ]] || { echo "Catalog not found: $CATALOG (build the lake first)" >&2; exit 1; }

PRELUDE="LOAD ducklake; LOAD spatial;
ATTACH 'ducklake:${CATALOG}' AS lake (DATA_PATH 'data/lake/', READ_ONLY);"

PASSED=0
FAILED=0

row() { printf '%-6s | %-52s | %18s | %18s | %s\n' "$1" "$2" "$3" "$4" "$5"; }

# check <kind> <name> <query returning one row: got, expected, ok>
# A query that cannot run (a missing table or column) is a FAIL, with
# DuckDB's message on stderr
check() {
  local out got expected ok
  if out=$(duckdb -noheader -list -separator '|' -c "$PRELUDE $3" | tail -1) && [[ -n "$out" ]]; then
    IFS='|' read -r got expected ok <<< "$out"
  else
    got="query failed"; expected="-"; ok=false
  fi
  if [[ "$ok" == "true" ]]; then
    PASSED=$((PASSED + 1)); row "$1" "$2" "$got" "$expected" PASS
  else
    FAILED=$((FAILED + 1)); row "$1" "$2" "$got" "$expected" FAIL
  fi
}

# Two single values that must be equal (to a cent, for dollar sums)
equal() {
  check total "$1" "SELECT round(a, 2), round(b, 2), coalesce(abs(a - b) < 0.01, false)
    FROM (SELECT ($2)::DOUBLE AS a, ($3)::DOUBLE AS b);"
}

# A query of the rows that break a rule; there must be none
none() {
  check rows "$1" "SELECT count(*), 0, count(*) = 0 FROM ($2);"
}

# Grain: at least one row, no NULL in the key, no key twice
grain() {
  local table="$1" keys="$2" nulls
  nulls="${keys//, / IS NULL OR } IS NULL"
  check grain "$table ($keys)" "SELECT count(*), count(DISTINCT ($keys)),
    count(*) > 0 AND count(*) = count(DISTINCT ($keys)) AND count(*) FILTER (WHERE $nulls) = 0
    FROM lake.$table;"
}
one_row() {
  check grain "$1 (one row)" "SELECT count(*), 1, count(*) = 1 FROM lake.$1;"
}

row kind check got expected result
row ------ ---------------------------------------------------- ------------------ ------------------ ------

# ---- Grain ----
GRAIN="
structures_master|fd_id
huc12_summary|huc12
huc12_occupancy|huc12, flood_band, occ_group
buildings|build_id
structure_points|fd_id
building_points|build_id
aoi_outline|
reporting_units|unit_type, unit_id
tract_unit_weights|tract_geoid, unit_type, unit_id
unit_flood_exposure|unit_type, unit_id, flood_band
unit_nfip_claims|unit_type, unit_id, year_of_loss
unit_nfip_policies|unit_type, unit_id, as_of_date
unit_flood_summary|unit_type, unit_id
unit_timeline|unit_id, year
storm_flood_events|event_id
storm_event_units|event_id, unit_type, unit_id
unit_episodes|unit_type, unit_id, episode_id
storm_name_check|event_id
storm_summary|
flood_gauges|gauge_id
gauge_episode_levels|gauge_id, episode_id
episode_gauge_summary|unit_type, unit_id, episode_id
gauge_notes|
nfip_notes|
outline_notes|
"
while IFS='|' read -r table keys; do
  [[ -n "$table" ]] || continue
  if [[ -n "$keys" ]]; then grain "$table" "$keys"; else one_row "$table"; fi
done <<< "$GRAIN"

# Every table a transform creates has a grain line above
for table in $(cat transform/[0-9]*.sql | grep -v '^[[:space:]]*--' \
    | grep -oiE 'CREATE OR REPLACE TABLE lake\.[a-z0-9_]+' | sed -E 's/.*lake\.//'); do
  [[ "$GRAIN" == *$'\n'"$table|"* ]] || { FAILED=$((FAILED + 1)); row grain "$table: no grain line in this script" - - FAIL; }
done

# ---- Buildings and exposure ----
IN_AOI="IN (SELECT GEOID FROM lake.silver_tiger_counties)"
equal "buildings = USA Structures footprints in the AOI" \
  "SELECT count(*) FROM lake.buildings" \
  "SELECT count(*) FROM lake.silver_usa_structures WHERE FIPS $IN_AOI"

# name | exposure column | the same total from buildings
while IFS='|' read -r name column from_buildings; do
  [[ -n "$name" ]] || continue
  equal "exposure = buildings: $name" \
    "SELECT sum($column) FROM lake.unit_flood_exposure" \
    "SELECT $from_buildings FROM lake.buildings"
done <<'EOF'
buildings|buildings|count(*)
residential buildings|res_buildings|count(*) FILTER (WHERE use_type IN ('Residential', 'Mixed'))
matched buildings|matched_buildings|count(*) FILTER (WHERE matched)
structure value|val_struct|sum(val_struct ORDER BY build_id)
people, night, under 65|pop_night_u65|sum(pop2amu65)
people, night, 65 and over|pop_night_o65|sum(pop2amo65)
people, day, under 65|pop_day_u65|sum(pop2pmu65)
people, day, 65 and over|pop_day_o65|sum(pop2pmo65)
linked NSI points|n_nsi_linked|sum(n_nsi)
EOF
equal "exposure NSI points = structure points" \
  "SELECT sum(n_nsi_points) FROM lake.unit_flood_exposure" \
  "SELECT count(*) FROM lake.structure_points"
none "tract weights that don't sum to 1" \
  "SELECT tract_geoid FROM lake.tract_unit_weights GROUP BY tract_geoid, unit_type HAVING abs(sum(weight) - 1) > 1e-6"
none "HUC12 and band: occupancy groups that don't add to the summary" \
  "WITH o AS (SELECT huc12, flood_band, sum(n_struct) AS n, sum(val_struct ORDER BY occ_group) AS v
              FROM lake.huc12_occupancy GROUP BY ALL),
        s AS (SELECT huc12, 'SFHA' AS flood_band, sfha_n_struct AS n, sfha_val_struct AS v FROM lake.huc12_summary
              UNION ALL SELECT huc12, '0.2 PCT', pct02_n_struct, pct02_val_struct FROM lake.huc12_summary
              UNION ALL SELECT huc12, 'OUTSIDE', out_n_struct, out_val_struct FROM lake.huc12_summary)
   SELECT 1 FROM o FULL JOIN s USING (huc12, flood_band)
   WHERE coalesce(o.n, 0) <> coalesce(s.n, 0) OR abs(coalesce(o.v, 0) - coalesce(s.v, 0)) >= 0.01"

# ---- Exposure and the town summary ----
# summary prefix | the exposure expression it totals
while IFS='|' read -r measure expr; do
  [[ -n "$measure" ]] || continue
  all=""
  case "$measure" in
    buildings) all=buildings_all ;; value) all=value_all ;;
    people) all=people_all ;; people_day) all=people_day_all ;;
  esac
  none "towns where ${measure}_100/_add500/_500 differ from exposure" \
    "WITH e AS (SELECT unit_type, unit_id,
                  coalesce(sum($expr ORDER BY flood_band) FILTER (WHERE flood_band = 'SFHA'), 0) AS b100,
                  coalesce(sum($expr ORDER BY flood_band) FILTER (WHERE flood_band = '0.2 PCT'), 0) AS b02,
                  coalesce(sum($expr ORDER BY flood_band), 0) AS every
                FROM lake.unit_flood_exposure GROUP BY ALL)
     SELECT 1 FROM e LEFT JOIN lake.unit_flood_summary s USING (unit_type, unit_id)
     WHERE s.unit_id IS NULL
        OR coalesce(abs(s.${measure}_100 - e.b100) >= 0.01, true)
        OR coalesce(abs(s.${measure}_add500 - e.b02) >= 0.01, true)
        OR coalesce(abs(s.${measure}_500 - e.b100 - e.b02) >= 0.01, true)
        ${all:+OR coalesce(abs(s.$all - e.every) >= 0.01, true)}"
done <<'EOF'
buildings|buildings
res_buildings|res_buildings
value|val_struct
people|pop_night_u65 + pop_night_o65
people_o65|pop_night_o65
people_day|pop_day_u65 + pop_day_o65
EOF

# ---- NFIP claims ----
PAID="coalesce(amountPaidOnBuildingClaim, 0) + coalesce(amountPaidOnContentsClaim, 0)
      + coalesce(amountPaidOnIncreasedCostOfComplianceClaim, 0)"
AOI_CLAIMS="lake.silver_nfip_claims WHERE coalesce(left(censusGeoid, 5), countyCode) $IN_AOI"
equal "claims by unit = claims in the AOI (silver)" \
  "SELECT sum(claims) FROM lake.unit_nfip_claims" "SELECT count(*) FROM $AOI_CLAIMS"
equal "claims paid by unit = paid in the AOI (silver)" \
  "SELECT sum(paid_total) FROM lake.unit_nfip_claims" "SELECT sum($PAID) FROM $AOI_CLAIMS"
none "units where the summary's claims or paid differ from claims" \
  "WITH f AS (SELECT min(year(as_of_date)) AS since FROM lake.unit_nfip_policies),
        c AS (SELECT unit_type, unit_id, sum(claims) AS n, sum(paid_total ORDER BY year_of_loss) AS paid,
                coalesce(sum(claims) FILTER (WHERE year_of_loss >= since), 0) AS n_since,
                coalesce(sum(paid_total ORDER BY year_of_loss) FILTER (WHERE year_of_loss >= since), 0) AS paid_since
              FROM lake.unit_nfip_claims, f GROUP BY unit_type, unit_id)
   SELECT 1 FROM c FULL JOIN lake.unit_flood_summary s USING (unit_type, unit_id)
   WHERE abs(coalesce(c.n, 0) - coalesce(s.claims_all, 0)) >= 0.01
      OR abs(coalesce(c.paid, 0) - coalesce(s.paid_all, 0)) >= 0.01
      OR abs(coalesce(c.n_since, 0) - coalesce(s.claims_since, 0)) >= 0.01
      OR abs(coalesce(c.paid_since, 0) - coalesce(s.paid_since, 0)) >= 0.01"

# ---- NFIP policies ----
none "dates where policies by unit differ from those in force (silver)" \
  "WITH d AS (SELECT as_of_date, sum(policies ORDER BY unit_type, unit_id) AS n FROM lake.unit_nfip_policies GROUP BY 1),
        p AS (SELECT policyEffectiveDate::DATE AS eff, policyTerminationDate::DATE AS term_end,
                cancellationDateOfFloodPolicy::DATE AS cancelled, policyCount AS n
              FROM lake.silver_nfip_policies WHERE left(censusGeoid, 5) $IN_AOI)
   SELECT d.as_of_date FROM d LEFT JOIN p
     ON p.eff <= d.as_of_date AND p.term_end > d.as_of_date AND (p.cancelled IS NULL OR p.cancelled > d.as_of_date)
   GROUP BY d.as_of_date, d.n HAVING abs(d.n - coalesce(sum(p.n), 0)) >= 0.01"
none "units where the summary's policies differ from policies" \
  "WITH f AS (SELECT min(as_of_date) AS first_date, max(as_of_date) FILTER (WHERE is_reference) AS ref_date
              FROM lake.unit_nfip_policies),
        p AS (SELECT unit_type, unit_id,
                coalesce(sum(policies) FILTER (WHERE as_of_date = first_date), 0) AS at_first,
                coalesce(sum(policies) FILTER (WHERE as_of_date = ref_date), 0) AS at_ref
              FROM lake.unit_nfip_policies, f GROUP BY unit_type, unit_id)
   SELECT 1 FROM p FULL JOIN lake.unit_flood_summary s USING (unit_type, unit_id)
   WHERE abs(coalesce(p.at_first, 0) - coalesce(s.policies_first, 0)) >= 0.01
      OR abs(coalesce(p.at_ref, 0) - coalesce(s.policies_ref, 0)) >= 0.01"

# ---- Timeline against claims and policies ----
TIMELINE_SOURCES="c AS (SELECT unit_id, year_of_loss AS year, sum(claims) AS claims, sum(paid_total ORDER BY unit_type) AS paid
              FROM lake.unit_nfip_claims WHERE unit_type = 'county_subdivision' GROUP BY ALL),
        p AS (SELECT unit_id, year(as_of_date) AS year, sum(policies) AS policies
              FROM lake.unit_nfip_policies WHERE unit_type = 'county_subdivision' GROUP BY ALL)"
none "town years where the timeline differs from claims or policies" \
  "WITH $TIMELINE_SOURCES,
        t AS (SELECT * FROM lake.unit_timeline WHERE unit_id <> 'AOI'),
        keys AS (SELECT unit_id, year FROM t UNION SELECT unit_id, year FROM c UNION SELECT unit_id, year FROM p)
   SELECT 1 FROM keys LEFT JOIN t USING (unit_id, year) LEFT JOIN c USING (unit_id, year) LEFT JOIN p USING (unit_id, year)
   WHERE abs(coalesce(t.claims, 0) - coalesce(c.claims, 0)) >= 0.01
      OR abs(coalesce(t.paid, 0) - coalesce(c.paid, 0)) >= 0.01
      OR abs(coalesce(t.policies, 0) - coalesce(p.policies, 0)) >= 0.01"
for pair in "claims|claims|unit_nfip_claims" "paid|paid_total|unit_nfip_claims" "policies|policies|unit_nfip_policies"; do
  IFS='|' read -r column source_column source <<< "$pair"
  equal "timeline AOI rows = all of $source: $column" \
    "SELECT sum($column) FROM lake.unit_timeline WHERE unit_id = 'AOI'" \
    "SELECT sum($source_column) FROM lake.$source"
done

# ---- Flood episodes ----
# For each episode: town/city rows + its claims not placed in a town/city =
# the area row. A claim's episode is found as in transform 68 (the nearest
# episode with the loss date from 1 day before to 2 days after); change the
# two together. Not placed = no block group, or a tract not in the weights.
for pair in "claims|claims|1" "paid|paid|paid"; do
  IFS='|' read -r column label unplaced_value <<< "$pair"
  none "episodes where towns + not placed differ from the area: $label" \
    "WITH ep AS (SELECT coalesce(episode_id, -event_id) AS episode_id, min(begin_date) AS start_date,
                  max(end_date) AS end_date, count(*) AS n_events
                FROM lake.storm_flood_events GROUP BY 1),
          claim AS (SELECT id, dateOfLoss::DATE AS loss_date, left(censusGeoid, 11) AS tract_geoid, $PAID AS paid
                    FROM $AOI_CLAIMS),
          unplaced AS (SELECT c.id, c.paid,
                  arg_min(ep.episode_id, (greatest(ep.start_date - c.loss_date, c.loss_date - ep.end_date, 0),
                                          -ep.n_events, ep.start_date, ep.episode_id)) AS episode_id
                FROM claim c JOIN ep ON c.loss_date BETWEEN ep.start_date - 1 AND ep.end_date + 2
                WHERE NOT EXISTS (SELECT 1 FROM lake.tract_unit_weights w WHERE w.tract_geoid = c.tract_geoid)
                GROUP BY c.id, c.paid),
          parts AS (SELECT episode_id, sum($column ORDER BY unit_type, unit_id) AS v
                    FROM lake.unit_episodes WHERE unit_type <> 'aoi' GROUP BY 1
                    UNION ALL
                    SELECT episode_id, sum($unplaced_value ORDER BY id) FROM unplaced GROUP BY 1),
          towns AS (SELECT episode_id, sum(v) AS v FROM parts GROUP BY 1),
          area AS (SELECT episode_id, $column AS v FROM lake.unit_episodes WHERE unit_type = 'aoi')
     SELECT episode_id FROM area FULL JOIN towns USING (episode_id)
     WHERE abs(coalesce(area.v, 0) - coalesce(towns.v, 0)) >= 0.01"
done

echo
echo "checks=$((PASSED + FAILED))  passed=$PASSED  failed=$FAILED"
[[ $FAILED -eq 0 ]]
