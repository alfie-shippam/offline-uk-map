// The offline map style, shared by the app and the printable sheet.
// Needs the basemaps script loaded first (window.basemaps).
export function buildStyle(flavor) {
  const origin = location.origin;
  return {
    version: 8,
    glyphs: `${origin}/assets/fonts/{fontstack}/{range}.pbf`,
    sprite: `${origin}/assets/sprites/${flavor}`,
    sources: {
      protomaps: {
        type: 'vector',
        url: `pmtiles://${origin}/data/uk.pmtiles`,
        attribution: '© OpenStreetMap contributors · Protomaps · GeoNames',
      },
    },
    layers: window.basemaps.layers('protomaps', window.basemaps.namedFlavor(flavor), { lang: 'en' }),
  };
}
