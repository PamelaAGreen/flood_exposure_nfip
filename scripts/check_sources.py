#!/usr/bin/env python3
"""check_sources.py
Compare the lake with figures from other sources. Read-only: the lake is
attached READ_ONLY and nothing is written.

  population  NSI night-time population (lake.structures_master, in the AOI
              counties) against the 2020 Census total, fetched from the Census
              API for the counties in configs/_aoi.yaml
  threshold   NWS flood stages of each tide gauge against NOAA's thresholds
              for the same point (as converted to MLLW by transform 71)
  crest       NWS historic crests against the gauge's own readings (USGS or
              NOAA), where there are readings: within an hour of a timed
              crest; for a date-only crest that day or the day before, and
              either may agree

URL, variable and tolerances: configs/_check_sources.yaml. No figure is typed
here.

Usage (run from the repo root, with the project environment active):
    python3 scripts/check_sources.py

Each row is one of
  PASS      within the tolerance
  FAIL      population or threshold further apart than the tolerance
  WARN      a crest further apart than the tolerance: look at it, neither
            source is taken as right
  excluded  a crest transform 72 leaves out: its own readings contradict it
  NOT RUN   nothing to compare with
Exits 1 only when a row is FAIL (or the Census API gives no usable reply).
"""
import json
import os
import urllib.error
import urllib.parse
import urllib.request

from flood_gauges import lake_rows, load_yaml

AOI_FILE = "configs/_aoi.yaml"
CONFIG = "configs/_check_sources.yaml"
NONE = -9999        # NWS: no such level


def env_value(name):
    """From the environment, or the NAME= line of .env."""
    value = os.environ.get(name)
    if not value and os.path.exists(".env"):
        with open(".env") as f:
            lines = [line for line in f if line.startswith(name + "=")]
        if lines:
            value = lines[-1].split("=", 1)[1].strip().strip("\"'")
    return value


results = []


def row(check, item, ours, theirs, diff, tolerance, result):
    results.append(result)
    cells = [f"{v:,.2f}" if isinstance(v, float) else f"{v:,}" if isinstance(v, int) else v
             for v in (ours, theirs, diff)]
    print(f"{check:<10} | {item:<46} | {cells[0]:>11} | {cells[1]:>11} | {cells[2]:>9} | {tolerance:>9} | {result}")


def census_counts(cfg, aoi, key):
    """{county FIPS: population} for the AOI's counties. The key is never printed."""
    state = aoi["state_fips"]
    wanted = sorted(aoi["county_fips"])
    query = {"get": cfg["variable"], "for": "county:" + ",".join(c[2:] for c in wanted), "in": "state:" + state}
    url = f"{cfg['url']}?{urllib.parse.urlencode(query, safe=':,')}"
    print(f"Census: {url}")
    request = urllib.request.Request(f"{url}&key={urllib.parse.quote(key)}",
                                     headers={"User-Agent": "flood-exposure-checks"})
    try:
        with urllib.request.urlopen(request, timeout=120) as response:
            body = response.read().decode()
        table = json.loads(body)
    except urllib.error.HTTPError as error:
        raise SystemExit(f"Census API: HTTP {error.code}") from None
    except json.JSONDecodeError:
        raise SystemExit("Census API: the reply is not JSON. Is CENSUS_API_KEY valid and activated?") from None
    header, rows = table[0], table[1:]
    counts = {r[header.index("state")] + r[header.index("county")]: int(r[header.index(cfg["variable"])])
              for r in rows}
    if sorted(counts) != wanted:
        raise SystemExit(f"Census API: asked for counties {wanted}, got {sorted(counts)}")
    return counts


