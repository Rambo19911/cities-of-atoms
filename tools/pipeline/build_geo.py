"""Step 2 — geography -> data/<region>/geo.bin + geo.json

    python tools/pipeline/build_geo.py <region>

Outputs (map km, see common.py):
  coast_xy, border_xy   points along the coastline / land border (optional "coast & border" layer)
  rail_xy/_start/_cls   railway polylines (0 rail, 1 narrow gauge, 2 tram)
  height                1 km elevation grid (metres), sampled by every shader and moving object
  meta.stations         OSM railway stations (used to auto-generate train lines)
Caches for later steps (.cache/<region>/): road_edges.pkl (road graph), rail_raw.pkl, places.json.
"""
import json
import math
import os
import pickle
from collections import Counter

import numpy as np
import shapefile
import shapely
from shapely.geometry import LineString, shape
from shapely.ops import unary_union

from common import (CACHE, DOWNLOADS, OSM, REGION, BinPack, country_shape, extent_ll, lines_of, log_factory, merge_lines,
                    project_geom, resample, to_km, to_ll)

log = log_factory()


def read_shp(name, fclasses=None, fields=("fclass", "name")):
    """Read a Geofabrik shapefile -> [(shapely geometry lon/lat, record dict)]."""
    r = shapefile.Reader(os.path.join(OSM, f"gis_osm_{name}_free_1.shp"), encoding="utf-8", encodingErrors="replace")
    names = [f[0] for f in r.fields[1:]]
    idx = {f: names.index(f) for f in fields if f in names}
    out = []
    for sr in r.iterShapeRecords():
        rec = sr.record
        if fclasses is not None and rec[idx["fclass"]] not in fclasses:
            continue
        if sr.shape.shapeType == 0:
            continue
        out.append((shape(sr.shape.__geo_interface__), {f: rec[i] for f, i in idx.items()}))
    return out


# ------------------------------------------------------------------ extent and borders
e = extent_ll()
ex, ey = to_km([e[0], e[2], e[0], e[2]], [e[1], e[1], e[3], e[3]])
XMIN, XMAX, YMIN, YMAX = float(min(ex)), float(max(ex)), float(min(ey)), float(max(ey))
country = project_geom(country_shape()).simplify(0.05)
ll_box = shapely.box(e[0] - 1, e[1] - 1, e[2] + 1, e[3] + 1)
nbs = []
for iso in REGION.get("neighbors", []):
    p = os.path.join(DOWNLOADS, f"gb-{iso}-ADM0.geojson")
    if os.path.exists(p):
        with open(p, encoding="utf-8") as f:
            nbs += [shapely.make_valid(shape(ft["geometry"])).intersection(ll_box) for ft in json.load(f)["features"]]
neighbors = project_geom(unary_union(nbs)).buffer(1.0) if nbs else shapely.Point(1e9, 1e9).buffer(1)
shapely.prepare(neighbors)
log("extent km", round(XMIN), round(YMIN), round(XMAX), round(YMAX), "area km2", round(country.area))

coast, border = [], []
for ln in lines_of(country):
    for x, y in resample(list(ln.coords), 0.45):
        (border if shapely.contains_xy(neighbors, x, y) else coast).append((x, y))
log("coast points", len(coast), "border points", len(border))

pack = BinPack()
pack.add("coast_xy", np.array(coast).ravel(), np.float32)
pack.add("border_xy", np.array(border).ravel(), np.float32)

# ------------------------------------------------------------------ roads -> graph cache (used by build_lod.py)
RCLS = {"motorway": 0, "motorway_link": 0, "trunk": 1, "trunk_link": 1, "primary": 2, "primary_link": 2,
        "secondary": 3, "secondary_link": 3, "tertiary": 4, "tertiary_link": 4}
roads = read_shp("roads", set(RCLS), fields=("fclass", "name", "ref", "oneway"))
vcount = Counter()
for g, rec in roads:
    for ln in lines_of(g):
        cs = [(round(x, 7), round(y, 7)) for x, y in ln.coords]
        vcount.update(cs)
        vcount[cs[0]] += 2
        vcount[cs[-1]] += 2
edges = []
for g, rec in roads:
    for ln in lines_of(g):
        cs = [(round(x, 7), round(y, 7)) for x, y in ln.coords]
        cur = [cs[0]]
        for v in cs[1:]:
            cur.append(v)
            if vcount[v] > 1:  # split ways at shared vertices (junctions)
                arr = np.array(cur)
                x, y = to_km(arr[:, 0], arr[:, 1])
                xy = np.asarray(LineString(np.column_stack([x, y])).simplify(0.02).coords, dtype=np.float32)
                edges.append({"a": cur[0], "b": cur[-1], "xy": xy, "cls": RCLS[rec["fclass"]], "ref": rec.get("ref") or "",
                              "oneway": rec.get("oneway") or "B", "len": float(LineString(xy).length)})
                cur = [v]
