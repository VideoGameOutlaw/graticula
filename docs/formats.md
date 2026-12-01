# File formats

All integers are little-endian. "Varint" means the protobuf base-128 encoding.

## GTA tile archive

| Bytes | Content |
| --- | --- |
| 4 | `GTA1` |
| 4 | directory length |
| 4 | metadata length |
| 4 | reserved |
| | directory |
| | metadata, JSON |
| | tile data |

Tiles are numbered zoom by zoom: tile `(z, x, y)` has id `(4^z - 1) / 3` plus its position on a Hilbert curve of order `z`. Neighbouring tiles therefore sit near each other in the file.

The directory is a varint entry count followed by four columns of varints: id deltas, run lengths, byte lengths, and offsets. An offset of 0 means "directly after the previous entry"; otherwise the stored value is the offset plus one. A run covers consecutive ids with identical content, and identical tiles elsewhere point at the same bytes. Tiles are uncompressed Mapbox Vector Tiles.

## GIX feature file

| Bytes | Content |
| --- | --- |
| 4 | `GIX1` |
| 4 | feature count |
| 4 | index node count |
| 4 | start of feature data |
| 40 each | index nodes, root first: box as four float64, first child, child count times two plus a leaf bit |
| 4 each | feature offsets, count + 1 of them, relative to the data start |
| | features: property length, JSON `{i, p}` (id and properties), WKB geometry |

Features are sorted along a Hilbert curve of their box centres and packed sixteen to a node. A box query reads only the nodes and features whose boxes it meets.

## Vector tiles

The encoder and decoder follow the Mapbox Vector Tile specification 2.1. Integers are written as `uint` or `sint`, other numbers as `double`. Tile coordinates have y pointing down, so a polygon's shell has positive shoelace area.

## GeoTIFF subset

Single band, strips, float32 or int16 on writing; 8, 16 and 32-bit integers and 32 and 64-bit floats in either byte order on reading. Uncompressed or PackBits. Georeferencing is pixel scale plus one tie point; the CRS code is stored and returned but not interpreted.

## Others

GeoJSON (RFC 7946), WKT, WKB (ISO and EWKB flags; the SRID is skipped), shapefile with `.shx` and `.dbf`, and a TopoJSON document with one quantised, delta-coded polygon layer.