def check_population(cfg, aoi, tolerance):
    label = f"{tolerance}%"
    nsi = dict(lake_rows(
        "SELECT left(s.cbfips, 5), sum(m.pop2amu65 + m.pop2amo65)::BIGINT "
        "FROM lake.structures_master m JOIN lake.silver_usace_nsi_structures s USING (fd_id) "
        "WHERE m.in_aoi GROUP BY 1 ORDER BY 1"))
    key = env_value("CENSUS_API_KEY")
    if not key:
        row("population", "AOI (no CENSUS_API_KEY in .env)", sum(nsi.values()), "-", "-", label, "NOT RUN")
        return
    census = census_counts(cfg, aoi, key)
    pairs = [(f"county {c}", nsi.get(c, 0), census[c]) for c in sorted(census)]
    pairs.append(("AOI", sum(nsi.values()), sum(census.values())))
    for item, ours, theirs in pairs:
        pct = 100.0 * (ours - theirs) / theirs
        row("population", f"{item}: NSI, Census", ours, theirs, f"{pct:+.1f}%", label,
            "PASS" if abs(pct) <= tolerance else "FAIL")


def check_thresholds(tolerance):
    gauges = lake_rows(
        "SELECT g.name, g.nws_lid, g.minor_ft, g.moderate_ft, g.major_ft, p.flood "
        "FROM lake.flood_gauges g LEFT JOIN lake.silver_nws_gauges p ON p.lid = g.nws_lid "
        "WHERE g.gauge_type = 'tide' ORDER BY g.name")
    if not gauges:
        row("threshold", "no tide gauge in the AOI", "-", "-", "-", f"{tolerance} ft", "PASS")
    for name, lid, minor, moderate, major, flood in gauges:
        if flood is None:
            row("threshold", f"{name}: no NWS point", "-", "-", "-", f"{tolerance} ft", "NOT RUN")
            continue
        categories = json.loads(flood)["categories"]
        for level, noaa in (("minor", minor), ("moderate", moderate), ("major", major)):
            nws = categories[level]["stage"]
            nws = None if nws == NONE else float(nws)
            if noaa is None and nws is None:
                continue
            diff = None if noaa is None or nws is None else noaa - nws
            row("threshold", f"{name} ({lid}) {level}: NOAA, NWS",
                "-" if noaa is None else float(noaa), "-" if nws is None else nws,
                "-" if diff is None else diff, f"{tolerance} ft",
                "PASS" if diff is not None and abs(diff) <= tolerance + 1e-9 else "FAIL")


