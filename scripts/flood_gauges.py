#!/usr/bin/env python3
"""Flood gauge sources -> one bronze Parquet per config.

source.kind in the config picks what is landed:
  nws_gauges   config 25: NWS gauges in the AOI box, with stages and crests

Everything comes from the config and configs/_aoi.yaml.

Usage (run from the repo root):
    scripts/01_ingest_bronze.sh nws_gauges
"""
import argparse
import datetime
import filecmp
import json
import os
import time
import urllib.request

import pyarrow as pa
import pyarrow.parquet as pq
import yaml

AOI_FILE = "configs/_aoi.yaml"
TMP_DIR = "data/_tmp"
LOG_FILE = "data/bronze/ingest_bronze.log"
# Seconds one request may take; ingest.sh sets CURL_MAX_TIME for the nightly run
TIMEOUT = int(os.environ.get("CURL_MAX_TIME") or 300)


def load_yaml(path):
    with open(path) as f:
        return yaml.safe_load(f)


def fetch_json(url):
    """The JSON at url. One retry after 10 s; the second failure is raised."""
    request = urllib.request.Request(url, headers={"User-Agent": "flood-gauges-ingest"})
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=TIMEOUT) as response:
                return json.load(response)
        except (OSError, ValueError) as error:
            if attempt == 2:
                raise
            print(f"Retrying {url} after: {error}")
            time.sleep(10)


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


KINDS = {"nws_gauges": land_nws_gauges}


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