with open(os.path.join(CACHE, "road_edges.pkl"), "wb") as f:
    pickle.dump(edges, f)
log("road ways", len(roads), "graph edges", len(edges))

# ------------------------------------------------------------------ railways
RAILC = {"rail": 0, "narrow_gauge": 1, "tram": 2}
rail = read_shp("railways", set(RAILC))
groups = {}
for g, rec in rail:
    groups.setdefault(RAILC[rec["fclass"]], []).append(project_geom(g))
rlines, rcls = [], []
for c, gs in groups.items():
    for ln in merge_lines(gs):
        if ln.length >= (0.3 if c == 2 else 0.8):
            rlines.append(np.asarray(ln.simplify(0.02).coords, dtype=np.float32))
            rcls.append(c)
pack.add("rail_xy", np.vstack(rlines).ravel(), np.float32)
pack.add("rail_start", np.cumsum([0] + [len(l) for l in rlines]), np.uint32)
pack.add("rail_cls", rcls, np.uint8)
with open(os.path.join(CACHE, "rail_raw.pkl"), "wb") as f:
    pickle.dump([(RAILC[rec["fclass"]], np.asarray(project_geom(g).coords, dtype=np.float64))
                 for g, rec in rail if g.geom_type == "LineString"], f)
log("rail polylines", len(rlines), dict(Counter(rcls)))

stations = []
for g, rec in read_shp("transport", {"railway_station", "railway_halt"}):
    p = project_geom(g if g.geom_type == "Point" else g.centroid)
    stations.append({"name": rec["name"], "x": round(p.x, 3), "y": round(p.y, 3)})

# OSM places — fallback city list when the region has no cities.json
places = []
for g, rec in read_shp("places", {"national_capital", "city", "town"}, fields=("fclass", "name", "population")):
    places.append({"name": rec["name"], "type": {"national_capital": "capital"}.get(rec["fclass"], rec["fclass"]),
                   "population": int(rec["population"] or 0), "lat": g.y, "lon": g.x})
with open(os.path.join(CACHE, "places.json"), "w", encoding="utf-8") as f:
    json.dump(places, f, ensure_ascii=False)

# ------------------------------------------------------------------ 1 km elevation grid
T = np.load(os.path.join(CACHE, "terrain.npz"))
ELEV, TZ, TX0, TY0 = T["elev"], int(T["z"]), int(T["x0"]), int(T["y0"])
gx, gy = np.arange(XMIN, XMAX + 1, 1.0), np.arange(YMIN, YMAX + 1, 1.0)
GX, GY = np.meshgrid(gx, gy)
lon, lat = to_ll(GX.ravel(), GY.ravel())
n = 2 ** TZ
px = ((np.asarray(lon) + 180) / 360 * n - TX0) * 256 - 0.5
py = ((1 - np.arcsinh(np.tan(np.radians(lat))) / math.pi) / 2 * n - TY0) * 256 - 0.5
x0 = np.clip(np.floor(px).astype(int), 0, ELEV.shape[1] - 2)
y0 = np.clip(np.floor(py).astype(int), 0, ELEV.shape[0] - 2)
fx, fy = np.clip(px - x0, 0, 1), np.clip(py - y0, 0, 1)
h = (ELEV[y0, x0] * (1 - fx) * (1 - fy) + ELEV[y0, x0 + 1] * fx * (1 - fy) + ELEV[y0 + 1, x0] * (1 - fx) * fy
     + ELEV[y0 + 1, x0 + 1] * fx * fy)
land = country.buffer(1.5)
shapely.prepare(land)
h = np.where(shapely.contains_xy(land, GX.ravel(), GY.ravel()), np.clip(h, 0, 9000), 0)
pack.add("height", np.round(h), np.uint16)
log("height grid", len(gx), "x", len(gy), "max m", int(h.max()))

size = pack.save("geo", {"extent": [XMIN, YMIN, XMAX, YMAX], "country_bbox": [round(v, 2) for v in country.bounds], "height": {"x0": XMIN, "y0": YMIN, "step": 1.0, "nx": len(gx), "ny": len(gy)},
                         "stations": stations, "rail_classes": {"0": "rail", "1": "narrow_gauge", "2": "tram"}})
log(f"geo.bin {size / 1e6:.1f} MB")
