"""Step 4 — level-of-detail data -> data/<region>/flow.bin + flow.json, lights.bin + lights.json

    python tools/pipeline/build_lod.py <region>

Idea: atoms have a fixed size in pixels; when you zoom in, the browser draws a larger share of every array.
So each array is ordered such that any prefix is an even sample:
  * building lights — randomly shuffled (one light per OSM building);
  * road / rail / river points — resampled every 100 m and ordered per line in van der Corput sequence.

Road traffic: every road polyline gets an annual average daily traffic value (AADT):
  * roads listed in transport.json -> roads[] (with optional count segments by chainage from the road start),
  * roads listed in transport.json -> regional_roads[] (one length-weighted value),
  * everything else — a default by road class, raised inside towns depending on town size.
The browser turns AADT into the number of cars on the road: n = AADT · L / (24 · v).
"""
import json
import math
import os
import pickle
import re
from collections import defaultdict

import numpy as np
import shapefile
from shapely.geometry import LineString, MultiLineString
from shapely.ops import linemerge, unary_union

from common import BUILD, CACHE, OSM, REGION, BinPack, load_cities, load_input, log_factory, to_km

STEP = 0.1  # km
rng = np.random.default_rng(20261130)


log = log_factory()


def lines_of(g):
    if g.is_empty:
        return []
    if g.geom_type == "LineString":
        return [g]
    out = []
    for p in getattr(g, "geoms", []):
        out.extend(lines_of(p))
    return out


def merge(gs):
    u = unary_union(gs)
    if u.geom_type == "LineString":
        return [u]
    parts = lines_of(u)
    return lines_of(linemerge(MultiLineString(parts))) if parts else []


def resample(coords, step=STEP):
    xy = np.asarray(coords, dtype=np.float64)
    seg = np.hypot(np.diff(xy[:, 0]), np.diff(xy[:, 1]))
    cum = np.concatenate([[0], np.cumsum(seg)])
    L = cum[-1]
    n = max(2, int(round(L / step)) + 1)
    s = np.linspace(0, L, n)
    return np.column_stack([np.interp(s, cum, xy[:, 0]), np.interp(s, cum, xy[:, 1])]), (n - 1) and L / (n - 1)


def vdc(n):
    """van der Corput (base 2) sequence for indices 0..n-1 -> [0,1)"""
    i = np.arange(n, dtype=np.uint32)
    i = ((i >> 1) & 0x55555555) | ((i & 0x55555555) << 1)
    i = ((i >> 2) & 0x33333333) | ((i & 0x33333333) << 2)
    i = ((i >> 4) & 0x0F0F0F0F) | ((i & 0x0F0F0F0F) << 4)
    i = ((i >> 8) & 0x00FF00FF) | ((i & 0x00FF00FF) << 8)
    i = (i >> 16) | (i << 16)
    return i.astype(np.float64) / 2 ** 32


cities = load_cities()
# everything is clipped to the map extent (lets you build a single city from a country extract)
from common import extent_ll  # noqa: E402
_e = extent_ll()
_ex, _ey = to_km([_e[0], _e[2], _e[0], _e[2]], [_e[1], _e[1], _e[3], _e[3]])
XMIN, XMAX, YMIN, YMAX = min(_ex), max(_ex), min(_ey), max(_ey)


def inside(x, y):
    return (x >= XMIN) & (x <= XMAX) & (y >= YMIN) & (y <= YMAX)

for c in cities:
    c["x"], c["y"] = map(float, to_km(c["lon"], c["lat"]))
    c["r"] = 0.55 * math.sqrt(c["population"] / 1000) + 0.6  # rough town radius, km
transport = load_input("transport") or {}

# ======================================================================= roads with traffic volume
with open(os.path.join(CACHE, "road_edges.pkl"), "rb") as f:
    edges = pickle.load(f)
groups = defaultdict(list)
for e in edges:
    groups[(e["cls"], e["ref"])].append(LineString(e["xy"]))

