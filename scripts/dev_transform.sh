#!/usr/bin/env bash
# dev_transform.sh
# =================
# Try a changed transform without touching the real table (the steps of the
# 07-dev-sandbox skill): build it into lake.dev_<name>, compare that with
# lake.<name>, then drop the dev table.
#
# Usage (run from the repo root, with duckdb on your PATH):
#   scripts/dev_transform.sh <transform.sql> [--keep]
#
# <transform.sql> is a transform, or an edited copy of one. Keep an edited
# copy outside transform/: the nightly run executes every transform/NN_*.sql.
# The table name comes from its CREATE OR REPLACE TABLE lake.<name>.
#
#   --keep   leave lake.dev_<name> in place to look at
#
# It reports row counts, columns added, removed or changed in type, the rows
# found on one side only (compared on the columns both tables have, with the
# same type or as text), and a few examples of each.
#
# It refuses to run when lake.<name> does not exist (nothing to compare with),
# when lake.dev_<name> already exists, or when the file would write to the
# lake in any other way. transform.sh and its fingerprints are not touched.
#
# Exits 0 when the comparison ran, whether or not it found differences.

set -euo pipefail

usage() { echo "Usage: $0 <transform.sql> [--keep]" >&2; exit 1; }

FILE=""
KEEP=0
for arg in "$@"; do
  case "$arg" in
    --keep) KEEP=1 ;;
    -*)     usage ;;
    *)      [[ -z "$FILE" ]] || usage; FILE="$arg" ;;
  esac
done
[[ -n "$FILE" ]] || usage
[[ -f "$FILE" ]] || { echo "Not found: $FILE" >&2; exit 1; }
FILE="$(cd "$(dirname "$FILE")" && pwd)/$(basename "$FILE")"
cd "$(dirname "$0")/.."

CATALOG="data/catalog/groundwork.ducklake"
[[ -e "$CATALOG" ]] || { echo "Catalog not found: $CATALOG (build the lake first)" >&2; exit 1; }

PRELUDE="LOAD ducklake; LOAD spatial;
ATTACH 'ducklake:${CATALOG}' AS lake (DATA_PATH 'data/lake/');"

run()   { duckdb -bail -c "$PRELUDE $1"; }
value() { duckdb -bail -noheader -list -c "$PRELUDE $1" | tail -1; }
exists() { value "SELECT count(*) FROM duckdb_tables() WHERE database_name = 'lake' AND table_name = '$1';"; }

# The SQL without its comments
SQL=$(sed 's/--.*//' "$FILE")

OUT=$(grep -oiE 'CREATE OR REPLACE TABLE lake\.[a-z0-9_]+' <<< "$SQL" | head -1 | sed -E 's/.*\.//') || true
[[ -n "$OUT" ]] || { echo "$FILE: no CREATE OR REPLACE TABLE lake.<name> found" >&2; exit 1; }
DEV="dev_$OUT"

# The one statement redirected below must be the only write to the lake
OTHER=$(sed -E "s/CREATE OR REPLACE TABLE lake\.${OUT}([^a-z0-9_]|$)/\1/" <<< "$SQL" |
        grep -iE '(^|;)[[:space:]]*(INSERT|UPDATE|DELETE|DROP|ALTER|TRUNCATE|MERGE|COPY|ATTACH|USE)[[:space:]]|CREATE[^;(]*[[:space:]]lake\.' || true)
if [[ -n "$OTHER" ]]; then
  echo "Refusing to run $FILE: besides creating lake.${OUT} it has:" >&2
  echo "$OTHER" >&2
  exit 1
fi

N=$(exists "$OUT")
if [[ "$N" == 0 ]]; then
  echo "Refusing to run: lake.${OUT} does not exist yet. A new transform has nothing to compare with." >&2
  exit 1
fi
N=$(exists "$DEV")
if [[ "$N" != 0 ]]; then
  echo "Refusing to run: lake.${DEV} already exists (left by --keep?). Look at it, then drop it:" >&2
  echo "  scripts/lake.sh     then: DROP TABLE lake.${DEV};" >&2
  exit 1
fi

# From here lake.dev_<name> is this run's own, so it is dropped on any exit
finish() {
  local status=$?
  if [[ "$KEEP" == 1 ]]; then
    [[ "$(exists "$DEV")" == 0 ]] || echo "Kept lake.${DEV}. Drop it when done: DROP TABLE lake.${DEV};"
  else
    run "DROP TABLE IF EXISTS lake.${DEV};" && echo "Dropped lake.${DEV}."
  fi
  exit "$status"
}
trap finish EXIT

