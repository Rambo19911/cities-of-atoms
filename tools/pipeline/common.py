"""Shared helpers for the data pipeline: region config, projection, paths, binary packing.

Every script takes the region id as its first argument (default: "latvia"):

    python tools/pipeline/build_geo.py latvia

Coordinate system used everywhere (pipeline and browser):
  * source: WGS84 lon/lat (EPSG:4326)
  * projected with the region's CRS (region.json -> projection.crs), or "auto" = a transverse Mercator
    centred on the region, then shifted by projection.origin so the region sits around (0, 0)
  * map units: kilometres, x = east, y = north
"""
import json
import math
import os
import sys

import numpy as np
from pyproj import Transformer

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
REGION_ID = sys.argv[1] if len(sys.argv) > 1 and not sys.argv[1].startswith("-") else os.environ.get("ATOM_REGION", "latvia")
REGION_DIR = os.path.join(ROOT, "regions", REGION_ID)
DOWNLOADS = os.path.join(ROOT, ".downloads", REGION_ID)   # large raw downloads (git-ignored)
CACHE = os.path.join(ROOT, ".cache", REGION_ID)           # intermediate files (git-ignored)
BUILD = os.path.join(ROOT, "data", REGION_ID)             # what the browser loads
OSM = os.path.join(DOWNLOADS, "osm")

if not os.path.exists(os.path.join(REGION_DIR, "region.json")):
    sys.exit(f"regions/{REGION_ID}/region.json not found — see docs/ADAPTING.md")
with open(os.path.join(REGION_DIR, "region.json"), encoding="utf-8") as f:
    REGION = json.load(f)
for d in (DOWNLOADS, CACHE, BUILD):
    os.makedirs(d, exist_ok=True)


def region_input(key):
    """Path of an optional input file (region.json -> inputs, default "<key>.json"), or None if absent."""
    name = (REGION.get("inputs") or {}).get(key, f"{key}.json")
    p = os.path.join(REGION_DIR, name)
    return p if os.path.exists(p) else None


def load_input(key):
    p = region_input(key)
    if not p:
        return None
    with open(p, encoding="utf-8") as f:
        return json.load(f)


def country_shape():
    """Country polygon (lon/lat) from geoBoundaries ADM0."""
    from shapely.geometry import shape
    from shapely.ops import unary_union
    p = os.path.join(DOWNLOADS, f"gb-{REGION['iso3']}-ADM0.geojson")
    with open(p, encoding="utf-8") as f:
        gj = json.load(f)
    return unary_union([shape(ft["geometry"]) for ft in gj["features"]])


def extent_ll():
    """Map extent (lon_min, lat_min, lon_max, lat_max): region.json -> extent, or country bbox + margin."""
    if REGION.get("extent"):
        return tuple(REGION["extent"])
    x0, y0, x1, y1 = country_shape().bounds
    mx, my = (x1 - x0) * 0.12 + 0.3, (y1 - y0) * 0.12 + 0.3
    return (x0 - mx, y0 - my, x1 + mx, y1 + my)


def _make_transformers():
    proj = REGION.get("projection") or {"crs": "auto"}
    if proj.get("crs", "auto") == "auto":
        e = extent_ll()
        lon0, lat0 = (e[0] + e[2]) / 2, (e[1] + e[3]) / 2
        crs = f"+proj=tmerc +lat_0={lat0:.4f} +lon_0={lon0:.4f} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m +no_defs"
        origin = (0.0, 0.0)
    else:
        crs = proj["crs"]
        origin = tuple(proj.get("origin", (0, 0)))
    return (Transformer.from_crs("EPSG:4326", crs, always_xy=True),
            Transformer.from_crs(crs, "EPSG:4326", always_xy=True), origin)


_fwd = _inv = _origin = None


def _tf():
    global _fwd, _inv, _origin
    if _fwd is None:
        _fwd, _inv, _origin = _make_transformers()
    return _fwd, _inv, _origin


def to_km(lon, lat):
    """lon/lat (scalars or arrays) -> map km."""
    fwd, _, (ox, oy) = _tf()
    e, n = fwd.transform(lon, lat)
    return (np.asarray(e) - ox) / 1000.0, (np.asarray(n) - oy) / 1000.0


