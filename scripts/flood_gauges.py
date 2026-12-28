#!/usr/bin/env python3
"""Flood gauge sources -> one bronze Parquet per config.

source.kind in the config picks what is landed:
  nws_gauges   config 25: NWS gauges in the AOI box, with stages and crests
  usgs_peaks   config 26: USGS annual peaks for the sites of those gauges
  usgs_episode_levels
               config 27: USGS 15-minute gage height around each flood episode
  noaa_tide_stations
               config 28: NOAA water level stations in the AOI box, with flood
               thresholds and datums
  noaa_episode_levels
               config 29: NOAA 6-minute water levels around each flood episode,
               hourly heights where there are none

Everything comes from the config and configs/_aoi.yaml.

Usage (run from the repo root):
    scripts/01_ingest_bronze.sh nws_gauges
    scripts/01_ingest_bronze.sh usgs_peaks
    scripts/01_ingest_bronze.sh usgs_episode_levels
    scripts/01_ingest_bronze.sh noaa_tide_stations
    scripts/01_ingest_bronze.sh noaa_episode_levels
"""
import argparse
import datetime
import filecmp
import json
import os
import time
import urllib.parse
import urllib.request

import duckdb
import pyarrow as pa
import pyarrow.compute as pc
import pyarrow.parquet as pq
import yaml

AOI_FILE = "configs/_aoi.yaml"
TMP_DIR = "data/_tmp"
CATALOG = "data/catalog/groundwork.ducklake"
LOG_FILE = "data/bronze/ingest_bronze.log"
# Seconds one request may take; ingest.sh sets CURL_MAX_TIME for the nightly run
TIMEOUT = int(os.environ.get("CURL_MAX_TIME") or 300)


def load_yaml(path):
    with open(path) as f:
        return yaml.safe_load(f)


def fetch_json(url, headers=None):
    """The JSON at url. One retry after 10 s; the second failure is raised."""
    request = urllib.request.Request(url, headers={"User-Agent": "flood-gauges-ingest", **(headers or {})})
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                return json.load(response)
        except (OSError, ValueError) as error:
            if attempt == 2:
                raise
            print(f"Retrying {url} after: {error}")
            time.sleep(10)


def usgs_headers():
    """The X-Api-Key header, from the environment or the USGS_API_KEY= line of .env."""
    key = os.environ.get("USGS_API_KEY")
    if not key and os.path.exists(".env"):
        with open(".env") as f:
            lines = [line for line in f if line.startswith("USGS_API_KEY=")]
        if lines:
            key = lines[-1].split("=", 1)[1].strip().strip("\"'")
    if not key:
        return {}
    print("Using USGS_API_KEY")
    return {"X-Api-Key": key}


def lake_rows(query):
    """The rows of a query on the lake, attached read-only as lake."""
    con = duckdb.connect()
    con.execute("LOAD ducklake")
    con.execute(f"ATTACH 'ducklake:{CATALOG}' AS lake (DATA_PATH 'data/lake/', READ_ONLY)")
    rows = con.execute(query).fetchall()
    con.close()
    return rows


def lake_values(table, column):
    """The distinct non-empty values of one lake column, sorted."""
    return [row[0] for row in lake_rows(f'SELECT DISTINCT "{column}" FROM lake.{table} '
                                        f"WHERE \"{column}\" <> '' ORDER BY 1")]


def as_text(value):
    """Nested values as JSON text with sorted keys; everything else as it is."""
    if isinstance(value, (dict, list)):
        return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False)
    return value