def check_crests(rules, tolerance):
    window, min_hours = int(rules["timed_window_hours"]), int(rules["date_only_min_hours"])
    contradicted = float(rules["contradicted_ft"])
    # readings, crests and local time as in transform 72
    found = lake_rows(f"""
    WITH tz AS (
      SELECT to_hours(mode(TRY_CAST(regexp_extract(d.CZ_TIMEZONE, '[+-]\\d+$') AS INTEGER))) AS utc_offset
      FROM lake.silver_storm_events_details d JOIN lake.storm_flood_events e ON e.event_id = d.EVENT_ID),
    reading AS (
      SELECT g.gauge_id, l.time AT TIME ZONE 'UTC' AS utc, l.value AS ft
      FROM lake.flood_gauges g
      JOIN lake.silver_usgs_episode_levels l ON l.monitoring_location_id = 'USGS-' || g.usgs_site
      WHERE g.gauge_type = 'river' AND l.value IS NOT NULL
      UNION ALL
      SELECT g.gauge_id, l.t, l.v FROM lake.flood_gauges g
      JOIN lake.silver_noaa_episode_levels l ON l.station_id = g.noaa_station
      WHERE g.gauge_type = 'tide' AND l.v IS NOT NULL),
    crest AS (
      SELECT g.gauge_id, g.name,
             (c.crest->>'stage')::DOUBLE AS ft,
             (c.crest->>'occurredTime')[:19]::TIMESTAMP AS crest_at,
             (c.crest->>'occurredTime') LIKE '%T00:00:00Z' AS date_only
      FROM lake.flood_gauges g
      JOIN lake.silver_nws_gauges p ON p.lid = g.nws_lid,
           unnest(from_json(p.flood::JSON->'crests'->'historic', '["JSON"]')) c(crest)
      WHERE (c.crest->>'olddatum')::BOOLEAN IS NOT TRUE AND (c.crest->>'stage')::DOUBLE <> -9999),
    daily AS (
      SELECT r.gauge_id, (r.utc + tz.utc_offset)::DATE AS day, max(r.ft) AS ft,
             count(DISTINCT date_trunc('hour', r.utc)) AS hours
      FROM reading r, tz GROUP BY ALL),
    near AS (
      SELECT c.gauge_id, c.crest_at, c.ft, max(r.ft) AS read_ft
      FROM crest c JOIN reading r ON r.gauge_id = c.gauge_id
        AND r.utc BETWEEN c.crest_at - INTERVAL {window} HOUR AND c.crest_at + INTERVAL {window} HOUR
      WHERE NOT c.date_only GROUP BY ALL)
    SELECT c.name, strftime(c.crest_at, '%Y-%m-%d'), c.date_only, c.ft, n.read_ft,
           CASE WHEN d.hours >= {min_hours} THEN d.ft END,
           CASE WHEN b.hours >= {min_hours} THEN b.ft END
    FROM crest c
    LEFT JOIN near n ON n.gauge_id = c.gauge_id AND n.crest_at = c.crest_at AND n.ft = c.ft
    LEFT JOIN daily d ON c.date_only AND d.gauge_id = c.gauge_id AND d.day = c.crest_at::DATE
    LEFT JOIN daily b ON c.date_only AND b.gauge_id = c.gauge_id AND b.day = c.crest_at::DATE - 1
    ORDER BY c.name, c.crest_at, c.ft""")

    gauges = {}             # name: {"diffs": [...], "warn": [...], "excluded": [...]}
    day_before = 0
    for name, day, date_only, crest, near, on_day, before in found:
        if date_only:
            days = [ft for ft in (on_day, before) if ft is not None]
            agrees = [ft for ft in days if abs(ft - crest) <= tolerance]
            # with the day itself not covered, the day before can only confirm
            if on_day is None and not agrees:
                continue
            reading = on_day if on_day in agrees else min(days, key=lambda ft: abs(ft - crest))
            day_before += bool(agrees) and on_day not in agrees
        elif near is None:
            continue
        else:
            reading = near
        gauge = gauges.setdefault(name, {"diffs": [], "warn": [], "excluded": []})
        item = (f"  {day}{' (date only)' if date_only else ''}: readings, crest",
                reading, crest, reading - crest)
        if not date_only and reading < crest - contradicted:
            gauge["excluded"].append(item)
            continue
        gauge["diffs"].append(abs(reading - crest))
        if abs(reading - crest) > tolerance:
            gauge["warn"].append(item)

    label = f"{tolerance} ft"
    if not gauges:
        row("crest", "no crest has readings for its date", "-", "-", "-", label, "NOT RUN")
    for name, gauge in gauges.items():
        if gauge["diffs"]:
            row("crest", f"{name}: {len(gauge['diffs'])} compared, {len(gauge['warn'])} apart",
                "-", "-", max(gauge["diffs"]), label, "WARN" if gauge["warn"] else "PASS")
        else:
            row("crest", f"{name}: none left to compare", "-", "-", "-", label, "NOT RUN")
        for result, items in (("WARN", gauge["warn"]), ("excluded", gauge["excluded"])):
            for item in items:
                row("crest", *item, label, result)
    print(f"date-only crests that agree with the day before and not their own day: {day_before}")


def main():
    cfg, aoi = load_yaml(CONFIG), load_yaml(AOI_FILE)
    tolerance = cfg["tolerance"]
    print(f"{'check':<10} | {'item':<46} | {'first':>11} | {'second':>11} | {'diff':>9} | {'tolerance':>9} | result")
    print(f"{'-' * 10} | {'-' * 46} | {'-' * 11} | {'-' * 11} | {'-' * 9} | {'-' * 9} | ------")
    check_population(cfg["census"], aoi, tolerance["population_pct"])
    check_thresholds(tolerance["threshold_ft"])
    check_crests(cfg["crest"], tolerance["crest_ft"])
    counts = {r: results.count(r) for r in ("PASS", "FAIL", "WARN", "excluded", "NOT RUN")}
    print(f"\nrows={len(results)}  " + "  ".join(f"{k}={v}" for k, v in counts.items()))
    raise SystemExit(1 if counts["FAIL"] else 0)


if __name__ == "__main__":
    main()
