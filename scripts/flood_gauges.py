#!/usr/bin/env python3
"""Flood gauge sources -> one bronze Parquet per config.

source.kind in the config picks what is landed:
  nws_gauges   config 25: NWS gauges in the AOI box, with stages and crests
  usgs_peaks   config 26: USGS annual peaks for the sites of those gauges

Everything comes from the config and configs/_aoi.yaml.

Usage (run from the repo root):
    scripts/01_ingest_bronze.sh nws_gauges
    scripts/01_ingest_bronze.sh usgs_peaks
"""
import argparse
import datetime
import filecmp
import json
import os
import time
import urllib.request

import duckdb
import pyarrow as pa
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


def lake_values(table, column):
    """The distinct non-empty values of one lake column, sorted; read-only."""
    con = duckdb.connect()
    con.execute("LOAD ducklake")
    con.execute(f"ATTACH 'ducklake:{CATALOG}' AS lake (DATA_PATH 'data/lake/', READ_ONLY)")
    rows = con.execute(f'SELECT DISTINCT "{column}" FROM lake.{table} '
                       f"WHERE \"{column}\" <> '' ORDER BY 1").fetchall()
    con.close()
    return [row[0] for row in rows]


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


KINDS = {"nws_gauges": land_nws_gauges, "usgs_peaks": land_usgs_peaks}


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

    table = KINDS[cfg["source"]["kind"]](cfg, aoi)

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

    print(f"File size: {os.path.getsize(out):,} bytes.")
    line = (f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S}  {layer}  rows={table.num_rows}{status}  "
            f"native={cfg['crs']['native']}  config={args.config}  seconds={time.time() - started:.0f}")
    print(line)
    with open(LOG_FILE, "a") as f:
        f.write(line + "\n")


if __name__ == "__main__":
    main()
