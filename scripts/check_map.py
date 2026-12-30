#!/usr/bin/env python3
"""check_map.py
Open the web map in headless Chrome and check it, at three laptop sizes and a
phone width. Starts scripts/serve_web.py on a free port and stops it at the
end. Writes nothing but screenshots.

Checks, at each size:
  map loads        the page reports ready and its tiles have drawn
  console errors   none: errors logged, exceptions thrown, failed requests
  text             no unfilled {placeholder} or [note] in the visible text, the
                   About, the "?" pop-outs or the Measure list
  panel scroll     laptop sizes: neither side panel scrolls, as opened, with
                   every available layer on, on each details tab and with a
                   year pinned (the ranked list scrolls in its own box)
  details tabs     one town/city selected; each tab opens and has content
  timeline year    one year pinned (that unit's year with the most claims paid,
                   among those with flood episodes)
and once:
  data files       every file in web/data/ and every data/ file config.js
                   names loads (JSON parses; PMTiles header reads)

Usage (run from the repo root, with the project environment active):
    python3 scripts/check_map.py [--town NAME]

NAME is a town/city as the ranked list shows it; without it, the first in the
list. Screenshots go to logs/map_check/<date_time>/ (logs/ is gitignored).
Exits 1 if any check fails.

Needs Google Chrome (CHROME=/path/to/chrome if it is somewhere else), the
websockets package (installed with prefect) and network access: the page loads
its libraries and basemap from the web.
"""
import argparse
import asyncio
import base64
import json
import os
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from datetime import datetime
from pathlib import Path

import websockets

ROOT = Path(__file__).resolve().parent.parent
SIZES = [(1280, 650, False), (1366, 650, False), (1440, 780, False), (390, 844, True)]   # width, height, phone
MAC_CHROME = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"

# Unfilled text left in the page: {name} or [some note]
LEFTOVER = r"/\{[A-Za-z_][A-Za-z0-9_]*\}|\[[^\[\]]*[A-Za-z][^\[\]]*\]/g"

# Every piece of text a reader can reach: what is on screen, the About dialog,
# the "?" pop-outs, the details tabs that are not showing and the Measure list
TEXT = """(() => {
  const parts = { page: document.body.innerText, about: document.getElementById('about').textContent,
    'details tabs': document.getElementById('town-panes').textContent,
    'pop-outs': [...document.querySelectorAll('.pop')].map((p) => p.textContent).join('\\n'),
    measures: [...document.querySelectorAll('#metric-select optgroup, #metric-select option')]
      .map((o) => (o.tagName === 'OPTGROUP' ? o.label : o.textContent)).join('\\n') };
  const out = [];
  for (const [where, text] of Object.entries(parts)) for (const m of text.match(%s) || []) out.push(where + ': ' + m);
  return out;
})()""" % LEFTOVER

# How far each side panel's content runs past its box
OVERFLOW = """(() => { const o = (s) => { const e = document.querySelector(s); return e.scrollHeight - e.clientHeight; };
  return { left: o('.panel-left'), right: o('.panel-right') }; })()"""

# The data files config.js names
CONFIG_FILES = """(() => { const found = new Set(); const walk = (v) => {
  if (typeof v === 'string') { if (/^data\\/.+\\.(json|pmtiles)$/.test(v)) found.add(v); }
  else if (v && typeof v === 'object') Object.values(v).forEach(walk); };
  walk(CONFIG); return [...found]; })()"""

LOAD_FILE = """(async (path) => {
  const response = await fetch(path, path.endsWith('.pmtiles') ? { headers: { Range: 'bytes=0-126' } } : {});
  if (!response.ok) return 'HTTP ' + response.status;
  try {
    if (path.endsWith('.json')) await response.json();
    else await new pmtiles.PMTiles(new URL(path, location.href).href).getHeader();
  } catch (e) { return e.message; }
  return '';
})(%s)"""


