import type { LayerStyle } from './style.js';

/** The workbench's sea-chart style: buff land, pale water, magenta for lines people drew. */
export const COUNTRY_STYLE: readonly LayerStyle[] = [
  { id: 'land', type: 'fill', source: 'land', paint: { color: '#f4ead0', outline: '#5b6a63' } },
  { id: 'province-tint', type: 'fill', source: 'provinces', maxzoom: 6, paint: { color: ['match', ['get', 'tint'], 0, '#ecdcae', 1, '#f2e4bd', 2, '#e8dcc0', 3, '#f3e3cc', '#eee6c6'], opacity: ['interpolate', ['linear'], ['zoom'], 1, 0.85, 5, 0] } },
  { id: 'relief', type: 'fill', source: 'relief', paint: { color: ['step', ['get', 'height'], '#e9d9a4', 350, '#dfc88e', 650, '#d0b27a', 1000, '#bf9c69'], opacity: ['interpolate', ['linear'], ['zoom'], 0, 0.5, 4, 0.62] } },
  { id: 'contours', type: 'line', source: 'contours', minzoom: 3.65, paint: { color: '#9a6a3a', width: ['case', ['==', ['%', ['get', 'height'], 500], 0], 1.1, 0.6], opacity: ['interpolate', ['linear'], ['zoom'], 3.7, 0, 4.6, 0.6] } },
  { id: 'woods', type: 'fill', source: 'woods', minzoom: 2, paint: { color: '#a9bd8b', opacity: 0.55 } },
  { id: 'urban', type: 'fill', source: 'urban', minzoom: 3, paint: { color: '#d9b9a4', opacity: 0.75 } },
  { id: 'rivers', type: 'line', source: 'rivers', paint: { color: '#5d8ba0', width: ['*', ['interpolate', ['linear'], ['log10', ['get', 'flow']], 2.4, 0.5, 4.5, 2.1], ['interpolate', ['exponential', 1.5], ['zoom'], 0, 0.6, 6, 2.6]] } },
  { id: 'lakes', type: 'fill', source: 'lakes', paint: { color: '#bcd8e2', outline: '#5d8ba0' } },
  { id: 'province-line', type: 'line', source: 'provinces', paint: { color: '#a23a77', width: ['interpolate', ['linear'], ['zoom'], 0, 0.6, 6, 1.6], opacity: 0.55, dash: [7, 3, 1.5, 3] } },
  { id: 'streets', type: 'line', source: 'streets', minzoom: 4, paint: { color: '#fffaf0', casing: '#9b8f84', width: ['interpolate', ['exponential', 1.8], ['zoom'], 4, ['match', ['get', 'kind'], 3, 1.2, 2, 0.9, 0.4], 8, ['match', ['get', 'kind'], 3, 8, 2, 6, 1, 4, 2.6]], 'casing-width': ['interpolate', ['linear'], ['zoom'], 4, 0.3, 8, 1] } },
  { id: 'rails', type: 'line', source: 'rails', minzoom: 2, paint: { color: '#3d4a4f', width: ['interpolate', ['linear'], ['zoom'], 2, 0.8, 7, 2.2], dash: [6, 3] } },
  { id: 'roads-3', type: 'line', source: 'roads', minzoom: 3, filter: ['==', ['get', 'class'], 3], paint: { color: '#fff7e4', casing: '#8c7d70', width: ['interpolate', ['linear'], ['zoom'], 3, 0.7, 8, 5], 'casing-width': 0.6 } },
  { id: 'roads-2', type: 'line', source: 'roads', minzoom: 2, filter: ['==', ['get', 'class'], 2], paint: { color: '#f3d58c', casing: '#8a6b3f', width: ['interpolate', ['linear'], ['zoom'], 2, 1, 8, 6.5], 'casing-width': 0.7 } },
  { id: 'roads-1', type: 'line', source: 'roads', filter: ['==', ['get', 'class'], 1], paint: { color: '#c4553c', casing: '#6e2a1d', width: ['interpolate', ['linear'], ['zoom'], 0, 1.1, 8, 8], 'casing-width': ['interpolate', ['linear'], ['zoom'], 0, 0.3, 4, 0.8] } },
  { id: 'coast', type: 'line', source: 'land', paint: { color: '#37525c', width: ['interpolate', ['linear'], ['zoom'], 0, 0.8, 6, 1.6] } },
  { id: 'river-names', type: 'line-label', source: 'rivers', minzoom: 1.4, filter: ['has', 'name'], paint: { text: ['get', 'name'], size: ['interpolate', ['linear'], ['zoom'], 1, 10, 6, 14], color: '#2f6a84', halo: '#f4ead0', 'halo-width': 2.4, font: 'italic', priority: ['-', 60, ['log10', ['get', 'flow']]] } },
  { id: 'street-names', type: 'line-label', source: 'streets', minzoom: 7.4, filter: ['!=', ['get', 'name'], ''], paint: { text: ['get', 'name'], size: 10.5, color: '#4a4039', halo: '#fffaf0', 'halo-width': 2.2, priority: ['-', 80, ['get', 'kind']] } },
  { id: 'province-names', type: 'label', source: 'provinceLabels', maxzoom: 4.6, paint: { text: ['upcase', ['get', 'name']], size: ['interpolate', ['linear'], ['zoom'], 0, 8.5, 4, 14], color: '#8d2f68', halo: '#f4ead0', 'halo-width': 2, font: 'spaced', priority: 30, anchor: 'centre' } },
  { id: 'town-names', type: 'label', source: 'towns', paint: {
    text: ['get', 'name'], priority: ['get', 'rank'], color: '#1d2c33', halo: '#f8f0dc', 'halo-width': 2.4, font: ['case', ['<=', ['get', 'rank'], 1], 'bold', 'plain'],
    size: ['+', ['step', ['get', 'rank'], 15, 1, 13.5, 2, 12, 3, 11, 4, 10.5], ['interpolate', ['linear'], ['zoom'], 0, -1.5, 5, 1.5]],
    marker: ['step', ['get', 'rank'], 'star', 1, 'ring', 2, 'dot'], 'marker-size': ['step', ['get', 'rank'], 5, 1, 3.8, 2, 2.8, 3, 2.2, 4, 1.8], 'marker-color': '#1d2c33',
  } },
];
