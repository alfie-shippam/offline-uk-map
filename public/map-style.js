// The offline map style, shared by the app and the printable sheet.
// Needs the basemaps script loaded first (window.basemaps).

/** Every colour the basemap asks for, from a theme's short palette. */
function flavor(m) {
  const thin = m.thin ?? m.minor;
  const road = { other: thin, minor: m.minor, link: m.b, major: m.yellow, highway: m.motorway };
  const casings = Object.fromEntries(['minor_service_casing', 'minor_casing', 'link_casing', 'major_casing_early', 'major_casing_late', 'highway_casing_early', 'highway_casing_late'].map((k) => [k, m.casing]));
  const each = (prefix, names, colour) => Object.fromEntries(names.map((n) => [`${prefix}_${n}`, colour(n)]));
  const kinds = Object.keys(road);
  return {
    background: m.land, earth: m.land, park_a: m.grass, park_b: m.grass, hospital: m.site, industrial: m.site, school: m.site, wood_a: m.wood, wood_b: m.wood,
    pedestrian: m.urban, scrub_a: m.grass, scrub_b: m.grass, glacier: m.land, sand: m.sand, beach: m.sand, aerodrome: m.site, runway: m.casing, water: m.water,
    zoo: m.grass, military: m.site, pier: m.urban, buildings: m.building, railway: m.rail, boundaries: m.border, ...casings,
    ...road, minor_service: thin, minor_a: thin, minor_b: m.minor,
    major_casing_early: m.far ?? m.casing, highway_casing_early: m.far ?? m.casing, // zoomed out, heavy edges would swamp the map
    ...each('tunnel', kinds, () => m.urban), ...each('tunnel', kinds.map((k) => `${k}_casing`), () => m.casing),
    ...each('bridges', kinds, (k) => road[k]), ...each('bridges', kinds.map((k) => `${k}_casing`), () => m.casing),
    roads_label_minor: m.soft, roads_label_minor_halo: m.halo, roads_label_major: m.label, roads_label_major_halo: m.halo, ocean_label: m.waterLabel,
    subplace_label: m.soft, subplace_label_halo: m.halo, city_label: m.label, city_label_halo: m.halo, state_label: m.soft, state_label_halo: m.halo,
    country_label: m.soft, address_label: m.soft, address_label_halo: m.halo,
    pois: Object.fromEntries(['blue', 'green', 'lapis', 'pink', 'red', 'slategray', 'tangerine', 'turquoise'].map((k) => [k, m.soft])),
    landcover: { grassland: m.farm, barren: m.land, urban_area: m.urban, farmland: m.farm, glacier: m.land, scrub: m.farm, forest: m.wood },
  };
}

function style(colours, sprite) {
  const origin = location.origin;
  return {
    version: 8,
    glyphs: `${origin}/assets/fonts/{fontstack}/{range}.pbf`,
    sprite,
    sources: {
      protomaps: {
        type: 'vector',
        url: `pmtiles://${origin}/data/uk.pmtiles`,
        attribution: '© OpenStreetMap contributors · Protomaps · GeoNames',
      },
    },
    layers: window.basemaps.layers('protomaps', colours, { lang: 'en' }),
  };
}

// Left off, and the rest held back by one zoom level, so symbols don't crowd out the streets.
const MINOR_POIS = ['bench', 'artwork', 'beauty', 'clothes', 'books', 'electronics', 'animal'];

/** Style for a theme from themes.js. */
export function buildStyle({ map: m, icons, tint }) {
  const s = style(flavor(m), tint ? `icons://${tint}/${icons}` : `${location.origin}/assets/sprites/${icons}`);
  const roadClass = ['match', ['get', 'kind_detail'], ['trunk', 'trunk_link'], m.primary, ['primary', 'primary_link'], m.a, ['secondary', 'secondary_link'], m.b, m.yellow];
  for (const l of s.layers) {
    if (l.id === 'roads_major' || l.id === 'roads_bridges_major') l.paint['line-color'] = roadClass;
    if (l.id === 'pois') l.filter = ['all', l.filter, ['!', ['in', ['get', 'kind'], ['literal', MINOR_POIS]]], ['>=', ['zoom'], ['+', ['get', 'min_zoom'], 1]]];
  }
  return s;
}

/** Plain black-on-white style for printing. */
export const printStyle = () => style(window.basemaps.namedFlavor('white'), `${location.origin}/assets/sprites/white`);

const TINT = {
  grey: (v) => [v * 0.75, v * 0.75, v * 0.75],
  dim: (v) => [v * 0.55, v * 0.55, v * 0.55],
  red: (v) => [v * 0.85, 0, 0],
};
/** Loads the map's icons recoloured to suit a theme: icons://red/dark.png */
export async function tintedIcons({ url }, { signal }) {
  const [, tint, file] = url.match(/^icons:\/\/(\w+)\/(.+)$/);
  const res = await fetch(`/assets/sprites/${file}`, { signal });
  if (!res.ok) throw new Error(`Map icons: HTTP ${res.status}`);
  if (file.endsWith('.json')) return { data: await res.json() };
  const bitmap = await createImageBitmap(await res.blob());
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height), ctx = canvas.getContext('2d');
  ctx.drawImage(bitmap, 0, 0);
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height), d = img.data;
  for (let i = 0; i < d.length; i += 4) [d[i], d[i + 1], d[i + 2]] = TINT[tint](0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2]);
  ctx.putImageData(img, 0, 0);
  return { data: await (await canvas.convertToBlob()).arrayBuffer() };
}
