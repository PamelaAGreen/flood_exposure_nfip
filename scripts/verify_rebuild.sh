#!/usr/bin/env bash
# verify_rebuild.sh
# ==================
# Does everything after bronze come out the same when built again? Clones
# the repo into a scratch folder, copies the bronze files in, builds with
# build_all.sh --resume (nothing is downloaded), and compares the result
# with this repo's lake and web/data.
#
# Usage (run from the repo root, with the project environment active):
#   scripts/verify_rebuild.sh [--keep]
#
#   --keep   leave the scratch copy in place (it is deleted otherwise,
#            whatever the result)
#
# Compared:
#   lake tables  the same tables, columns and types; row counts; rows found
#                on one side only, both directions
#   web files    the same files, byte for byte. Where bytes differ, the
#                detail says whether the content still matches (JSON rows,
#                decoded tile features); it counts as a difference either way
#   export twice the scratch copy exports a second time, and every file must
#                be byte-identical to the first
#
# The code built is the last commit: uncommitted changes are listed, not
# built. Nothing here is written: on macOS the build and the comparison run
# with writes to this repo and all network access denied (sandbox-exec), and
# the run ends by checking that no file here changed (logs/ and .git aside).
# Do not run it while the nightly flow is running.
#
# The scratch copy goes under $TMPDIR and needs about 2 GB.
# Exits 1 on any difference or failed stage.

set -euo pipefail
cd "$(dirname "$0")/.."
LIVE="$(pwd -P)"

KEEP=0
case "${1:-}" in
  "")     ;;
  --keep) KEEP=1 ;;
  *) echo "Usage: $0 [--keep]" >&2; exit 1 ;;
esac

die() { echo "verify_rebuild: $1" >&2; exit 1; }
for tool in git duckdb python3 tippecanoe-decode; do
  command -v "$tool" > /dev/null || die "$tool is not on PATH (is the project environment active?)"
done
[[ -e data/catalog/groundwork.ducklake ]] || die "no lake here to compare with"
compgen -G "data/bronze/*.parquet" > /dev/null || die "no bronze files to build from"

