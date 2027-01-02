// Things you might see around you, for "Where am I?". Shared by the server and the page.
// Each rule is [map layer, kinds, optional kind_details].
const poi = (...kinds) => ['pois', kinds];
const land = (...kinds) => ['landuse', kinds];
export const SIGHTS = [
  { id: 'church', label: 'Church', also: ['chapel', 'place of worship', 'mosque', 'temple'], rules: [poi('place_of_worship', 'church')] },
  { id: 'pub', label: 'Pub', also: ['inn'], rules: [poi('pub')] },
  { id: 'river', label: 'River', rules: [['water', ['river']], ['water', ['water'], ['river']]] },
  { id: 'stream', label: 'Stream', also: ['brook', 'burn', 'beck', 'ditch'], rules: [['water', ['stream', 'ditch', 'drain']]] },
  { id: 'canal', label: 'Canal', rules: [['water', ['canal']], ['water', ['water', 'dock'], ['canal']]] },
  { id: 'lake', label: 'Lake', also: ['loch', 'reservoir', 'pond', 'tarn'], rules: [['water', ['water'], ['', 'lake', 'reservoir', 'basin', 'pond']]] },
  { id: 'sea', label: 'Sea', also: ['coast', 'ocean', 'beach'], rules: [['water', ['ocean']], land('beach')] },
  { id: 'railway', label: 'Railway line', also: ['railway', 'train line', 'rail'], rules: [['roads', ['rail'], ['rail', 'light_rail', 'narrow_gauge', 'preserved']]] },
  { id: 'station', label: 'Station', also: ['train station', 'railway station'], rules: [poi('station', 'railway_station')] },
  { id: 'crossing', label: 'Level crossing', rules: [poi('level_crossing')] },
  { id: 'motorway', label: 'Motorway', rules: [['roads', ['highway'], ['motorway']]] },
  { id: 'wood', label: 'Wood', also: ['forest', 'woods', 'woodland'], rules: [land('wood', 'forest')] },
  { id: 'hilltop', label: 'Hilltop', also: ['peak', 'summit', 'hill', 'mountain'], rules: [poi('peak', 'hill')] },
  { id: 'farm', label: 'Farm', also: ['farmyard'], rules: [poi('farmyard', 'farm')] },
  { id: 'school', label: 'School', rules: [poi('school'), land('school')] },
  { id: 'shop', label: 'Food shop', also: ['shop', 'supermarket', 'convenience store'], rules: [poi('convenience', 'supermarket', 'general')] },
  { id: 'fuel', label: 'Petrol station', also: ['fuel station', 'garage', 'petrol'], rules: [poi('fuel')] },
  { id: 'phonebox', label: 'Phone box', also: ['telephone box', 'telephone'], rules: [poi('telephone', 'telephone_box')] },
  { id: 'postbox', label: 'Post box', also: ['postbox', 'letter box'], rules: [poi('post_box')] },
  { id: 'busstop', label: 'Bus stop', rules: [poi('bus_stop')] },
  { id: 'playground', label: 'Playground', rules: [poi('playground'), land('playground')] },
  { id: 'cemetery', label: 'Cemetery', also: ['graveyard'], rules: [poi('cemetery', 'grave_yard'), land('cemetery')] },
  { id: 'golf', label: 'Golf course', rules: [poi('golf_course'), land('golf_course')] },
  { id: 'campsite', label: 'Campsite', also: ['caravan site', 'caravan park'], rules: [poi('camp_site', 'caravan_site')] },
  { id: 'castle', label: 'Castle or ruins', also: ['castle', 'ruins', 'ruin'], rules: [poi('castle', 'ruins')] },
  { id: 'monument', label: 'Monument', also: ['memorial', 'war memorial'], rules: [poi('monument', 'memorial')] },
  { id: 'quarry', label: 'Quarry', rules: [poi('quarry'), land('quarry')] },
  { id: 'hospital', label: 'Hospital', rules: [poi('hospital'), land('hospital')] },
];
// How far away it seems -> furthest distance in metres.
export const DISTANCES = [['here', 'Right here', 60], ['near', 'Close by', 250], ['far', 'In the distance', 1000]];
export const RADII = [2, 5, 10, 20]; // km

/** Lower case, no accents or punctuation, and "Mill Ln" = "Mill Lane". */
export function plainName(text) {
  const words = String(text).normalize('NFD').replace(/[\u0300-\u036f'’]/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim().split(' ');
  const SHORT = { rd: 'road', st: 'street', ln: 'lane', ave: 'avenue', dr: 'drive', cl: 'close' };
  const last = words.length - 1;
  if (last > 0 && SHORT[words[last]]) words[last] = SHORT[words[last]];
  return words.join(' ');
}

/** The sight meant by typed text such as "phone box", or null if it is a name. */
export function sightFor(text) {
  const t = plainName(text);
  return SIGHTS.find((s) => [s.label, ...(s.also || [])].some((l) => plainName(l) === t || `${plainName(l)}s` === t)) || null;
}
