# Graticula

[Open the live demo](https://videogameoutlaw.github.io/graticula/)

Graticula is a geospatial engine and map workbench in strict TypeScript, with no runtime dependencies and no downloaded data: the planet, country, streets and terrain are all generated.

> Built by Claude Opus 5.5, published as an experiment.

![A chart of an invented island country with provinces, relief tints, rivers, roads and town names inside a black and white minute border](docs/country.png)

| Projections | Routing | Terrain |
| --- | --- | --- |
| ![An invented planet on Winkel tripel with Tissot ellipses](docs/projections.png) | ![A city street map with Dijkstra's search frontier and the route](docs/routing.png) | ![Shaded relief with contours, streams and a highlighted watershed](docs/terrain.png) |

The pictures above were drawn by the workbench's own code on a small software canvas (`test/support/softcanvas.ts`), not by a browser.

## Features

- **Geodesy.** Geodesics on any ellipsoid of revolution (direct, inverse, reduced length, area under the line, polygon area), rhumb lines, geocentric and topocentric frames, UTM, UPS, MGRS, seven-parameter datum shifts, bicubic geoid grids.
- **Projections.** 35 projections, each with an inverse, local scale, convergence and Tissot ellipse. Twelve also work on the ellipsoid. Three interrupted maps and an icosahedral net with its own layout.
- **Sphere handling.** Polygons are cut on the sphere, over poles and the antimeridian, at any rotation, including regions whose "inside" is most of the globe. Curves are resampled adaptively.
- **Geometry.** Exact predicates, polygon overlay by snap rounding, buffers, coverage simplification that keeps shared borders, constrained Delaunay triangulation, Voronoi cells, approximate medial axis, label points, spherical polygons, R-tree, and an equal-area cell index.
- **Formats.** GeoJSON, TopoJSON, WKT, WKB, shapefile, GeoTIFF subset, Mapbox Vector Tiles, and two formats of its own: an indexed feature file and a tile archive ([layouts](docs/formats.md)).
- **Terrain.** Generated relief with hydraulic erosion, slope, aspect, hillshade, contours, pit filling, flow accumulation, watersheds, viewsheds, and lines of sight with curvature and refraction.
- **Networks.** Street and timetable generators, turn costs and bans, Dijkstra, A*, ALT, contraction hierarchies, customisable route planning, time-dependent routing, isochrones, map matching, RAPTOR, connection scan, and tour and vehicle routing heuristics with lower bounds.
- **Rendering.** A Canvas 2D vector map with a style language, label collision, curved labels, halos, dashes, smooth zoom and turning; and a globe and world-map renderer that draws the planet through any of the projections.
- **Workbench.** Six sheets: country map, projections, courses, overlay, routing, terrain. Pointer, touch and keyboard. The planet, the landscape and reachable areas are computed in a module worker.
- **Command line** for all of it on GeoJSON files.

## How it works

**Geodesics.** Karney's 2013 method. A geodesic on the ellipsoid maps to a great circle on an auxiliary sphere; distance, longitude and area become integrals expanded to sixth order in the flattening. The inverse problem solves for the starting azimuth by Newton's method inside a shrinking bracket. Near antipodal points the starting value comes from the quartic of the astroid problem, so those cases converge too.

**Transverse Mercator** is the Krüger series to sixth order, with convergence and scale from the derivative of the same sums.

**Overlay.** Coordinates go onto an integer grid small enough that every orientation determinant is exact in a double. All crossings are found, rounded exactly (with BigInt when the rounding is close), and every segment is rerouted through the centre of each grid pixel it passes that holds a vertex or crossing (Hobby's hot-pixel rule). The result is a planar graph. Its faces get winding numbers for both operands by walking across edges; the boundary between wanted and unwanted faces is traced, and loops are cut where they touch themselves, so rings stay simple.

**Cutting on the sphere.** A ring is turned, unrolled into continuous longitude and, if it circles a pole, closed over that pole. Copies one turn apart are intersected with the map's window by the same overlay. Azimuthal maps use a frame whose pole is the map centre, so one method serves all projections.

**Cells.** The sphere unfolds onto a square through an equal-area octahedral map, and the square is a Hilbert-ordered quadtree. Cells of one level have exactly equal area, and ids are plain integers.

**Routing.** States are directed streets, so a turn is an arc and bans are exact. Every engine runs on that graph. Contraction uses local witness searches; CRP keeps boundary-to-boundary costs per cell and recomputes only those when weights change.

**Tiles.** At each zoom polygons are snapped, simplified as one coverage, then clipped down the quadtree by the overlay. The site build generates the country and its archive.

**Labels.** Candidates are placed greedily by priority and covered by circles for collision. Labels shown in the last frame go first among equals and keep their side while it fits.

## Run it

Node 22 or newer.

```
npm ci
npm run build        # library in dist/, site in site/
npm run serve        # http://127.0.0.1:4179/
npm run typecheck
npm test
npm run oracle       # needs python3, standard library only
npm run mutants
npm run bench
```

Browser tests (`e2e/`) run in CI with Playwright; it is not a dependency of the project.

## Command line

```
node dist/src/cli/main.js geodesic inverse 40.6 -73.8 49.0167 2.55
node dist/src/cli/main.js geodesic grid 33.3 44.4
node dist/src/cli/main.js project --to lcc --ellipsoid wgs84 --lon0 10 in.geojson
node dist/src/cli/main.js project --to equal-earth --at 120,-35
node dist/src/cli/main.js overlay intersection a.geojson b.geojson
node dist/src/cli/main.js overlay buffer a.geojson --distance 25
node dist/src/cli/main.js tile build a.geojson b.geojson -o out.gta --maxzoom 5
node dist/src/cli/main.js tile show out.gta 3 2 5
node dist/src/cli/main.js route --city 4 --from 100,100 --to 4000,3000 --engine ch
node dist/src/cli/main.js contour --seed 3 --interval 50 -o contours.geojson
node dist/src/cli/main.js convert in.shp out.gix
```

`--help` lists everything. Errors are one line on standard error; the exit code is 2 for bad usage and 1 for bad input.

## Verification

The tests check against independent answers rather than against the code's own output.

- **Geodesics** against a Python oracle that integrates the motion of a particle on the ellipsoid in three dimensions with 34-digit decimals. Largest direct-problem error over 70 WGS84 cases: 3.2 nm; over five ellipsoids with flattening up to 1/50: 12.8 nm. Twenty thousand nearly antipodal pairs close to within 30 nm.
- **Transverse Mercator** against a complex contour integral: 17 nm within 40 degrees of the meridian. Rhumb lines, conformal and equal-area conics and geodesic areas against quadrature of their definitions (largest difference 30 nm, and 0.52 square metres for the area under lines up to 12,000 km).
- **Projections**: round trips, area and angle properties by numerical derivatives, published constants. Every country's area is preserved on eleven equal-area maps at random centres after cutting and projecting.
- **Overlay**: 24,000 operations on degenerate lattice polygons against an exact raster, 16,000 on random polygons against exact rational areas with point samples, 10,000 on bare grids dense with crossings. Every result is checked for validity, and area identities hold exactly.
- **Routing** against Bellman-Ford over street pairs, then all engines against Dijkstra on 150 random graphs with bans. RAPTOR's Pareto sets against brute force on 2,000 queries. Tours against exact dynamic programming.
- **Others**: R-tree against a scan, contours against the bilinear surface, pit filling against a minimax path, Delaunay by exact in-circle tests, format round trips, 30,000 damaged inputs that must raise a format error and nothing else.
- **The six sheets** are driven through a DOM stand-in and drawn on the software canvas.
- **Planted bugs**: `npm run mutants` breaks one line at a time in 37 places; the tests catch all 37.

## Timings

Intel Xeon E5-1680 v2 (2013), Node 22, machine under other load; `npm run bench`.

| Task | Result |
| --- | --- |
| Geodesic inverse / direct | 109,000 / 259,000 per second |
| Overlay, two polygons of 1,000 / 10,000 edges | 16 ms / 438 ms |
| Delaunay, 20,000 points | 118 ms |
| R-tree query among 50,000 boxes | 262,000 per second |
| Street query on 10,442 directed streets: Dijkstra | 1.09 ms, 4,299 settled |
| A* | 0.50 ms, 1,008 settled |
| ALT, 8 landmarks | 0.32 ms, 233 settled |
| Contraction hierarchy | 0.40 ms, 283 settled (8.6 s to build) |
| CRP | 1.06 ms, 1,537 settled (126 ms for new weights) |
| RAPTOR, 190 stops, 4,647 trips | 0.74 ms |

## Limitations

- The contraction hierarchy is poor value on these networks. Turn costs on a grid city give it about four shortcuts per arc, the build is slow, and ALT answers as fast. CRP has one overlay level and unpruned cliques, and at this size only matches Dijkstra; its benefit is cheap new weights.
- Overlay results lie on a grid of about one part in 2^24 of the data's extent. Coordinates move by up to that much, and slivers thinner than it vanish.
- Geodesic series are sixth order. Accuracy falls at large flattening; beyond about 1/50 it is no longer at the nanometre level. Triaxial ellipsoids are not supported.
- The transverse Mercator series is meant for within about 40 degrees of the central meridian, and returns nothing beyond 85.
- Sphere cutting works at about 1e-4 degree, which is right for drawing world maps but not for survey work.
- Oblique Mercator, perspective and most world projections are spherical. The icosahedral net uses gnomonic faces, so it is neither conformal nor equal-area.
- The medial axis is approximate: the Voronoi diagram of boundary samples, pruned by angle.
- Buffers have round joins only, as inscribed polygons.
- Vector tiles in the archive are uncompressed. The page loads the whole country archive (1.3 MB) at once.
- Labels fade in but not out, and line labels may move along their line as you pan.
- The Mollweide, interrupted and icosahedral maps take 60 to 175 ms a frame while dragging on the machine above.
- Viewsheds test every sight line, each up to its first obstruction, so open ground still costs the cube of the grid size.
- Street speeds, timetables and place names are invented and mean nothing.

## Credits

The geodesic method and its series coefficients are from C. F. F. Karney, *Algorithms for geodesics*, J. Geodesy 87 (2013). Other published methods used: Krüger (1912) for transverse Mercator, Hobby (1999) for snap rounding, Barnes et al. (2014) for priority flood, Newson and Krumm (2009) for map matching, Geisberger et al. (2008) for contraction hierarchies, Delling et al. for CRP and RAPTOR, and Dibbelt et al. (2013) for connection scan. The code is written for this project.

## License

MIT
