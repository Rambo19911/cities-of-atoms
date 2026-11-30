"""Step 3 — simulation data -> data/<region>/sim.bin + sim.json

    python tools/pipeline/build_sim.py <region>

Inputs (all optional except the OSM extract — see docs/DATA.md for the schemas):
  regions/<region>/cities.json     cities with population (fallback: OSM places with a population tag)
  regions/<region>/transport.json  train lines, ports, ferries, shipping lanes, road traffic counts
  regions/<region>/aviation.json   airports, routes, overflights (fallback: OurAirports + synthetic routes)

Trains: every line's stations are snapped to the OSM rail graph and joined by shortest paths, so trains
follow the real track. Without transport.json, the longest OSM rail lines become train lines automatically.
"""
import csv
import heapq
import json
import math
import os
import pickle
from collections import Counter, defaultdict

import numpy as np

from common import (BUILD, CACHE, DOWNLOADS, REGION, BinPack, great_circle, load_cities, load_input, log_factory,
                    merge_lines, to_km)

log = log_factory()
pack = BinPack()
meta = {}


def resample_path(xy, step):
    xy = np.asarray(xy, dtype=np.float64)
    seg = np.hypot(np.diff(xy[:, 0]), np.diff(xy[:, 1]))
    cum = np.concatenate([[0], np.cumsum(seg)])
    s = np.append(np.arange(0, cum[-1], step), cum[-1])
    return np.column_stack([np.interp(s, cum, xy[:, 0]), np.interp(s, cum, xy[:, 1])]), float(cum[-1])


def dijkstra(adj, src, dst):
    dist, prev, pq = {src: 0.0}, {}, [(0.0, src)]
    while pq:
        d, u = heapq.heappop(pq)
        if u == dst:
            break
        if d > dist.get(u, 1e18):
            continue
        for v, w, eid, fwd in adj[u]:
            if d + w < dist.get(v, 1e18):
                dist[v], prev[v] = d + w, (u, eid, fwd)
                heapq.heappush(pq, (d + w, v))
    return prev


# ======================================================================= cities
cities = []
for c in load_cities():
    x, y = to_km(c["lon"], c["lat"])
    cities.append({"name": c["name"], "type": c.get("type", "city"), "admin": c.get("novads") or c.get("admin"),
                   "pop": int(c["population"]), "x": round(float(x), 3), "y": round(float(y), 3), "area": c.get("area_km2")})
meta["cities"] = cities
log("cities", len(cities), "" if load_input("cities") else "(from OSM places — add cities.json for official data)")

# ======================================================================= rail graph
with open(os.path.join(CACHE, "rail_raw.pkl"), "rb") as f:
    rail_raw = [(c, xy) for c, xy in pickle.load(f) if c != 2]  # trams are animated separately
vc = Counter()
for _, xy in rail_raw:
    pts = [tuple(np.round(p, 4)) for p in xy]
    vc.update(pts)
    vc[pts[0]] += 2
    vc[pts[-1]] += 2
redges, rnode, rxy, radj = [], {}, [], defaultdict(list)


def rid(k):
    if k not in rnode:
        rnode[k] = len(rxy)
        rxy.append(k)
    return rnode[k]


for _, xy in rail_raw:
    pts = [tuple(np.round(p, 4)) for p in xy]
    cur = [pts[0]]
    for p in pts[1:]:
        cur.append(p)
        if vc[p] > 1:
            a, b = rid(cur[0]), rid(cur[-1])
            arr = np.array(cur)
            L = float(np.sum(np.hypot(np.diff(arr[:, 0]), np.diff(arr[:, 1]))))
            radj[a].append((b, L, len(redges), True))
            radj[b].append((a, L, len(redges), False))
            redges.append(arr)
            cur = [p]
rxy_arr = np.array(rxy)
# bridge tiny gaps in OSM data (< 60 m) between dangling ends
for e in [i for i in range(len(rxy)) if len(radj[i]) == 1]:
    d = np.hypot(rxy_arr[:, 0] - rxy_arr[e, 0], rxy_arr[:, 1] - rxy_arr[e, 1])
    d[e] = 1e9
    j = int(np.argmin(d))
    if d[j] < 0.06:
        radj[e].append((j, float(d[j]), len(redges), True))
        radj[j].append((e, float(d[j]), len(redges), False))
        redges.append(rxy_arr[[e, j]])
log("rail graph nodes", len(rxy), "edges", len(redges))


def rsnap(x, y):
    d = np.hypot(rxy_arr[:, 0] - x, rxy_arr[:, 1] - y)
    j = int(np.argmin(d))
    return j, float(d[j])


