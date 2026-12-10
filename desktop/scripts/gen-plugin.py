# Writes the four NexSat MMGIS tool plugins (plugin.json + tool module) under mmgis-plugin/nexsat/tools.
# Run from the desktop folder: python scripts/gen-plugin.py
import json
import os

BASE = "mmgis-plugin/nexsat/tools"
TOOLS = [
    ("NexSatFiles", "folder-open-outline", 2001, "NexSat files and reports", ["files", "reports"],
     "Add layers from basemaps, NASA daily imagery, NexSat and public feeds or an address, and open local GeoTIFF, GeoJSON, CSV, GPX, KML, RTZ and PDF files."),
    ("NexSatRaster", "image-filter-hdr", 2002, "NexSat raster analysis", ["raster"],
     "Band picker, stretch, histogram, pixel inspector, NDVI, NDWI, EVI and band formulas for GeoTIFF and COG layers."),
    ("NexSatCatalogue", "satellite-variant", 2003, "NexSat catalogue", ["stac"],
     "Search STAC catalogues (Earth Search, Planetary Computer, NexSat) and add scenes to the map."),
    ("NexSatServer", "server-network", 2004, "NexSat server tools", ["server", "agent"],
     "Run NexSat server and GPU tools: outlines, field analysis, ship detection, gas plumes, change maps, mosaics and the agent."),
]

for name, icon, priority, title, tabs, desc in TOOLS:
    folder = os.path.join(BASE, name)
    os.makedirs(folder, exist_ok=True)
    manifest = {
        "id": "nexsat-" + name.lower(),
        "version": "0.4.0",
        "type": "tool",
        "name": name,
        "defaultIcon": icon,
        "description": desc,
        "descriptionFull": {
            "title": desc + " Runs inside the NexSat Desktop app. Satellite-derived values are estimates.",
            "example": {},
        },
        "hasVars": False,
        "expandable": True,
        "toolbarPriority": priority,
        "paths": {name + "Tool": "./" + name + "Tool"},
        "author": "NexSat Desktop",
        "license": "Apache-2.0",
    }
    with open(os.path.join(folder, "plugin.json"), "w", encoding="utf-8", newline="\n") as f:
        json.dump(manifest, f, indent=4)
        f.write("\n")
    with open(os.path.join(folder, name + "Tool.js"), "w", encoding="utf-8", newline="\n") as f:
        f.write("import { makeTool } from '../../lib/mount'\n\n")
        f.write("const %sTool = makeTool('%s', %s)\n\n" % (name, title, json.dumps(tabs)))
        f.write("export default %sTool\n" % name)
    print("wrote", folder)