def land_nws_gauges(cfg, aoi):
    base = cfg["source"]["url"]
    box = "&".join(f"bbox.{axis}={aoi[side]}" for axis, side in
                   (("xmin", "west"), ("ymin", "south"), ("xmax", "east"), ("ymax", "north")))
    lids = sorted(g["lid"] for g in fetch_json(f"{base}?{box}&srid=EPSG_4326")["gauges"])
    if not lids:
        raise SystemExit("No NWS gauges in the AOI box; bronze file left untouched")

    keep, drop_inside = cfg["keep"], cfg.get("drop_inside", {})
    rows = []
    for lid in lids:
        gauge = fetch_json(f"{base}/{lid}")
        missing = [k for k in keep if k not in gauge]
        if missing or gauge["lid"] != lid:
            raise SystemExit(f"{lid}: unexpected response (missing {missing}); bronze file left untouched")
        for key, names in drop_inside.items():
            for name in names:
                gauge[key].pop(name, None)
        rows.append(gauge)

    schema = pa.schema([(k, pa.float64() if k in ("latitude", "longitude") else pa.string()) for k in keep])
    table = pa.table({k: pa.array([as_text(g[k]) for g in rows], schema.field(k).type) for k in keep},
                     schema=schema)

    categories = [g["flood"]["categories"] for g in rows]
    staged = sum(any(c["stage"] != -9999 for c in cat.values()) for cat in categories)
    crests = sum(len(g["flood"]["crests"]["historic"]) for g in rows)
    print(f"Gauges: {len(rows)}; with a flood stage: {staged}; with a USGS site: "
          f"{sum(bool(g['usgsId']) for g in rows)}; historic crests: {crests}.")
    return table


def land_usgs_peaks(cfg, aoi):
    source, keep = cfg["source"], cfg["filter"]
    sites = [keep["site_prefix"] + n for n in lake_values(keep["sites_from"], keep["site_column"])]
    if not sites:
        raise SystemExit(f"No sites in lake.{keep['sites_from']}; bronze file left untouched")
    headers = usgs_headers()

    rows, empty = [], []
    for site in sites:
        page = fetch_json(f"{source['url']}?f=json&monitoring_location_id={site}&limit={source['limit']}", headers)
        if any(link.get("rel") == "next" for link in page.get("links", [])):
            raise SystemExit(f"{site}: more than {source['limit']} rows; bronze file left untouched")
        if not page["features"]:
            empty.append(site)
        rows += [{"id": f["id"], **f["properties"], "geometry": f["geometry"]} for f in page["features"]]
    if not rows:
        raise SystemExit("No peaks for any site; bronze file left untouched")

    # a fixed order, so the same records always make the same file
    rows.sort(key=lambda r: (r["monitoring_location_id"], r["parameter_code"], r["time"] or "", r["id"]))
    columns = sorted({k for r in rows for k in r})
    schema = pa.schema([(k, pa.int64() if k in cfg["integer"] else pa.string()) for k in columns])
    table = pa.table({k: pa.array([as_text(r.get(k)) for r in rows], schema.field(k).type) for k in columns},
                     schema=schema)

    years = [r["water_year"] for r in rows]
    by_code = {c: sum(r["parameter_code"] == c for r in rows) for c in sorted({r["parameter_code"] for r in rows})}
    print(f"Sites: {len(sites) - len(empty)} of {len(sites)} with peaks; water years {min(years)}-{max(years)}; "
          f"rows by parameter: {by_code}.")
    if empty:
        print(f"Sites with no peaks: {', '.join(empty)}")
    return table


def episode_windows(keep):
    """[(first day, last day)] around the flood episodes, merged, oldest first."""
    episodes = lake_rows(f"SELECT min(begin_date), max(end_date) FROM lake.{keep['episodes_from']} "
                         "GROUP BY coalesce(episode_id, -event_id)")
    before, after = (datetime.timedelta(days=keep[k]) for k in ("days_before", "days_after"))
    first = keep["first_date"]
    windows = []
    for start, end in sorted((b - before, e + after) for b, e in episodes):
        if end < first:
            continue
        start = max(start, first)
        # overlapping or touching: the requests for both would repeat readings
        if windows and start <= windows[-1][1] + datetime.timedelta(days=1):
            windows[-1][1] = max(windows[-1][1], end)
        else:
            windows.append([start, end])
    return [tuple(w) for w in windows]