def rail_path(points):
    """Station coordinates -> one polyline along the track + cumulative distance of every stop."""
    snapped = [rsnap(x, y)[0] for x, y in points]
    segs, stops, total = [], [0.0], 0.0
    for a, b in zip(snapped, snapped[1:]):
        if a != b:
            prev = dijkstra(radj, a, b)
            parts, v = [], b
            while v != a and v in prev:
                u, eid, fwd = prev[v]
                parts.append(redges[eid] if fwd else redges[eid][::-1])
                v = u
            xy = np.vstack([p if k == 0 else p[1:] for k, p in enumerate(reversed(parts))]) if v == a and parts else rxy_arr[[a, b]]
            total += float(np.hypot(np.diff(xy[:, 0]), np.diff(xy[:, 1])).sum())
            segs.append(xy if not segs else xy[1:])
        stops.append(total)
    return (np.vstack(segs), stops) if segs else (None, None)


transport = load_input("transport") or {}
lines = []


def add_line(name, pts, per_day, kind, duration=None):
    pts = [(n, x, y) for n, x, y in pts if rsnap(x, y)[1] < 3.0]  # keep stations near the OSM track
    if len(pts) < 2:
        return
    xy, stops = rail_path([(x, y) for _, x, y in pts])
    if xy is None:
        return
    rs, L = resample_path(xy, 0.15)
    lines.append({"name": name, "xy": rs, "len": L, "stops": stops, "stations": [n for n, _, _ in pts],
                  "per_day": per_day, "duration": duration, "kind": kind})


def ll_pts(items):
    out = []
    for s in items:
        lon, lat = (s["lon"], s["lat"]) if isinstance(s, dict) else (s[0], s[1])
        x, y = to_km(lon, lat)
        out.append((s.get("name", "") if isinstance(s, dict) else "", float(x), float(y)))
    return out


for ln in transport.get("rail_lines", []) + transport.get("international_rail", []):
    add_line(ln["name"], ll_pts([s for s in ln["stations"] if s.get("lat")]), ln.get("trains_per_day_each_way") or 4, "pax", ln.get("duration_min"))
for fc in transport.get("freight_corridors", []):
    pts = fc.get("nodes") or fc.get("waypoints") or []
    if pts:
        add_line(fc.get("name", "freight"), ll_pts(pts), fc.get("freight_trains_per_day") or 2, "freight")

if not lines:
    # automatic fallback: the longest OSM rail lines, with OSM stations as stops
    geo = json.load(open(os.path.join(BUILD, "geo.json"), encoding="utf-8"))
    st = [(s["name"] or "", s["x"], s["y"]) for s in geo["stations"]]
    from shapely.geometry import LineString, Point
    long_lines = sorted(merge_lines([LineString(e) for e in redges if len(e) > 1]), key=lambda l: -l.length)
    for k, ln in enumerate([l for l in long_lines if l.length > 6][:40]):
        on = sorted([(ln.project(Point(x, y)), n, x, y) for n, x, y in st if ln.distance(Point(x, y)) < 0.3])
        a, b = ln.coords[0], ln.coords[-1]
        pts = [("", a[0], a[1])] + [(n, x, y) for _, n, x, y in on] + [("", b[0], b[1])]
        add_line(f"line {k + 1}", pts, 8 if ln.length < 80 else 4, "pax")
    log("no transport.json — generated", len(lines), "train lines from OSM rails")

if lines:
    pack.add("train_xy", np.vstack([l["xy"] for l in lines]).astype(np.float32).ravel(), np.float32)
    pack.add("train_start", np.cumsum([0] + [len(l["xy"]) for l in lines]), np.uint32)
else:
    pack.add("train_xy", np.zeros(0), np.float32)
    pack.add("train_start", [0], np.uint32)
meta["rail_step"] = 0.15
meta["rail_lines"] = [{**{k: v for k, v in l.items() if k != "xy"}, "len": round(l["len"], 2), "stops": [round(s, 2) for s in l["stops"]]}
                      for l in lines]
log("train lines", len(lines))

# ======================================================================= sea
def proj_list(pts):
    return [[round(v, 3) for v in map(float, to_km(*(p if not isinstance(p, dict) else (p["lon"], p["lat"]))))] for p in pts]


meta["ports"] = []
for p in transport.get("ports", []):
    if p.get("lat") is not None:
        x, y = to_km(p["lon"], p["lat"])
        meta["ports"].append({"name": p.get("name"), "type": p.get("type", "small"), "x": round(float(x), 3), "y": round(float(y), 3)})
meta["ferries"] = [{"id": f.get("id"), "name": f.get("name"), "per_week": f.get("per_week", 0), "path": proj_list(f["waypoints"])}
                   for f in transport.get("ferries", []) if f.get("waypoints")]
meta["lanes"] = [{"name": s.get("name"), "ships_per_day": s.get("ships_per_day", 10), "path": proj_list(s["waypoints"])}
                 for s in transport.get("shipping_lanes", []) if s.get("waypoints")]
meta["road_hourly"] = transport.get("road_hourly_profile")
log("ports", len(meta["ports"]), "ferries", len(meta["ferries"]), "shipping lanes", len(meta["lanes"]))

