# Offline UK Map

A map of the whole United Kingdom that works with **no internet connection**:
England, Scotland, Wales and Northern Ireland, plus the Isle of Man and the
Channel Islands. It covers everything from the whole country down to
individual streets and buildings.

You download the data once while online. After that, everything runs from your
own computer: map tiles, labels, icons, search, route planning and the app
itself.

## Features

- **Directions** (`D`, or the arrow button in the search box). Plan routes by
  car, bike or on foot between two or more stops:
  - Or just type the whole route into the search box and press Enter:

    | You type | You get |
    |---|---|
    | `SW1A 1AA to BA1 1AA` (or just `SW1A1AA BA11AA`) | driving route between two postcodes |
    | `walk from Bath Abbey to BA2 4BA` | walking route |
    | `Oxford to Bath via Swindon and Chippenham` | route with stops in between |
    | `cycle York -> Harrogate then Ripon` | cycling route with several stops |
    | `directions to Cardiff`, `to EH1 1YZ by car` | destination filled in, you pick the start |
    | `from here to York` | starts at your GPS position, once you have one |

    Each place is looked up near the one before it, so `Cardiff to Newport`
    finds the Welsh Newport. The route shows as the first suggestion; ordinary
    search results are still listed underneath.
  - Type each stop (places, postcodes and grid references all work), or click
    the map to fill the next empty stop.
  - In any map popup, choose **Directions to here**, **From here** or
    **Add as stop**.
  - Drag the lettered pins to adjust a stop, use **+ Add stop** for more stops,
    and **⇅** to reverse the order.
  - You get the total time and distance, a breakdown for each leg, an estimated
    arrival time and turn-by-turn directions. Click a direction to zoom to it.
  - Car routes follow one-way streets and speed limits, and use car ferries
    where OpenStreetMap marks them. Bike routes avoid major roads where
    reasonable. Walking routes use footpaths, bridleways and steps.
  - Times assume typical speeds; there is no live traffic.
- **Grab sheet.** Once a route is planned, **Grab sheet** opens a black-and-white
  version to print or save as a PDF, for when there is no power. It has a map,
  every turn with its grid reference and the bearing to the next one, a backup
  route that avoids the main one where it can, and water, medical help, food,
  fuel, shelter and tools close to the route. Bearings are from grid north; in
  Northern Ireland and the Channel Islands positions are lat/lon and bearings
  are from true north.
- **Where am I?** (`W`). Works out your position without GPS, in two ways:
  - *What I can see*: set roughly where you are, then add what's around you (a
    church, a stream, a road number or street name on a sign) and how far away it
    seems. Everywhere that fits is shaded, with the best spots listed.
  - *Compass bearings*: pick two or more landmarks on the map and enter the bearing
    from you to each. You get a grid reference and the likely margin of error, which
    allows for about 3° of error in each bearing.

  Both depend on what OpenStreetMap has recorded. Treat the answer as a strong hint,
  and check it against what's around you.
- **What can I get to?** (`T`, or **Reach from here** in any map popup). Pick a
  start, a way of travelling and a limit (15 minutes to 2 hours). The map shades
  everywhere you can reach and lists the nearest water, medical help, food, fuel,
  shelter and tools, with travel times. Click one to see it, then
  **Directions to here**. Times are the fastest possible; Directions may take a
  little longer because it prefers quieter streets and paths for walking and cycling.
- **Resources** (`R`). Show water, medical, food, fuel, shelter and tools on the
  map. In busy areas you may need to zoom in first. This is a snapshot of
  OpenStreetMap: places may have closed or be missing, and springs are untreated.
- **Full detail everywhere.** Roads, streets, paths, buildings, rivers, woods,
  parks, shops, pubs, stations and other points of interest (OpenStreetMap
  data). You can zoom in to street level.
- **Offline search** (type `/` to jump to the search box), covering:
  - about 110,000 named places: towns, villages, hills, lochs, rivers,
    castles and stations, with county shown so you can tell the different
    Newports apart. Places near where you're looking come first.
  - all 1.84 million UK postcodes: full (`SW1A 1AA`), partial (`M1 1`) or
    district only (`EH1`)
  - OS grid references: `NN 166 712`, `SU3715`, or 6, 8 or 10 figures
  - Plus Codes: `9C3W9QCJ+2V`, or short with a place, `9QCJ+2V Reading`. A short
    code on its own is taken as the one closest to the middle of the map
  - coordinates, for example `51.501, -0.142`
- **OS grid references** are shown live under the cursor, in every popup and
  for saved places. Click the readout to copy it. Northern Ireland uses the
  Irish Grid, so it shows lat/lon only.
- **Click anywhere** to see coordinates, grid reference, Plus Code and, for peaks,
  height.
- **Measure distance** (`M`). Click points along a route and drag them to
  adjust. The total shows in km and miles.
- **Saved places** (`S`). Star any spot, rename or delete it, and export the
  list as GPX for a GPS device or another app. Saved places are kept in your
  browser.
- **My location.** This needs a device with a GPS receiver. Laptops without
  GPS normally find their position from Wi-Fi, which needs the internet.