SCRATCH="$(cd "$(mktemp -d "${TMPDIR:-/tmp}/verify_rebuild.XXXXXX")" && pwd -P)"
cleanup() {
  local status=$?
  if [[ $KEEP -eq 1 ]]; then
    echo "Scratch copy kept: $SCRATCH"
  else
    rm -rf -- "${SCRATCH:?}"      # the folder mktemp made above, nothing else
    echo "Scratch copy deleted."
  fi
  exit "$status"
}
trap cleanup EXIT
case "$SCRATCH/" in "$LIVE"/*) die "TMPDIR is inside the repo" ;; esac

NEW="$SCRATCH/repo"
TIMES="$SCRATCH/times.tsv"      # stage <tab> seconds <tab> result
: > "$TIMES"
FAILED=0
record() { printf '%s\t%s\t%s\n' "$1" "$2" "$3" >> "$TIMES"; [[ "$3" == PASS ]] || FAILED=1; }

SANDBOX=()
if command -v sandbox-exec > /dev/null; then
  SANDBOX=(sandbox-exec -p "(version 1)(allow default)(deny network*)(deny file-write* (subpath \"$LIVE\"))")
else
  echo "Note: no sandbox-exec here; writes and network are not blocked, only checked."
fi
sandboxed() { ${SANDBOX[@]+"${SANDBOX[@]}"} "$@"; }

# Path, size and modification time of every file in this repo
snapshot() {
  python3 -I - "$LIVE" <<'PY'
import os, sys
for folder, dirs, files in os.walk(sys.argv[1]):
    dirs[:] = sorted(d for d in dirs if d not in (".git", "logs", "__pycache__"))
    for name in sorted(files):
        path = os.path.join(folder, name)
        s = os.lstat(path)
        print(path, s.st_size, s.st_mtime_ns)
PY
}
snapshot > "$SCRATCH/live_before.txt"

UNCOMMITTED=$(git status --porcelain)
if [[ -n "$UNCOMMITTED" ]]; then
  echo "Note: not in the last commit, so not in the rebuild:"
  echo "$UNCOMMITTED" | sed 's/^/  /'
fi

# ── Clone and bronze ─────────────────────────────────────────────
echo "Scratch copy: $SCRATCH"
T=$SECONDS
git clone --quiet --no-hardlinks "$LIVE" "$NEW"
mkdir -p "$NEW/data"
cp -Rp data/bronze "$NEW/data/bronze"
# the web files that came with the clone are set aside, so only rebuilt ones
# can be compared
mv "$NEW/web/data" "$SCRATCH/committed_web_data"
mkdir "$NEW/web/data"
# a download cannot happen: the ingest script here only fails
printf '#!/bin/sh\necho "verify_rebuild: a download was attempted: $*" >&2\nexit 1\n' > "$NEW/scripts/01_ingest_bronze.sh"
record "clone and copy bronze" $((SECONDS - T)) PASS

# ── Build ────────────────────────────────────────────────────────
echo "Building (log: build.log in the scratch copy) ..."
T=$SECONDS
if (cd "$NEW" && sandboxed scripts/build_all.sh --resume) > "$SCRATCH/build.log" 2>&1; then
  BUILD=PASS
else
  BUILD=FAIL
  echo "Build failed. Last lines of the log:"; tail -30 "$SCRATCH/build.log"
fi
END=$(date '+%H:%M:%S')
# one row per build_all step, from the times it prints
python3 -I - "$SCRATCH/build.log" "$END" "$BUILD" <<'PY' >> "$TIMES"
import re, sys
log, end, result = sys.argv[1:]
seconds = lambda t: sum(int(x) * m for x, m in zip(t.split(":"), (3600, 60, 1)))
steps = re.findall(r"^######## (\d\d:\d\d:\d\d)  (.+)$", open(log, errors="replace").read(), re.M)
for i, (start, name) in enumerate(steps):
    last = i == len(steps) - 1
    stop = end if last else steps[i + 1][0]
    print(f"build: {name}", (seconds(stop) - seconds(start)) % 86400, result if last else "PASS", sep="\t")
PY
record "build, total" $((SECONDS - T)) "$BUILD"

# ── Export again ─────────────────────────────────────────────────
if [[ $BUILD == PASS ]]; then
  echo "Exporting a second time ..."
  T=$SECONDS
  cp -Rp "$NEW/web/data" "$SCRATCH/export1"
  RESULT=PASS
  # the layers the first export wrote
  while read -r layer path; do
    [[ -f "$NEW/$path" ]] || continue
    (cd "$NEW" && sandboxed scripts/10_export_web.sh "$layer") >> "$SCRATCH/export2.log" 2>&1 \
      || { RESULT=FAIL; echo "Second export of $layer failed:"; tail -15 "$SCRATCH/export2.log"; }
  done < <(cd "$NEW" && scripts/10_export_web.sh list | awk 'NR > 1 { print $1, $NF }')
  record "second export" $((SECONDS - T)) $RESULT
fi

# ── Compare ──────────────────────────────────────────────────────
compare() {
  (cd "$SCRATCH" && sandboxed python3 -I - "$1" "$LIVE" "$NEW" "$SCRATCH/export1" <<'PY'
import collections, json, subprocess, sys
from pathlib import Path

what, live, new, export1 = sys.argv[1], Path(sys.argv[2]), Path(sys.argv[3]), Path(sys.argv[4])


def attach(alias, root):
    # the catalog stores a relative data path: give it the full one
    return (f"ATTACH 'ducklake:{root}/data/catalog/groundwork.ducklake' AS {alias} "
            f"(DATA_PATH '{root}/data/lake/', OVERRIDE_DATA_PATH true, READ_ONLY);")


def q(sql):
    prelude = "LOAD ducklake; LOAD spatial;" + attach("live", live) + attach("new", new)
    out = subprocess.run(["duckdb", "-bail", "-json", "-c", prelude + sql], capture_output=True, text=True)
    if out.returncode:
        sys.exit(out.stderr)
    return json.loads(out.stdout or "[]")


def lake():
    names = {a: {r["table_name"] for r in q(f"SELECT table_name FROM duckdb_tables() WHERE database_name = '{a}';")}
             for a in ("live", "new")}
    bad = 0
    for side, only in (("live", names["live"] - names["new"]), ("the rebuild", names["new"] - names["live"])):
        for t in sorted(only):
            bad += 1
            print(f"DIFF lake.{t}: only in {side}")
    rows = 0
    for t in sorted(names["live"] & names["new"]):
        cols = {a: [(r["column_name"], r["column_type"]) for r in q(f"DESCRIBE {a}.{t};")] for a in names}
        if cols["live"] != cols["new"]:
            bad += 1
            print(f"DIFF lake.{t}: columns differ: live {cols['live']} rebuilt {cols['new']}")
            continue
        r = q(f"""SELECT (SELECT count(*) FROM live.{t}) AS live, (SELECT count(*) FROM new.{t}) AS new,
                         (SELECT count(*) FROM (FROM live.{t} EXCEPT ALL FROM new.{t})) AS only_live,
                         (SELECT count(*) FROM (FROM new.{t} EXCEPT ALL FROM live.{t})) AS only_new;""")[0]
        rows += r["live"]
        if r["live"] != r["new"] or r["only_live"] or r["only_new"]:
            bad += 1
            print(f"DIFF lake.{t}: rows live={r['live']} rebuilt={r['new']}, "
                  f"only live={r['only_live']}, only rebuilt={r['only_new']}")
    print(f"lake: {len(names['live'] | names['new'])} tables, {rows:,} live rows in shared tables, {bad} differ")
    return bad


def features(path):
    """Every feature of a PMTiles file, as a multiset of (tile, feature)."""
    text = subprocess.run(["tippecanoe-decode", str(path)], capture_output=True, text=True, check=True).stdout
    found, tile = collections.Counter(), None
    for line in text.splitlines():
        line = line.rstrip(",")
        if '"zoom":' in line and "FeatureCollection" in line:
            start = line.index('"properties":') + len('"properties":')
            p = json.loads(line[start:line.index("}", start) + 1])
            tile = (p.get("zoom"), p.get("x"), p.get("y"))
        elif line.startswith('{ "type": "Feature"'):
            f = json.loads(line)
            f.pop("id", None)      # the position in the export, not content
            found[(tile, json.dumps(f, sort_keys=True))] += 1
    if not found:
        sys.exit(f"no features decoded from {path}")
    return found


def content(a, b):
    if a.suffix == ".json":
        x, y = (collections.Counter(json.dumps(r, sort_keys=True) for r in json.loads(p.read_text())) for p in (a, b))
        kind = "rows"
    elif a.suffix == ".pmtiles":
        x, y, kind = features(a), features(b), "tile features"
    else:
        return "content not compared"
    if x == y:
        return f"same {kind}, bytes differ"
    return f"{kind} differ: {sum((x - y).values())} only in the first, {sum((y - x).values())} only in the second"


def files(one, two, names):
    """names: what the two folders are called in the output."""
    a, b = ({p.name for p in folder.iterdir()} for folder in (one, two))
    bad = 0
    for side, only in zip(names, (a - b, b - a)):
        for name in sorted(only):
            bad += 1
            print(f"DIFF {name}: only in {side}")
    for name in sorted(a & b):
        if (one / name).read_bytes() != (two / name).read_bytes():
            bad += 1
            print(f"DIFF {name} ({names[0]} / {names[1]}): {(one / name).stat().st_size} / "
                  f"{(two / name).stat().st_size} bytes, {content(one / name, two / name)}")
    print(f"{names[0]} against {names[1]}: {len(a | b)} web files, {bad} differ")
    return bad


if what == "lake":
    bad = lake()
elif what == "web":
    bad = files(live / "web" / "data", new / "web" / "data", ("live", "rebuilt"))
else:
    bad = files(export1, new / "web" / "data", ("first export", "second export"))
sys.exit(1 if bad else 0)
PY
  )
}

if [[ $BUILD == PASS ]]; then
  echo
  for part in "lake:lake tables" "web:web data files" "twice:export twice"; do
    T=$SECONDS
    if compare "${part%%:*}"; then RESULT=PASS; else RESULT=FAIL; fi
    record "compare: ${part#*:}" $((SECONDS - T)) $RESULT
  done
fi

# ── This repo, untouched? ────────────────────────────────────────
T=$SECONDS
snapshot > "$SCRATCH/live_after.txt"
if diff "$SCRATCH/live_before.txt" "$SCRATCH/live_after.txt" > "$SCRATCH/live.diff"; then
  record "live repo unchanged" $((SECONDS - T)) PASS
else
  echo "Files here changed during the run:"; head -20 "$SCRATCH/live.diff"
  record "live repo unchanged" $((SECONDS - T)) FAIL
fi

echo
printf '%-52s | %8s | %s\n' "stage" "seconds" "result"
printf '%-52s | %8s | %s\n' "----------------------------------------------------" "--------" "------"
while IFS=$'\t' read -r stage secs result; do
  printf '%-52s | %8s | %s\n' "$stage" "$secs" "$result"
done < "$TIMES"
echo
if [[ $FAILED -eq 0 ]]; then
  echo "RESULT: the rebuild matches (${SECONDS} s)"
else
  echo "RESULT: differences or failures (${SECONDS} s)"
fi
exit $FAILED