A = {r["ref"]: r for r in transport.get("roads", [])}
P = {r["ref"]: r for r in transport.get("regional_roads", [])}
SPEED = {0: 105, 1: 88, 2: 75, 3: 65, 4: 55}
# default daily traffic by road class (motorway … tertiary); override in region.json -> traffic
_t = REGION.get("traffic") or {}
BASE = dict(enumerate(_t.get("rural_aadt", [9000, 5500, 2600, 900, 280])))     # outside towns
URBAN = dict(enumerate(_t.get("urban_aadt", [25000, 18000, 12000, 6000, 2200])))  # centre of a large city


def city_factor(x, y):
    """0..1 — how urban a point is (weighted by town size)."""
    best = 0.0
    for c in cities:
        d = math.hypot(x - c["x"], y - c["y"])
        if d < c["r"] * 1.6:
            w = min(1.0, math.log10(max(c["population"], 300)) / math.log10(600000))
            best = max(best, w * (1 - d / (c["r"] * 1.6)))
    return best


def start_anchor(rec):
    name = rec.get("name", "")
    first = re.split(r"\s+-\s+|–", name)[0]
    for c in sorted(cities, key=lambda c: -c["population"]):
        if c["name"] in first:
            return c["x"], c["y"]
    largest = cities[0]  # default anchor: the largest city
    return largest["x"], largest["y"]