class Browser:
    """A DevTools protocol connection that keeps collecting page errors."""

    def __init__(self, ws):
        self.ws, self.next_id, self.waiting = ws, 0, {}
        self.errors, self.requests = [], {}
        self.reader = asyncio.create_task(self._read())

    async def _read(self):
        async for raw in self.ws:
            message = json.loads(raw)
            if "id" in message:
                self.waiting.pop(message["id"]).set_result(message)
            else:
                self._event(message["method"], message["params"])

    def _event(self, method, p):
        if method == "Runtime.exceptionThrown":
            details = p["exceptionDetails"]
            self.errors.append(details.get("exception", {}).get("description") or details.get("text"))
        elif method == "Runtime.consoleAPICalled" and p["type"] in ("error", "assert"):
            self.errors.append(" ".join(str(a.get("value", a.get("description", ""))) for a in p["args"]))
        elif method == "Log.entryAdded" and p["entry"]["level"] == "error":
            self.errors.append(f"{p['entry']['text']} {p['entry'].get('url', '')}")
        # blob: and data: are skipped: a worker's blob never reports finishing here
        elif method == "Network.requestWillBeSent" and p["request"]["url"].startswith("http"):
            self.requests[p["requestId"]] = p["request"]["url"]
        elif method in ("Network.loadingFinished", "Network.loadingFailed"):
            self.requests.pop(p["requestId"], None)

    async def send(self, method, **params):
        self.next_id += 1
        future = asyncio.get_running_loop().create_future()
        self.waiting[self.next_id] = future
        await self.ws.send(json.dumps({"id": self.next_id, "method": method, "params": params}))
        message = await asyncio.wait_for(future, 60)
        if "error" in message:
            raise RuntimeError(f"{method}: {message['error']['message']}")
        return message["result"]

    async def js(self, expression):
        r = await self.send("Runtime.evaluate", expression=expression, returnByValue=True, awaitPromise=True)
        if "exceptionDetails" in r:
            raise RuntimeError(r["exceptionDetails"]["exception"].get("description"))
        return r["result"].get("value")

    async def settle(self, seconds=45):
        """Wait until the map has drawn and no request has been open for a second."""
        quiet_since, end = None, time.monotonic() + seconds
        while time.monotonic() < end:
            await asyncio.sleep(0.25)
            drawn = await self.js("!!window.floodMap && floodMap.map.loaded() && floodMap.map.areTilesLoaded()")
            if drawn and not self.requests:
                quiet_since = quiet_since or time.monotonic()
                if time.monotonic() - quiet_since >= 1:
                    return
            else:
                quiet_since = None
        status = await self.js("document.getElementById('status') && document.getElementById('status').textContent")
        raise RuntimeError(f"map not settled after {seconds} s; status: {status or 'none'}; "
                           f"errors: {self.errors[:3]}; still loading: {list(self.requests.values())[:3]}")


class Report:
    def __init__(self):
        self.rows = []

    def add(self, size, check, problems, note=""):
        """problems: a list; empty means PASS."""
        problems = list(dict.fromkeys(str(p).split("\n")[0][:200] for p in problems))
        self.rows.append((size, check, problems, note))

    def show(self):
        print(f"\n{'size':<9} | {'check':<16} | result | detail")
        print(f"{'-' * 9} | {'-' * 16} | ------ | ------")
        for size, check, problems, note in self.rows:
            detail = problems[0] if problems else note
            print(f"{size:<9} | {check:<16} | {'FAIL' if problems else 'PASS':<6} | {detail}")
            for more in problems[1:6]:
                print(f"{'':<9} | {'':<16} | {'':<6} | {more}")
            if len(problems) > 6:
                print(f"{'':<9} | {'':<16} | {'':<6} | and {len(problems) - 6} more")
        failed = sum(1 for r in self.rows if r[2])
        print(f"\nchecks={len(self.rows)}  PASS={len(self.rows) - failed}  FAIL={failed}")
        return failed