- **Five map styles:** Light, White, Greyscale, Dark and Night.
- The app remembers where you were and puts your position in the URL, so you
  can bookmark a view.

## Setup (once, while online)

You need [Node.js](https://nodejs.org) 22.13 or newer.

1. Double-click **`setup-data.bat`**, or run `npm run setup-data`.
   This downloads about 5.7 GB and keeps about 4.2 GB on disk:

   | Part | Kept on disk | Source |
   |---|---|---|
   | UK map, zoom 0–15 | ≈3.2 GB | latest OpenStreetMap build from Protomaps |
   | Routing network | ≈780 MB | built from OpenStreetMap road data (Geofabrik, 2.3 GB download, deleted afterwards) |
   | Resource index | ≈14 MB | built from the UK map, no download |
   | Search database | ≈160 MB | GeoNames places and postcodes |
   | Fonts and icons | ≈12 MB | Protomaps basemap assets |

   Building the routing network takes several minutes and a few GB of free
   memory. If a download is interrupted, run the setup again and it picks up
   where it stopped. To redo only one part, use for example
   `setup-data.bat --only=routing --force`.

2. Double-click **`start.bat`**, or run `npm start`. This opens
   http://localhost:8765 in your browser.

From then on, `start.bat` is all you need. You don't need wifi or mobile data.

Already set up, but the resource index is missing? Run
`setup-data.bat --only=resources`. It takes a few seconds and needs no internet.

### A smaller download

`setup-data.bat --maxzoom=14` keeps nearly everything but leaves out the most
detailed street level and takes much less space. You can still zoom in all
the way; the detail stops getting finer.
`setup-data.bat --dry-run` shows the size without downloading anything.

### Keeping the data out of OneDrive

The data lives in `data\` by default. If this folder is synced (for example
OneDrive), create a file called `data-dir.txt` next to `start.bat` containing
just a folder path, such as `C:\OfflineMapData`. Then run the setup. Both
scripts will use that folder. The environment variable `OFFLINE_MAP_DATA`
works too.

### Updating the map

`setup-data.bat --only=map,routing --force` downloads a fresh copy of the
OpenStreetMap data and rebuilds the resource index and routing network. New road data is
published every day.

## Using it on a phone or tablet

Run `start.bat --lan`, or `npm start -- --lan`. The console then prints an
address like `http://192.168.1.20:8765` that you can open on any device on
the same Wi-Fi, such as a home network or a laptop hotspot with no internet.
Browsers only allow location access on `localhost` or https, so the
"my location" button won't work from another device this way.

## How it works

```
setup-data.mjs ──► data/uk.pmtiles     vector tiles for the UK bounding box
                   data/search.db       SQLite: places (FTS5) + postcodes
                   data/resources.db    SQLite: water, medical, food, fuel, shelter, tools
                   data/routing/        road graph: junctions, segments, shapes, spatial grid
                   data/assets/         glyph PBFs + sprite sheets
server.mjs     ──► serves the app, the tiles (HTTP range requests), /api/search, /api/route,
                   /api/sheet, /api/reach, /api/locate and /api/resources
router.mjs     ──► A* route finding (runs in a worker thread) + turn-by-turn steps
reach.mjs      ──► everywhere within a time limit: shaded areas + nearest resources
locate.mjs     ──► "Where am I?" from what you can see (bearings: public/resection.js)
map-tiles.mjs  ──► reads features straight from the map's tiles
sheet.mjs      ──► data for the grab sheet: route, backup route, places on the way
public/        ──► MapLibre GL + Protomaps basemap style, osgrid.js (WGS84 ⇄ OSGB36),
                   plus-code.js (Plus Codes, by formula),
                   route-query.js (typed routes like "A to B via C")
```

- The map extract (`scripts/lib/pmtiles-extract.mjs`) is plain Node. It reads
  the planet-wide Protomaps archive with HTTP range requests and downloads only
  the tiles inside the UK box. It needs no separate programs.
- The routing network (`scripts/lib/build-routing.mjs`) is built by a small
  OpenStreetMap `.osm.pbf` reader written in plain Node (`osm-pbf.mjs`). Road
  rules come from OSM tags: highway type, `oneway`, `maxspeed` (including UK
  national speed limits), `access`, `motor_vehicle`, `bicycle`, `foot` and
  ferry routes.
- Search uses Node's built-in SQLite, so there are no native modules to
  compile.
- The only runtime libraries are `maplibre-gl`, `pmtiles` and
  `@protomaps/basemaps`, served from `node_modules`.

## Credits and licences

- Map data © [OpenStreetMap](https://www.openstreetmap.org/copyright)
  contributors, ODbL. Tiles are built by [Protomaps](https://protomaps.com);
  road data extracts come from [Geofabrik](https://download.geofabrik.de).
- Places and postcodes: [GeoNames](https://www.geonames.org) (CC BY 4.0).
  Postcode locations contain Ordnance Survey, Royal Mail and ONS data, Crown
  copyright and database right (Open Government Licence).
- [MapLibre GL JS](https://maplibre.org) (BSD-3). Noto Sans fonts (SIL OFL).