def span(window):
    """The first and last instant asked for a window, as the API writes times."""
    start, end = window
    return (f"{start}T00:00:00+00:00", f"{end + datetime.timedelta(days=1)}T12:00:00+00:00")


def rows_table(rows, order):
    """Rows as a table of text columns, sorted by the order columns."""
    rows.sort(key=lambda r: tuple(r[c] for c in order))
    columns = sorted({k for r in rows for k in r})
    return pa.table({k: pa.array([as_text(r.get(k)) for r in rows], pa.string()) for k in columns})


def land_usgs_episode_levels(cfg, aoi):
    source, keep = cfg["source"], cfg["filter"]
    gauges = lake_rows(f'SELECT "{keep["site_column"]}", "{keep["stages_column"]}" FROM lake.{keep["sites_from"]} '
                       f'WHERE "{keep["site_column"]}" <> \'\'')
    sites = sorted({keep["site_prefix"] + number for number, stages in gauges
                    if json.loads(stages)["categories"]["minor"]["stage"] != -9999})
    windows = episode_windows(keep)
    if not sites or not windows:
        raise SystemExit(f"{len(sites)} sites and {len(windows)} windows; bronze file left untouched")

    headers = {}

    def fetch(window):
        if not headers:
            headers.update(usgs_headers())
        lo, hi = span(window)
        url = (f"{source['url']}?f=json&monitoring_location_id={','.join(sites)}"
               f"&parameter_code={source['parameter_code']}&datetime={lo}/{hi}".replace("+00:00", "Z")
               + f"&limit={source['limit']}")
        rows = []
        while url:
            page = fetch_json(url, headers)
            rows += [{"id": f["id"], **f["properties"], "geometry": f["geometry"]} for f in page["features"]]
            url = next((link["href"] for link in page.get("links", []) if link.get("rel") == "next"), None)
        return rows

    return land_windows(cfg, sites, windows, fetch, span, site_column="monitoring_location_id",
                        time_column="time", order=("monitoring_location_id", "time_series_id", "time"))


def land_windows(cfg, sites, windows, fetch, bounds, site_column, time_column, order):
    """(table, record): fetch(window) for the windows not landed yet or recent,
    the other windows' rows taken from the current bronze file, between the
    bounds(window) strings. table is None when nothing changed."""
    out = os.path.join(cfg["output"]["dir"], cfg["output"]["file"])
    record_path = os.path.splitext(out)[0] + ".windows"
    landed = {}
    if os.path.exists(out) and os.path.exists(record_path):
        with open(record_path) as f:
            saved = json.load(f)
        if saved["sites"] == sites:
            landed = saved["windows"]
    key = lambda w: f"{w[0]}/{w[1]}"
    recent = datetime.date.today() - datetime.timedelta(days=cfg["filter"]["refetch_days"])
    wanted = [w for w in windows if key(w) not in landed or w[1] >= recent]
    dropped = set(landed) - {key(w) for w in windows}
    print(f"Sites: {len(sites)}; windows: {len(windows)} ({windows[0][0]} to {windows[-1][1]}); "
          f"to download: {len(wanted)}.")
    if not wanted and not dropped:
        return None, {"path": record_path, "rows": sum(landed.values()), "windows": len(windows)}

    old = pq.read_table(out) if landed else None
    parts, record = [], {}
    for window in windows:
        if window in wanted:
            rows = fetch(window)
            part = rows_table(rows, order) if rows else None
        else:
            lo, hi = bounds(window)
            times = old[time_column]
            part = old.filter(pc.and_(pc.greater_equal(times, lo), pc.less_equal(times, hi)))
            if part.num_rows != landed[key(window)]:
                raise SystemExit(f"{out} has {part.num_rows} rows for {key(window)}, the record says "
                                 f"{landed[key(window)]}. Delete {record_path} to download every window.")
        record[key(window)] = part.num_rows if part is not None else 0
        if record[key(window)]:
            parts.append(part)
    if not parts:
        raise SystemExit("No readings in any window; bronze file left untouched")
    table = pa.concat_tables(parts, promote_options="permissive")

    print(f"Sites with readings: {len(set(table[site_column].to_pylist()))} of {len(sites)}; "
          f"windows with readings: {sum(n > 0 for n in record.values())} of {len(windows)}.")
    return table, {"path": record_path, "windows": len(windows), "downloaded": len(wanted),
                   "content": {"sites": sites, "windows": record}}