async def check_size(browser, url, width, height, phone, town, shots, report):
    size = f"{width}x{height}"
    text, scroll, tabs = [], [], []

    async def shot(name):
        r = await browser.send("Page.captureScreenshot")
        (shots / f"{size}_{name}.png").write_bytes(base64.b64decode(r["data"]))

    async def look(state):
        """The text and panel checks, in one state of the page."""
        text.extend(await browser.js(TEXT))
        if not phone:
            over = await browser.js(OVERFLOW)
            scroll.extend(f"{side} panel scrolls by {px} px ({state})" for side, px in over.items() if px > 0)

    await browser.send("Page.navigate", url="about:blank")     # the map keeps its view in the URL's #
    await browser.send("Emulation.setDeviceMetricsOverride", width=width, height=height,
                       deviceScaleFactor=1, mobile=phone)
    browser.errors.clear()
    browser.requests.clear()
    await browser.send("Page.navigate", url=url)
    await browser.settle()
    if await browser.js("document.body.dataset.ready") != "true":
        raise RuntimeError("the page never reported ready")
    report.add(size, "map loads", [])
    await look("as opened")
    await shot("1_open")

    await browser.js("document.getElementById('about-btn').click()")
    await look("About open")
    await shot("2_about")
    await browser.js("document.getElementById('about-close').click()")

    await browser.js("document.querySelectorAll('#layer-toggles input').forEach((i) => { if (!i.checked && !i.disabled) i.click(); })")
    await browser.settle()
    await look("all layers on")
    await browser.js("document.querySelectorAll('#layer-toggles input').forEach((i) => { if (i.checked && !i.disabled) i.click(); })")

    # one town/city, through the ranked list as a viewer would
    chosen = await browser.js("""((want) => {
      const items = [...document.querySelectorAll('#ranking-list .rk-item')];
      const name = (b) => b.querySelector('.rk-name').textContent;
      const item = want ? items.find((b) => name(b).toLowerCase() === want.toLowerCase()) : items[0];
      if (!item) return null;
      if (document.getElementById('ranking-body').hidden) document.getElementById('ranking-toggle').click();
      item.click();
      return { id: item.dataset.unit, name: name(item) };
    })(%s)""" % json.dumps(town))
    if not chosen:
        raise RuntimeError(f"no town/city named {town!r} in the ranked list")
    await browser.settle()

    count = await browser.js("document.querySelectorAll('.tp-tab').length")
    if not count:
        tabs.append("no details tabs")
    for i in range(count):
        before = len(browser.errors)
        state = await browser.js("""((i) => {
          const tab = document.querySelectorAll('.tp-tab')[i]; tab.click();
          const pane = document.getElementById('pane-' + i);
          return { name: tab.textContent, selected: tab.getAttribute('aria-selected') === 'true',
                   shown: pane.offsetParent !== null, length: pane.innerText.trim().length };
        })(%d)""" % i)
        await asyncio.sleep(0.3)
        if not (state["selected"] and state["shown"] and state["length"]):
            tabs.append(f"tab {state['name']}: did not open")
        tabs.extend(f"tab {state['name']}: {e}" for e in browser.errors[before:])
        await look(f"tab {state['name']}")
        await shot(f"3_tab{i + 1}")
    report.add(size, "details tabs", tabs, f"{chosen['name']}: {count} tabs")

    # pin a year with the keyboard: Home, right to the year, Enter
    before = len(browser.errors)
    pinned = await browser.js("""(async (id) => {
      const [rows, episodes] = await Promise.all([CONFIG.timeline.url, CONFIG.timeline.episodesUrl]
        .map((u) => fetch(u).then((r) => r.json())));
      const years = rows.filter((r) => r.unit_id === id).map((r) => r.year).sort((a, b) => a - b);
      const withFloods = new Set(episodes.filter((e) => e.unit_id === id).map((e) => e.year));
      const best = rows.filter((r) => r.unit_id === id && withFloods.has(r.year)).sort((a, b) => b.paid - a.paid)[0];
      const year = best ? best.year : years[years.length - 1];
      const chart = document.getElementById('tl-chart');
      chart.scrollIntoView({ block: 'nearest' });
      const key = (k) => chart.dispatchEvent(new KeyboardEvent('keydown', { key: k, bubbles: true }));
      chart.focus(); key('Home');
      for (let i = 0; i < years.indexOf(year); i++) key('ArrowRight');
      key('Enter');
      const tip = document.getElementById('tl-tip');
      return { year, open: !tip.hidden && tip.classList.contains('is-pinned') && tip.offsetParent !== null,
               head: tip.querySelector('p') ? tip.querySelector('p').textContent : '' };
    })(%s)""" % json.dumps(chosen["id"]))
    await asyncio.sleep(0.5)
    problems = list(browser.errors[before:])
    if not (pinned["open"] and pinned["head"].startswith(str(pinned["year"]))):
        problems.append(f"year {pinned['year']} did not stay pinned (shows {pinned['head']!r})")
    report.add(size, "timeline year", problems, f"{chosen['name']}: {pinned['year']} pinned")
    await look("year pinned")
    await shot("4_year")

    report.add(size, "text", text, "no {placeholders} or [notes]")
    if not phone:
        report.add(size, "panel scroll", scroll, "neither side panel scrolls")