paths, meta_paths = [], []
total_real = 0.0
for (cls, ref), gs in groups.items():
    lines = merge(gs)
    rec = A.get(ref)
    anchor = start_anchor(rec) if rec else None
    for ln in lines:
        ln = ln.simplify(0.015)
        if ln.length < 0.25:
            continue
        xy, st = resample(list(ln.coords))
        L = (len(xy) - 1) * st
        mx, my = xy[len(xy) // 2]
        if not inside(mx, my):
            continue
        urb = city_factor(mx, my)
        if rec and rec.get("segments"):
            # distance along the road ≈ 1.12 × straight distance from the road start
            ch = 1.12 * math.hypot(mx - anchor[0], my - anchor[1])
            seg = min(rec["segments"], key=lambda s: 0 if s["from_km"] <= ch <= s["to_km"] else min(abs(ch - s["from_km"]), abs(ch - s["to_km"])))
            aadt = float(seg.get("aadt") or seg.get("aadt_2025") or rec.get("aadt_length_weighted") or BASE[cls])
        elif ref in P:
            aadt = float(P[ref].get("aadt_length_weighted") or P[ref].get("aadt", {}).get("mid") or BASE[cls])
        else:
            aadt = BASE[cls] + (URBAN[cls] - BASE[cls]) * urb
        v = SPEED[cls] * (1 - 0.45 * urb)
        total_real += aadt * L / (24 * v)
        paths.append(xy)
        meta_paths.append((cls, aadt, v, L, 0))
log("road paths:", len(paths), "total km", round(sum(m[3] for m in meta_paths)),
    "vehicles on the roads at any moment (model):", round(total_real))

# ======================================================================= rivers
r = shapefile.Reader(os.path.join(OSM, "gis_osm_waterways_free_1.shp"), encoding="utf-8", encodingErrors="replace")
names = [f[0] for f in r.fields[1:]]
ifc, inm = names.index("fclass"), names.index("name")
by_name = defaultdict(list)
for sr in r.iterShapeRecords():
    if sr.record[ifc] != "river" or not sr.record[inm]:
        continue
    cs = np.asarray(sr.shape.points)
    x, y = to_km(cs[:, 0], cs[:, 1])
    by_name[sr.record[inm]].append(LineString(np.column_stack([x, y])))
n_riv = 0
for name, gs in by_name.items():
    for ln in merge(gs):
        if ln.length < 4:
            continue
        ln = ln.simplify(0.03)
        xy, st = resample(list(ln.coords))
        if not inside(*xy[len(xy) // 2]):
            continue
        L = (len(xy) - 1) * st
        paths.append(xy)
        meta_paths.append((9, min(1.0, L / 150), 0, L, 1))
        n_riv += 1
log("river paths:", n_riv)

# ======================================================================= packing
pack = BinPack()
starts = np.cumsum([0] + [len(p) for p in paths]).astype(np.uint32)
pack.add("path_xy", np.vstack(paths).astype(np.float32).ravel(), np.float32)
pack.add("path_start", starts, np.uint32)
pack.add("path_cls", [m[0] for m in meta_paths], np.uint8)
pack.add("path_aadt", [m[1] for m in meta_paths], np.float32)
pack.add("path_kmh", [m[2] for m in meta_paths], np.float32)
pack.add("path_kind", [m[4] for m in meta_paths], np.uint8)

# static road/river dots = path points, ordered by their van der Corput rank within each line
rank_all, idx_all = [], []
for i, p in enumerate(paths):
    n = len(p)
    off = rng.random()
    rank_all.append((vdc(n) + off) % 1.0)
    idx_all.append(np.arange(starts[i], starts[i] + n, dtype=np.uint32))
rank_all = np.concatenate(rank_all)
idx_all = np.concatenate(idx_all)
order = np.argsort(rank_all, kind="stable")
kinds = np.repeat([m[4] for m in meta_paths], [len(p) for p in paths])
road_order = idx_all[order][kinds[idx_all[order]] == 0]
river_order = idx_all[order][kinds[idx_all[order]] == 1]
pack.add("road_dots", road_order, np.uint32)
pack.add("river_dots", river_order, np.uint32)
log("road dots:", len(road_order), "river dots:", len(river_order))

# railway dots (from geo.bin polylines) — every 60 m, vdc order
geo = json.load(open(os.path.join(BUILD, "geo.json"), encoding="utf-8"))
gbuf = open(os.path.join(BUILD, "geo.bin"), "rb").read()


def G(n):
    a = geo["arrays"][n]
    return np.frombuffer(gbuf, dtype=a["type"], count=a["length"], offset=a["offset"])


rxy, rst, rcl = G("rail_xy").reshape(-1, 2), G("rail_start"), G("rail_cls")
rpts, rcls, rrank = [], [], []
for i in range(len(rst) - 1):
    seg = rxy[rst[i]:rst[i + 1]]
    if len(seg) < 2:
        continue
    xy, _ = resample(seg, 0.06)
    rpts.append(xy)
    rcls.append(np.full(len(xy), rcl[i], np.uint8))
    rrank.append((vdc(len(xy)) + rng.random()) % 1)
rpts, rcls, rrank = np.vstack(rpts), np.concatenate(rcls), np.concatenate(rrank)
o = np.argsort(rrank, kind="stable")
pack.add("rail_dots_xy", rpts[o].astype(np.float32).ravel(), np.float32)
pack.add("rail_dots_cls", rcls[o], np.uint8)
log("rail dots:", len(rpts))

size = pack.save("flow", {"step": STEP, "real_vehicles_avg": round(total_real),
                          "speed_by_class": SPEED, "note": "path_kind 0 = road, 1 = river; for rivers path_aadt = relative size 0..1"})
log(f"flow.bin {size / 1e6:.1f} MB")

# ======================================================================= building lights
log("buildings -> lights")
r = shapefile.Reader(os.path.join(OSM, "gis_osm_buildings_a_free_1.shp"))
bx, by, ba = [], [], []
for shp in r.iterShapes():
    if not shp.bbox:
        continue
    x0, y0, x1, y1 = shp.bbox
    bx.append((x0 + x1) / 2)
    by.append((y0 + y1) / 2)
    ba.append((x1 - x0) * (y1 - y0) * 111000 * 60500)
bx, by = to_km(np.array(bx), np.array(by))
ba = np.array(ba)
keep = inside(bx, by)
bx, by, ba = bx[keep], by[keep], ba[keep]
perm = rng.permutation(len(bx))[: int(REGION.get("max_lights", 2_000_000))]  # cap for very large regions
bx, by, ba = bx[perm], by[perm], ba[perm]
lp = BinPack()
lp.add("xy", np.round(np.column_stack([bx, by]) * 100).astype(np.int16).ravel(), np.int16)  # 10 m units
lp.add("w", np.clip(np.log2(np.maximum(ba, 20) / 20) * 28, 0, 255).astype(np.uint8), np.uint8)
size = lp.save("lights", {"count": int(len(bx)), "xy_scale": 0.01,
                          "w_note": "w = 28*log2(footprint_m2/20), 0..255; random order (any prefix is an even sample)"})
log("building lights:", len(bx), f"lights.bin {size / 1e6:.1f} MB")