def noaa_span(window):
    """The first and last minute asked for a window, as the NOAA API writes times."""
    start, end = window
    return (f"{start} 00:00", f"{end + datetime.timedelta(days=1)} 12:00")


def noaa_readings(source, station, product, window):
    """One station's readings of one product in a window; [] where there are none."""
    stamp = "%Y-%m-%d %H:%M"
    lo, hi = (datetime.datetime.strptime(t, stamp) for t in noaa_span(window))
    rows = []
    while lo <= hi:          # 6-minute data is served at most 31 days at a time
        stop = min(hi, lo + datetime.timedelta(days=source["max_days"]))
        query = urllib.parse.urlencode({
            "station": station, "product": product, "datum": source["datum"], "units": source["units"],
            "time_zone": source["time_zone"], "format": "json",
            "begin_date": f"{lo:%Y%m%d %H:%M}", "end_date": f"{stop:%Y%m%d %H:%M}"})
        found = fetch_json(f"{source['url']}?{query}")
        if "error" in found:
            if not found["error"]["message"].startswith("No data was found"):
                raise SystemExit(f"{station} {product} {lo:%Y-%m-%d}: {found['error']['message']}")
        else:
            about = found["metadata"]
            for reading in found["data"]:
                status = "verified" if product == "hourly_height" else {"v": "verified", "p": "preliminary"}[reading["q"]]
                rows.append({"station_id": about["id"], "name": about["name"], "lat": about["lat"],
                             "lon": about["lon"], "product": product, "verification": status, "q": None, **reading})
        lo = stop + datetime.timedelta(minutes=6)
    return rows


