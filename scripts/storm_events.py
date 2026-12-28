#!/usr/bin/env python3
"""NCEI Storm Events yearly CSVs -> one bronze Parquet for the AOI's state.

Everything comes from the config and configs/_aoi.yaml. Only the years whose
file name changed since the last landing are downloaded; the rest are carried
over from the current bronze file.

Usage (run from the repo root):
    scripts/01_ingest_bronze.sh storm_events_details
"""
import argparse
import csv
import datetime
import filecmp
import gzip
import io
import json
import os
import re
import time
import urllib.request

import duckdb
import pyarrow as pa
import pyarrow.parquet as pq
import yaml

AOI_FILE = "configs/_aoi.yaml"
TMP_DIR = "data/_tmp"
LOG_FILE = "data/bronze/ingest_bronze.log"


def load_yaml(path):
    with open(path) as f:
        return yaml.safe_load(f)


def fetch(url):
    """The body of url. One retry after 10 s; the second failure is raised."""
    request = urllib.request.Request(url, headers={"User-Agent": "storm-events-ingest"})
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=300) as response:
                return response.read()
        except OSError as error:
            if attempt == 2:
                raise
            print(f"Retrying {url} after: {error}")
            time.sleep(10)


def newest_files(listing, pattern, first_year):
    """{year: file name}, the newest version of each year from first_year on."""
    regex = re.escape(pattern)
    regex = regex.replace(re.escape("{year}"), r"(\d{4})")
    regex = regex.replace(re.escape("{created}"), r"(\d{8})")
    best = {}
    for match in re.finditer(regex, listing):
        name, year, created = match.group(0), int(match.group(1)), match.group(2)
        if year >= first_year and (year not in best or created > best[year][0]):
            best[year] = (created, name)
    if not best:
        raise SystemExit(f"No file matching {pattern} in the directory listing")
    last = max(best)
    missing = [y for y in range(first_year, last + 1) if y not in best]
    if missing:
        raise SystemExit(f"Years missing from the directory listing: {missing}")
    if last < datetime.date.today().year - 1:
        raise SystemExit(f"Newest year listed is {last}; expected last year or later")
    return {year: best[year][1] for year in sorted(best)}


def read_year(data, name, year):
    """One gzipped national CSV as an Arrow table of text columns."""
    text = gzip.decompress(data).decode("utf-8")
    csv.field_size_limit(10**8)
    reader = csv.reader(io.StringIO(text, newline=""))
    header = next(reader)
    columns = [[] for _ in header]
    for row in reader:
        if len(row) != len(header):
            raise SystemExit(f"{name}: line {reader.line_num} has {len(row)} fields, not {len(header)}")
        for column, value in zip(columns, row):
            column.append(value)
    table = pa.table({h: pa.array(c, pa.string()) for h, c in zip(header, columns)})
    # carrying a year over depends on this
    if set(table["YEAR"].to_pylist()) - {str(year)}:
        raise SystemExit(f"{name}: has rows whose YEAR is not {year}")
    return table


def main():
    started = time.time()
    parser = argparse.ArgumentParser()
    parser.add_argument("--config", required=True)
    args = parser.parse_args()

    cfg = load_yaml(args.config)
    aoi = load_yaml(AOI_FILE)
    source, keep = cfg["source"], cfg["filter"]
    layer = cfg["name"]
    out = os.path.join(cfg["output"]["dir"], cfg["output"]["file"])
    tmp = os.path.join(TMP_DIR, cfg["output"]["file"])
    record_path = os.path.splitext(out)[0] + ".source_files"
    where = keep["where"].replace("{state_fips}", str(int(aoi["state_fips"])))

    def log(result, note=""):
        line = f"{datetime.datetime.now():%Y-%m-%d %H:%M:%S}  {layer}  {result}  config={args.config}{note}"
        print(line)
        with open(LOG_FILE, "a") as f:
            f.write(line + "\n")

    listing = fetch(source["index_url"]).decode("utf-8")
    files = newest_files(listing, source["file_pattern"], keep["first_year"])

    # What the current bronze file was built from
    record = {}
    if os.path.exists(out) and os.path.exists(record_path):
        with open(record_path) as f:
            saved = json.load(f)
        if saved["where"] == where:
            record = {int(y): entry for y, entry in saved["years"].items()}
    changed = [y for y, name in files.items() if record.get(y, {}).get("file") != name]
    dropped = [y for y in record if y not in files]
    if not changed and not dropped:
        total = sum(entry["rows"] for entry in record.values())
        print(f"Skipped: no file name changed in {len(files)} years. Bronze kept; nothing downloaded.")
        log("skipped", f"  rows={total}  seconds={time.time() - started:.0f}")
        return

    print(f"Downloading {len(changed)} of {len(files)} years: {changed}")
    old = pq.read_table(out) if record else None
    parts, years = [], {}
    con = duckdb.connect()
    for year, name in files.items():
        if year in changed:
            con.register("national", read_year(fetch(source["index_url"] + name), name, year))
            part = con.execute(f"SELECT * FROM national WHERE {where}").to_arrow_table()
            con.unregister("national")
        else:
            con.register("old", old)
            part = con.execute("SELECT * FROM old WHERE YEAR = ?", [str(year)]).to_arrow_table()
            con.unregister("old")
            if part.num_rows != record[year]["rows"]:
                raise SystemExit(f"{out} has {part.num_rows} rows for {year}, the record says "
                                 f"{record[year]['rows']}. Delete {record_path} to download every year.")
        parts.append(part)
        years[year] = {"file": name, "rows": part.num_rows}

    # fails if a year's columns differ from the others
    table = pa.concat_tables(parts)
    if table.num_rows == 0:
        raise SystemExit("No rows for this filter; bronze file left untouched")
    ids = table["EVENT_ID"].to_pylist()
    if len(ids) != len(set(ids)):
        raise SystemExit(f"{len(ids) - len(set(ids))} repeated EVENT_ID; bronze file left untouched")
    odd = sorted(set(table["CZ_TYPE"].to_pylist()) - {"C", "Z"})
    if odd:
        raise SystemExit(f"CZ_TYPE other than C or Z: {odd}; bronze file left untouched")

    os.makedirs(TMP_DIR, exist_ok=True)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    pq.write_table(table, tmp, compression="zstd")
    status = ""
    if os.path.exists(out) and filecmp.cmp(tmp, out, shallow=False):
        os.remove(tmp)
        status = "  unchanged"
    else:
        os.replace(tmp, out)
    with open(record_path, "w") as f:
        json.dump({"where": where, "years": years}, f, indent=1)

    print(f"Years: {min(years)}-{max(years)}. File size: {os.path.getsize(out):,} bytes.")
    log(f"rows={table.num_rows}{status}  native={cfg['crs']['native']}",
        f"  downloaded_years={len(changed)}  seconds={time.time() - started:.0f}")


if __name__ == "__main__":
    main()