async def check_files(browser, report):
    named = set(await browser.js(CONFIG_FILES))
    on_disk = {f"data/{p.name}" for p in (ROOT / "web" / "data").iterdir() if p.suffix in (".json", ".pmtiles")}
    problems = []
    for path in sorted(named | on_disk):
        error = await browser.js(LOAD_FILE % json.dumps(path))
        if error:
            problems.append(f"{path}: {error}")
    report.add("all", "data files", problems, f"{len(named | on_disk)} files load")


def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def wait_for(ready, what, process, seconds=20):
    end = time.monotonic() + seconds
    while time.monotonic() < end:
        if process.poll() is not None:
            raise SystemExit(f"{what} stopped with exit code {process.returncode}")
        value = ready()
        if value:
            return value
        time.sleep(0.2)
    raise SystemExit(f"{what} did not start in {seconds} s")


def answers(port):
    with socket.socket() as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


async def run(chrome, url, profile, town, shots, report):
    port_file = Path(profile) / "DevToolsActivePort"
    process = subprocess.Popen(
        [chrome, "--headless=new", "--remote-debugging-port=0", f"--user-data-dir={profile}",
         "--no-first-run", "--enable-unsafe-swiftshader", "about:blank"],
        stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        port = wait_for(lambda: port_file.exists() and port_file.read_text().split("\n")[0], "Chrome", process)
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/json", timeout=10) as response:
            page = next(p for p in json.load(response) if p["type"] == "page")
        async with websockets.connect(page["webSocketDebuggerUrl"], max_size=None) as ws:
            browser = Browser(ws)
            for domain in ("Runtime", "Page", "Network", "Log"):
                await browser.send(f"{domain}.enable")
            await browser.send("Network.setCacheDisabled", cacheDisabled=True)
            for width, height, phone in SIZES:
                size = f"{width}x{height}"
                print(f"checking {size} ...", flush=True)
                try:
                    await check_size(browser, url, width, height, phone, town, shots, report)
                except (RuntimeError, asyncio.TimeoutError) as error:
                    report.add(size, "stopped early", [error])
                await asyncio.sleep(0.5)
                report.add(size, "console errors", browser.errors, "none")
            await check_files(browser, report)
            browser.reader.cancel()
    finally:
        process.terminate()
        process.wait()


def main():
    parser = argparse.ArgumentParser(description=__doc__.split("\n")[1])
    parser.add_argument("--town", help="town/city to select (default: first in the ranked list)")
    args = parser.parse_args()
    chrome = os.environ.get("CHROME") or next(
        (c for c in (MAC_CHROME, shutil.which("google-chrome"), shutil.which("chromium"))
         if c and os.path.exists(c)), None)
    if not chrome:
        raise SystemExit("Google Chrome not found: set CHROME=/path/to/chrome")

    shots = ROOT / "logs" / "map_check" / datetime.now().strftime("%Y%m%d_%H%M%S")
    shots.mkdir(parents=True)
    report = Report()
    port = free_port()
    server = subprocess.Popen([sys.executable, str(ROOT / "scripts" / "serve_web.py"), str(port)],
                              stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        wait_for(lambda: answers(port), "scripts/serve_web.py", server)
        with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as profile:
            asyncio.run(run(chrome, f"http://127.0.0.1:{port}/", profile, args.town, shots, report))
    finally:
        server.terminate()
        server.wait()
    failed = report.show()
    print(f"server stopped; screenshots: {shots.relative_to(ROOT)}/")
    raise SystemExit(1 if failed else 0)


if __name__ == "__main__":
    main()
