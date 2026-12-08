"""Make the bundled sample: a small Sentinel-2 L2A clip (Copernicus open data via Earth Search), as a COG.
Usage: python scripts/make-sample.py <out.tif>"""
import json, sys, urllib.request
import numpy as np
import rasterio
from rasterio.windows import from_bounds
from rasterio.warp import transform_bounds
from rasterio.enums import Resampling
from rasterio.shutil import copy as rio_copy

out = sys.argv[1]
lon, lat, half = 74.87, 24.47, 0.025          # farmland near Neemuch, Madhya Pradesh, India (about 5 km square)
body = {"collections": ["sentinel-2-l2a"], "bbox": [lon - half, lat - half, lon + half, lat + half],
        "datetime": "2025-10-01T00:00:00Z/2026-03-31T23:59:59Z", "limit": 50,
        "query": {"eo:cloud_cover": {"lt": 5}}}
req = urllib.request.Request("https://earth-search.aws.element84.com/v1/search", json.dumps(body).encode(),
                             {"Content-Type": "application/json"})
feats = json.load(urllib.request.urlopen(req, timeout=60))["features"]
feats = [f for f in feats if f["properties"].get("earthsearch:boa_offset_applied")]
feats.sort(key=lambda f: f["properties"]["eo:cloud_cover"])
def covers(f):
    ring = f["geometry"]["coordinates"][0] if f["geometry"]["type"] == "Polygon" else f["geometry"]["coordinates"][0][0]
    xs = [c[0] for c in ring]; ys = [c[1] for c in ring]
    # quick test: all four bbox corners inside the footprint polygon (ray casting)
    def inside(x, y):
        n, j, ok = len(ring), len(ring) - 1, False
        for i in range(n):
            xi, yi = ring[i][:2]; xj, yj = ring[j][:2]
            if (yi > y) != (yj > y) and x < (xj - xi) * (y - yi) / (yj - yi) + xi:
                ok = not ok
            j = i
        return ok
    return all(inside(x, y) for x in (lon - half, lon + half) for y in (lat - half, lat + half))
feats = [f for f in feats if covers(f)]
it = feats[0]
print("scene", it["id"], it["properties"]["datetime"], "cloud", it["properties"]["eo:cloud_cover"])
bands = [("blue", "B02 Blue"), ("green", "B03 Green"), ("red", "B04 Red"), ("nir", "B08 NIR"), ("swir16", "B11 SWIR 1")]
with rasterio.open(it["assets"]["red"]["href"]) as ref:
    crs = ref.crs
    b = transform_bounds("EPSG:4326", crs, lon - half, lat - half, lon + half, lat + half)
    win = from_bounds(*b, ref.transform).round_offsets().round_lengths()
    transform = ref.window_transform(win)
    h, w = int(win.height), int(win.width)
arr = np.zeros((len(bands), h, w), "uint16")
for i, (a, _) in enumerate(bands):
    with rasterio.open(it["assets"][a]["href"]) as src:
        bw = from_bounds(*b, src.transform)
        arr[i] = src.read(1, window=bw, out_shape=(h, w), resampling=Resampling.bilinear)
prof = dict(driver="GTiff", width=w, height=h, count=len(bands), dtype="uint16", crs=crs, transform=transform,
            nodata=0, tiled=True, blockxsize=256, blockysize=256, compress="deflate")
tmp = out + ".tmp.tif"
dt = it["properties"]["datetime"]
with rasterio.open(tmp, "w", **prof) as dst:
    dst.write(arr)
    for i, (_, d) in enumerate(bands, 1):
        dst.set_band_description(i, d)
    dst.update_tags(TIFFTAG_DATETIME=dt[:19].replace("-", ":").replace("T", " "), ACQUISITION_DATETIME=dt,
                    SOURCE=f"Sentinel-2 L2A {it['id']} via Earth Search (Copernicus open data, contains modified Copernicus Sentinel data)",
                    SCALE="reflectance = value / 10000 (BOA offset already applied)")
    dst.build_overviews([2, 4], Resampling.average)
rio_copy(tmp, out, driver="COG", compress="deflate")
import os; os.remove(tmp)
with rasterio.open(out) as s:
    print(out, s.width, s.height, s.count, s.crs, s.res, s.overviews(1), s.tags())
