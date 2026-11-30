"""Run the whole pipeline for one region.

    python tools/pipeline/build.py <region>            # fetch + build
    python tools/pipeline/build.py <region> --no-fetch # rebuild from existing downloads

Steps: fetch.py -> build_geo.py -> build_sim.py -> build_lod.py -> data/<region>/region.json
"""
import json
import os
import subprocess
import sys

HERE = os.path.dirname(os.path.abspath(__file__))

if __name__ == "__main__":
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    region = args[0] if args else "latvia"
    steps = ["fetch.py", "build_geo.py", "build_sim.py", "build_lod.py"]
    if "--no-fetch" in sys.argv:
        steps.remove("fetch.py")
    for step in steps:
        print(f"\n=== {step} {region}", flush=True)
        r = subprocess.run([sys.executable, os.path.join(HERE, step), region])
        if r.returncode:
            sys.exit(f"{step} failed")

    # region.json for the browser
    sys.argv = [sys.argv[0], region]
    from common import BUILD, REGION, extent_ll

    with open(os.path.join(BUILD, "geo.json"), encoding="utf-8") as f:
        geo = json.load(f)
    with open(os.path.join(BUILD, "sim.json"), encoding="utf-8") as f:
        sim = json.load(f)
    x0, y0, x1, y1 = geo["extent"]
    e = extent_ll()
    # default view: the country fills ~75 % of a 16:10 window (calibrated on the Latvia example)
    cx0, cy0, cx1, cy1 = geo.get("country_bbox", geo["extent"])
    W, H = cx1 - cx0, cy1 - cy0
    home = REGION.get("home_view") or {"x": round((cx0 + cx1) / 2 - 0.06 * W, 2), "y": round((cy0 + cy1) / 2, 2),
                                       "dist": round(max(W * 1.27, H * 2.23), 1), "yaw": 0, "pitch": 1.45, "aspect": 1.6}
    out = {
        "id": REGION["id"], "name": REGION["name"], "locale": REGION.get("locale", "en"),
        "center_ll": [(e[0] + e[2]) / 2, (e[1] + e[3]) / 2],
        "timezone": REGION.get("timezone", {"utc_offset": 0, "dst": "none"}),
        "extent_km": geo["extent"], "home_view": home, "main_airport": sim.get("main_airport"),
        "credits": REGION.get("credits", "© OpenStreetMap contributors (ODbL) · geoBoundaries (CC BY 4.0) · AWS Terrain Tiles · OurAirports"),
        "stats": {"cities": len(sim["cities"]), "city_population": sum(c["pop"] for c in sim["cities"])},
    }
    with open(os.path.join(BUILD, "region.json"), "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(f"\nDone: data/{region}/ — open http://127.0.0.1:8765/?region={region}")
