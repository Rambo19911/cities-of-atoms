"""Step 1 — download raw data for a region (skips files that already exist).

    python tools/pipeline/fetch.py <region>

Downloads into .downloads/<region>/ (git-ignored):
  * OpenStreetMap shapefile extract from Geofabrik  (region.json -> geofabrik, e.g. "europe/latvia")
  * country + neighbour borders from geoBoundaries   (region.json -> iso3, neighbors)
  * elevation tiles from AWS Terrain Tiles (terrarium) -> .cache/<region>/terrain.npz
  * OurAirports airports/runways CSV (used when the region has no aviation.json)
"""
import math
import os
import time
import zipfile

import numpy as np
import requests

from common import CACHE, DOWNLOADS, OSM, REGION, extent_ll, log_factory

log = log_factory()
S = requests.Session()
S.headers["User-Agent"] = "atom-map-pipeline/1.0"


def get(url, path, stream=False):
    if os.path.exists(path) and os.path.getsize(path) > 0:
        return path
    log("download", url)
    r = S.get(url, timeout=600, stream=True)
    r.raise_for_status()
    tmp = path + ".part"
    with open(tmp, "wb") as f:
        for chunk in r.iter_content(1 << 20):
            f.write(chunk)
    os.replace(tmp, path)
    return path


def geoboundaries(iso3, level="ADM0", simplified=False):
    path = os.path.join(DOWNLOADS, f"gb-{iso3}-{level}.geojson")
    if os.path.exists(path):
        return path
    meta = S.get(f"https://www.geoboundaries.org/api/current/gbOpen/{iso3}/{level}/", timeout=60).json()
    url = meta["simplifiedGeometryGeoJSON" if simplified else "gjDownloadURL"]
    return get(url, path)


def osm_extract():
    region = REGION["geofabrik"]
    name = region.split("/")[-1]
    z = get(f"https://download.geofabrik.de/{region}-latest-free.shp.zip", os.path.join(DOWNLOADS, f"{name}-latest-free.shp.zip"))
    if not os.path.exists(os.path.join(OSM, "gis_osm_roads_free_1.shp")):
        log("unzip", os.path.basename(z))
        with zipfile.ZipFile(z) as zf:
            zf.extractall(OSM)


def tile_xy(lon, lat, z):
    n = 2 ** z
    return (lon + 180) / 360 * n, (1 - math.asinh(math.tan(math.radians(lat))) / math.pi) / 2 * n


def terrain():
    out = os.path.join(CACHE, "terrain.npz")
    if os.path.exists(out):
        return
    from PIL import Image
    e = extent_ll()
    z = REGION.get("terrain_zoom")
    if not z:  # largest zoom with at most ~120 tiles
        for z in range(9, 3, -1):
            x0, y1 = tile_xy(e[0], e[1], z)
            x1, y0 = tile_xy(e[2], e[3], z)
            if (int(x1) - int(x0) + 1) * (int(y1) - int(y0) + 1) <= 120:
                break
    x0, y1 = tile_xy(e[0], e[1], z)
    x1, y0 = tile_xy(e[2], e[3], z)
    xs, ys = range(int(x0), int(x1) + 1), range(int(y0), int(y1) + 1)
    tdir = os.path.join(DOWNLOADS, "terrain", f"z{z}")
    os.makedirs(tdir, exist_ok=True)
    elev = np.zeros((len(ys) * 256, len(xs) * 256), dtype=np.float32)
    for i, x in enumerate(xs):
        for j, y in enumerate(ys):
            p = get(f"https://s3.amazonaws.com/elevation-tiles-prod/terrarium/{z}/{x}/{y}.png", os.path.join(tdir, f"{x}_{y}.png"))
            im = np.asarray(Image.open(p).convert("RGB")).astype(np.float32)
            # terrarium encoding: metres = R*256 + G + B/256 - 32768
            elev[j * 256:(j + 1) * 256, i * 256:(i + 1) * 256] = im[..., 0] * 256 + im[..., 1] + im[..., 2] / 256 - 32768
    np.savez_compressed(out, elev=elev, z=z, x0=xs[0], y0=ys[0])
    log(f"terrain z{z}: {len(xs) * len(ys)} tiles")


def ourairports():
    d = os.path.join(DOWNLOADS, "ourairports")
    os.makedirs(d, exist_ok=True)
    for n in ("airports.csv", "runways.csv"):
        get(f"https://davidmegginson.github.io/ourairports-data/{n}", os.path.join(d, n))


if __name__ == "__main__":
    geoboundaries(REGION["iso3"])
    for nb in REGION.get("neighbors", []):
        try:
            geoboundaries(nb, simplified=True)
        except Exception as ex:  # neighbours are only used to tell coast from land border
            log("skip neighbour", nb, ex)
    osm_extract()
    terrain()
    ourairports()
    log("done")