def to_ll(x, y):
    """map km -> lon/lat."""
    _, inv, (ox, oy) = _tf()
    return inv.transform(np.asarray(x) * 1000.0 + ox, np.asarray(y) * 1000.0 + oy)


def project_geom(geom):
    """shapely geometry lon/lat -> map km."""
    from shapely.ops import transform
    return transform(lambda x, y, z=None: to_km(x, y), geom)


class BinPack:
    """Collects typed arrays into one .bin file plus a JSON manifest with offsets.

    In the browser: new Float32Array(buffer, offset, length) etc. Offsets are 4-byte aligned.
    """

    def __init__(self):
        self.parts, self.manifest, self.offset = [], {}, 0

    def add(self, name, arr, dtype):
        a = np.ascontiguousarray(np.asarray(arr, dtype=dtype))
        pad = (-self.offset) % 4
        if pad:
            self.parts.append(b"\0" * pad)
            self.offset += pad
        self.manifest[name] = {"offset": self.offset, "length": int(a.size), "type": np.dtype(dtype).name}
        self.parts.append(a.tobytes())
        self.offset += a.nbytes

    def save(self, basename, meta=None):
        with open(os.path.join(BUILD, basename + ".bin"), "wb") as f:
            for p in self.parts:
                f.write(p)
        out = {"arrays": self.manifest, "bytes": self.offset, **(meta or {})}
        with open(os.path.join(BUILD, basename + ".json"), "w", encoding="utf-8") as f:
            json.dump(out, f, ensure_ascii=False, separators=(",", ":"))
        return self.offset


def write_json(name, obj):
    p = os.path.join(BUILD, name)
    with open(p, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, separators=(",", ":"))
    return os.path.getsize(p)


def log_factory():
    import time
    t0 = time.time()

    def log(*a):
        print(f"[{time.time() - t0:6.1f}s]", *a, flush=True)
    return log


def resample(coords, step):
    """Polyline -> evenly spaced points (N, 2) with spacing ~step km."""
    xy = np.asarray(coords, dtype=np.float64)
    seg = np.hypot(np.diff(xy[:, 0]), np.diff(xy[:, 1]))
    cum = np.concatenate([[0], np.cumsum(seg)])
    n = max(2, int(round(cum[-1] / step)) + 1)
    s = np.linspace(0, cum[-1], n)
    return np.column_stack([np.interp(s, cum, xy[:, 0]), np.interp(s, cum, xy[:, 1])])


def lines_of(g):
    """Flatten any shapely geometry into a list of LineStrings."""
    if g.is_empty:
        return []
    if g.geom_type == "LineString":
        return [g]
    if g.geom_type in ("Polygon", "MultiPolygon"):
        return lines_of(g.boundary)
    out = []
    for p in getattr(g, "geoms", []):
        out.extend(lines_of(p))
    return out


def merge_lines(gs):
    """Merge many LineStrings into the longest possible continuous lines."""
    from shapely.geometry import MultiLineString
    from shapely.ops import linemerge, unary_union
    u = unary_union(gs)
    if u.geom_type == "LineString":
        return [u]
    parts = lines_of(u)
    return lines_of(linemerge(MultiLineString(parts))) if parts else []


def great_circle(lat1, lon1, lat2, lon2):
    """(initial bearing degrees, distance km)"""
    p1, p2 = math.radians(lat1), math.radians(lat2)
    dl = math.radians(lon2 - lon1)
    brg = math.degrees(math.atan2(math.sin(dl) * math.cos(p2), math.cos(p1) * math.sin(p2) - math.sin(p1) * math.cos(p2) * math.cos(dl))) % 360
    a = math.sin((p2 - p1) / 2) ** 2 + math.cos(p1) * math.cos(p2) * math.sin(dl / 2) ** 2
    return brg, 6371 * 2 * math.asin(math.sqrt(a))


def load_cities():
    """Cities with population: regions/<region>/cities.json, or OSM places that carry a population tag."""
    data = load_input("cities")
    if data:
        return data["cities"]
    with open(os.path.join(CACHE, "places.json"), encoding="utf-8") as f:
        places = [p for p in json.load(f) if p["population"] > 0]
    return sorted(places, key=lambda p: -p["population"])