# ======================================================================= aviation
avia = load_input("aviation")
if not avia:
    # fallback: scheduled-service airports from OurAirports + synthetic routes in all directions
    d = os.path.join(DOWNLOADS, "ourairports")
    with open(os.path.join(d, "airports.csv"), encoding="utf-8") as f:
        aps = [r for r in csv.DictReader(f) if r["iso_country"] == REGION["iso2"] and r["type"] in ("large_airport", "medium_airport", "small_airport")]
    with open(os.path.join(d, "runways.csv"), encoding="utf-8") as f:
        rws = defaultdict(list)
        for r in csv.DictReader(f):
            rws[r["airport_ident"]].append(r)
    airports = []
    for a in aps:
        big = a["type"] == "large_airport" or (a["type"] == "medium_airport" and a["scheduled_service"] == "yes")
        if not big and a["type"] == "small_airport" and len(airports) > 40:
            continue
        rr = []
        for r in rws[a["ident"]]:
            try:
                th = {r["le_ident"]: [float(r["le_longitude_deg"]), float(r["le_latitude_deg"])],
                      r["he_ident"]: [float(r["he_longitude_deg"]), float(r["he_latitude_deg"])]}
                rr.append({"ident": f'{r["le_ident"]}/{r["he_ident"]}', "length_m": float(r["length_ft"] or 0) * 0.3048, "thresholds": th})
            except ValueError:
                pass
        airports.append({"name": a["name"], "iata": a["iata_code"], "icao": a["ident"], "lat": float(a["latitude_deg"]), "lon": float(a["longitude_deg"]),
                         "type": "international" if big else "airfield", "runways": rr, "scheduled": big})
    main = next((a for a in airports if a["iata"] == REGION.get("main_airport")), None) or next((a for a in airports if a["scheduled"] and a["runways"]), None)
    routes = []
    if main:
        for k in range(32):  # 32 destinations ~1 000 km away, evenly around the compass
            brg = k * 360 / 32 + 5
            lat = main["lat"] + 9 * math.cos(math.radians(brg))
            lon = main["lon"] + 9 * math.sin(math.radians(brg)) / max(0.2, math.cos(math.radians(main["lat"])))
            routes.append({"from": main["iata"], "to_iata": f"S{k:02d}", "city": "", "lat": lat, "lon": lon, "weekly": 14, "estimated": True})
    avia = {"airports": airports, "routes": routes, "overflights": [], "rix_daily_movements": len(routes) * 4 + 20}
    REGION["main_airport"] = main["iata"] if main else None
    log("no aviation.json — OurAirports:", len(airports), "airports, synthetic routes:", len(routes))

aps = []
for a in avia.get("airports", []):
    x, y = to_km(a["lon"], a["lat"])
    rw = [{"ident": r.get("ident"), "length_m": r.get("length_m"),
           "thresholds": {k: [round(float(v), 3) for v in to_km(ll[0], ll[1])] for k, ll in (r.get("thresholds") or {}).items()
                          if isinstance(ll, (list, tuple)) and len(ll) == 2}} for r in a.get("runways") or []]
    aps.append({"name": a.get("name"), "iata": a.get("iata"), "icao": a.get("icao"), "type": a.get("type"),
                "x": round(float(x), 3), "y": round(float(y), 3), "runways": rw})
main_code = REGION.get("main_airport") or next((a["iata"] for a in aps if a["type"] == "international"), None)
main = next((a for a in avia.get("airports", []) if a.get("iata") == main_code), None)
routes = []
for r in avia.get("routes", []):
    if main is None or r.get("lat") is None or (r.get("from") and r.get("from") != main_code):
        continue
    brg, km = great_circle(main["lat"], main["lon"], r["lat"], r["lon"])
    routes.append({"to": r.get("to_iata"), "city": r.get("city"), "weekly": r.get("weekly") or 0,
                   "winter": r.get("weekly_winter_2026_27") or r.get("weekly_winter") or 0,
                   "summer": r.get("weekly_summer_2026") or r.get("weekly_summer") or 0,
                   "bearing": round(brg, 1), "km": round(km)})
over = []
for o in avia.get("overflights", []):
    a, b = to_km(*o["entry"]), to_km(*o["exit"])
    over.append({"name": o.get("name"), "per_day": o.get("per_day", 10), "fl": o.get("fl", "FL350"),
                 "a": [round(float(v), 2) for v in a], "b": [round(float(v), 2) for v in b]})
meta.update({"airports": aps, "main_airport": main_code, "air_routes": routes, "overflights": over,
             "air_hourly": avia.get("rix_hourly_profile") or avia.get("hourly_profile"),
             "air_daily": avia.get("rix_daily_movements") or avia.get("daily_movements") or len(routes) * 4,
             "runway_usage": avia.get("runway_usage")})
log("airports", len(aps), "main", main_code, "routes", len(routes), "overflights", len(over))

size = pack.save("sim", meta)
log(f"sim.bin {size / 1e6:.2f} MB")