def land_noaa_episode_levels(cfg, aoi):
    source, keep = cfg["source"], cfg["filter"]
    stations = lake_rows(f"SELECT id, floodlevels, details FROM lake.{keep['stations_from']} ORDER BY id")
    records = {}
    for number, levels, details in stations:
        if levels and json.loads(levels)[keep["threshold"]] is not None:
            about = json.loads(details)
            records[number] = tuple(datetime.date.fromisoformat(about[k][:10]) if about[k] else None
                                    for k in ("established", "removed"))
    windows = episode_windows(keep)
    if not records or not windows:
        raise SystemExit(f"{len(records)} stations and {len(windows)} windows; bronze file left untouched")
    main_product, fallback = source["products"]

    def fetch(window):
        rows = []
        for station, (established, removed) in records.items():
            if (established and window[1] < established) or (removed and window[0] > removed):
                continue
            fine = noaa_readings(source, station, main_product, window)
            covered = {r["t"][:13] for r in fine if r["v"]}   # hours with a 6-minute value
            first, last = (datetime.datetime.strptime(t, "%Y-%m-%d %H:%M") for t in noaa_span(window))
            if len(covered) < int((last - first).total_seconds() // 3600) + 1:
                fine += [r for r in noaa_readings(source, station, fallback, window) if r["t"][:13] not in covered]
            rows += fine
        return rows

    table, record = land_windows(cfg, list(records), windows, fetch, noaa_span, site_column="station_id",
                                 time_column="t", order=("station_id", "t", "product"))
    if table is not None:
        for column in ("product", "verification"):
            values = table[column].to_pylist()
            print(f"Rows by {column}: { {v: values.count(v) for v in sorted(set(values))} }")
    return table, record


def land_noaa_tide_stations(cfg, aoi):
    source = cfg["source"]
    ids = set()
    for kind in source["list_types"]:
        ids |= {s["id"] for s in fetch_json(f"{source['url']}.json?type={kind}")["stations"]
                if aoi["west"] <= s["lng"] <= aoi["east"] and aoi["south"] <= s["lat"] <= aoi["north"]}
    if not ids:
        raise SystemExit("No NOAA stations in the AOI box; bronze file left untouched")

    rows = []
    for number in sorted(ids):
        found = fetch_json(f"{source['url']}/{number}.json?expand={source['expand']}&units={source['units']}")
        station = found["stations"][0]
        if station["id"] != number or any(k not in station for k in source["expand"].split(",")):
            raise SystemExit(f"{number}: unexpected response; bronze file left untouched")
        rows.append(station)

    columns = sorted({k for r in rows for k in r})
    table = pa.table({k: pa.array([as_text(r.get(k)) for r in rows]) for k in columns})

    levels = [r["floodlevels"] or {} for r in rows]
    nws, nos = (sum(f.get(f"{who}_minor") is not None for f in levels) for who in ("nws", "nos"))
    print(f"Stations: {len(rows)}; removed: {sum(bool(r['details']['removed']) for r in rows)}; "
          f"with an NWS minor threshold: {nws}; with a NOS one: {nos}.")
    return table


KINDS = {"nws_gauges": land_nws_gauges, "usgs_peaks": land_usgs_peaks,
         "usgs_episode_levels": land_usgs_episode_levels, "noaa_tide_stations": land_noaa_tide_stations,
         "noaa_episode_levels": land_noaa_episode_levels}


def main():
    started = time.time()
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()

    cfg = load_yaml(args.config)
    aoi = load_yaml(AOI_FILE)
    layer = cfg["name"]
    out = os.path.join(cfg["output"]["dir"], cfg["output"]["file"])
    tmp = os.path.join(TMP_DIR, cfg["output"]["file"])

    def log(result, note=""):
        line = (f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S}  {layer}  {result}  config={args.config}"
                f"{note}  seconds={time.time() - started:.0f}")
        print(line)
        with open(LOG_FILE, "a") as f:
            f.write(line + "\n")

    # a kind that keeps a record of what it landed returns (table, record);
    # table is None when there was nothing to download
    table, record = KINDS[cfg["source"]["kind"]](cfg, aoi), None
    if isinstance(table, tuple):
        table, record = table
    if table is None:
        print("Skipped: every window is landed and none is recent. Bronze kept; nothing downloaded.")
        log("skipped", f"  rows={record['rows']}  windows={record['windows']}")
        return

    keys = list(zip(*(table[c].to_pylist() for c in cfg["check"]["unique_key"])))
    if len(keys) != len(set(keys)):
        raise SystemExit(f"{len(keys) - len(set(keys))} repeated {cfg['check']['unique_key']}; bronze file left untouched")

    os.makedirs(TMP_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    pq.write_table(table, tmp, compression="zstd")
    status = ""
    if os.path.exists(out) and filecmp.cmp(tmp, out, shallow=False):
        os.remove(tmp)
        status = "  unchanged"
        print(f"Unchanged: byte-identical to {out}; kept the existing file")
    else:
        os.replace(tmp, out)
        print(f"Replaced {out}")

    note = ""
    if record:          # written only once the bronze file is in place
        with open(record["path"], "w") as f:
            json.dump(record["content"], f, indent=1)
        note = f"  windows={record['windows']}  downloaded={record['downloaded']}"
    print(f"File size: {os.path.getsize(out):,} bytes.")
    log(f"rows={table.num_rows}{status}  native={cfg['crs']['native']}", note)


if __name__ == "__main__":
    main()
