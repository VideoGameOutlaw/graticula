import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { extname } from 'node:path';
import { Gix, writeGix } from '../formats/gix.js';
import { FormatError, parseGeoJson, type Feature, type FeatureCollection } from '../formats/geojson.js';
import { readShapefile, writeShapefile } from '../formats/shapefile.js';
import { decodeTopology, encodeTopology } from '../formats/topojson.js';
import { parseWkb, parseWkt, writeWkb, writeWkt } from '../formats/wk.js';

function readText(path: string): string { return readFileSync(path === '-' ? 0 : path, 'utf8'); }

const one = (geometry: Feature['geometry']): FeatureCollection => ({ type: 'FeatureCollection', features: [{ type: 'Feature', properties: null, geometry }] });

export function readAny(path: string): FeatureCollection {
  switch (path === '-' ? '.geojson' : extname(path).toLowerCase()) {
    case '.geojson': case '.json': return parseGeoJson(readText(path));
    case '.topojson': {
      let d: unknown;
      try { d = JSON.parse(readText(path)); } catch { throw new FormatError('not JSON'); }
      return decodeTopology(d);
    }
    case '.wkt': return { type: 'FeatureCollection', features: readText(path).split('\n').filter(l => l.trim()).map(l => ({ type: 'Feature', properties: null, geometry: parseWkt(l) })) };
    case '.wkb': return one(parseWkb(readFileSync(path)));
    case '.gix': return new Gix(readFileSync(path)).all();
    case '.shp': {
      const dbf = path.replace(/\.shp$/i, '.dbf');
      return readShapefile(readFileSync(path), existsSync(dbf) ? readFileSync(dbf) : undefined);
    }
    default: throw new FormatError(`unknown input format: ${path}`);
  }
}

export function writeAny(path: string, fc: FeatureCollection): void {
  switch (extname(path).toLowerCase()) {
    case '.geojson': case '.json': writeFileSync(path, JSON.stringify(fc) + '\n'); break;
    case '.topojson': writeFileSync(path, JSON.stringify(encodeTopology(fc)) + '\n'); break;
    case '.wkt': writeFileSync(path, fc.features.flatMap(f => (f.geometry ? [writeWkt(f.geometry)] : [])).join('\n') + '\n'); break;
    case '.wkb': {
      const gs = fc.features.flatMap(f => (f.geometry ? [f.geometry] : []));
      writeFileSync(path, writeWkb(gs.length === 1 ? gs[0]! : { type: 'GeometryCollection', geometries: gs }));
      break;
    }
    case '.gix': writeFileSync(path, writeGix(fc)); break;
    case '.shp': {
      const s = writeShapefile(fc), base = path.slice(0, -4);
      writeFileSync(path, s.shp); writeFileSync(`${base}.shx`, s.shx); writeFileSync(`${base}.dbf`, s.dbf);
      break;
    }
    default: throw new FormatError(`unknown output format: ${path}`);
  }
}
