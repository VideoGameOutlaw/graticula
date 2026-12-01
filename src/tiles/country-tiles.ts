import { writeArchive } from '../formats/archive.js';
import { SHEET, type Country } from '../synth/country.js';
import { buildTiles, type LayerSpec } from './tiler.js';

const ROADS: Record<number, number> = { 1: 0, 2: 2, 3: 3 };

/** What goes into the country's tiles, and from which zoom. */
const COUNTRY_LAYERS: Record<string, LayerSpec> = {
  land: { minzoom: 0, maxzoom: 5 }, relief: { minzoom: 0, maxzoom: 5 }, woods: { minzoom: 2, maxzoom: 5 }, urban: { minzoom: 3, maxzoom: 5 },
  contours: { minzoom: 4, maxzoom: 5 },
  provinces: { minzoom: 0, maxzoom: 5 }, lakes: { minzoom: 0, maxzoom: 5 },
  rivers: { minzoom: 0, maxzoom: 5, filter: (p, z) => Number(p['flow']) >= [500, 320, 200, 0][Math.min(z, 3)]! },
  rails: { minzoom: 2, maxzoom: 5 },
  roads: { minzoom: 0, maxzoom: 5, filter: (p, z) => z >= (ROADS[Number(p['class'])] ?? 0) },
  streets: { minzoom: 4, maxzoom: 5, filter: (p, z) => z >= 5 || Number(p['kind']) >= 2 },
  provinceLabels: { minzoom: 0, maxzoom: 5 },
  towns: { minzoom: 0, maxzoom: 5, filter: (p, z) => Number(p['rank']) <= z + 1 },
};

export function countryArchive(c: Country): Uint8Array {
  const tiles = buildTiles(c.layers, { x0: 0, y0: 0, side: SHEET, maxzoom: 5, layers: COUNTRY_LAYERS });
  return writeArchive(tiles, { name: 'Synthetic country', side: SHEET, maxzoom: 5, capital: c.capital });
}