echo "Building lake.${DEV} from $FILE"
run "$(sed -E "s/(CREATE OR REPLACE TABLE lake\.)${OUT}([^a-z0-9_]|$)/\1${DEV}\2/" "$FILE")"

# ── Columns ──────────────────────────────────────────────────────
cols() { echo "(SELECT column_name AS name, data_type AS type, column_index AS i FROM duckdb_columns() WHERE database_name = 'lake' AND table_name = '$1')"; }
BOTH="$(cols "$OUT") r JOIN $(cols "$DEV") d USING (name)"

ADDED=$(value "SELECT coalesce(string_agg(name || ' ' || type, ', ' ORDER BY i), '') FROM $(cols "$DEV") ANTI JOIN $(cols "$OUT") r USING (name);")
REMOVED=$(value "SELECT coalesce(string_agg(name || ' ' || type, ', ' ORDER BY i), '') FROM $(cols "$OUT") ANTI JOIN $(cols "$DEV") d USING (name);")
RETYPED=$(value "SELECT coalesce(string_agg(name || ' ' || r.type || ' -> ' || d.type, ', ' ORDER BY r.i), '') FROM $BOTH WHERE r.type <> d.type;")
# the shared columns in the real table's order, as text where the type changed
SHARED=$(value "SELECT coalesce(string_agg(
    CASE WHEN r.type = d.type THEN '\"' || name || '\"' ELSE '\"' || name || '\"::VARCHAR AS \"' || name || '\"' END,
    ', ' ORDER BY r.i), '') FROM $BOTH;")
REORDERED=$(value "SELECT coalesce(string_agg(name, ',' ORDER BY r.i) <> string_agg(name, ',' ORDER BY d.i), false) FROM $BOTH;")

ROWS_REAL=$(value "SELECT count(*) FROM lake.${OUT};")
ROWS_DEV=$(value "SELECT count(*) FROM lake.${DEV};")

echo
echo "== lake.${OUT} (real) against lake.${DEV}"
echo "rows               real=${ROWS_REAL}  dev=${ROWS_DEV}"
echo "columns added      ${ADDED:-none}"
echo "columns removed    ${REMOVED:-none}"
echo "types changed      ${RETYPED:-none}"
[[ "$REORDERED" != "true" ]] || echo "column order       differs"

# ── Rows ─────────────────────────────────────────────────────────
ONLY_REAL=0
ONLY_DEV=0
if [[ -n "$SHARED" ]]; then
  only() { echo "(SELECT $SHARED FROM lake.$1 EXCEPT ALL SELECT $SHARED FROM lake.$2)"; }
  ONLY_REAL=$(value "SELECT count(*) FROM $(only "$OUT" "$DEV");")
  ONLY_DEV=$(value "SELECT count(*) FROM $(only "$DEV" "$OUT");")
  echo "rows only in real  ${ONLY_REAL}"
  echo "rows only in dev   ${ONLY_DEV}"

  # both sides in the same order, so a changed row tends to line up
  examples() {
    echo
    echo "-- examples only in $1 (up to 3, values cut at 60 characters)"
    duckdb -bail -line -c "$PRELUDE SELECT left(COLUMNS(*)::VARCHAR, 60) FROM (SELECT * FROM $2 ORDER BY ALL LIMIT 3);"
  }
  [[ "$ONLY_REAL" == 0 ]] || examples real "$(only "$OUT" "$DEV")"
  [[ "$ONLY_DEV" == 0 ]]  || examples dev  "$(only "$DEV" "$OUT")"
else
  echo "rows               not compared: the tables share no column"
fi

echo
if [[ -z "$ADDED$REMOVED$RETYPED" && "$REORDERED" != "true" && "$ROWS_REAL" == "$ROWS_DEV" &&
      "$ONLY_REAL" == 0 && "$ONLY_DEV" == 0 && -n "$SHARED" ]]; then
  echo "RESULT: no differences"
else
  echo "RESULT: differences found"
  echo "If your edit does not explain them, the inputs may be newer than lake.${OUT}:"
  echo "run the unedited transform through this script to tell the two apart."
fi
