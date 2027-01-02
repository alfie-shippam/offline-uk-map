// Resource categories, shared by the index builder, the server and the page.
// letter: marks it on the printed sheet. icon: a 24x24 path, filled even-odd.
// kinds: OpenStreetMap-derived "kind" values in the map's points of interest -> label shown to the user.
export const CATEGORIES = [
  { id: 'water', label: 'Water', letter: 'W',
    icon: 'M12 3.5c3.4 4.2 5.8 7 5.8 10.2a5.8 5.8 0 0 1-11.6 0C6.2 10.5 8.6 7.7 12 3.5Z',
    kinds: {
    drinking_water: 'Drinking water', water_point: 'Water point', spring: 'Spring (untreated)',
  } },
  { id: 'medical', label: 'Medical', letter: 'M',
    icon: 'M9.3 4.5h5.4v4.8h4.8v5.4h-4.8v4.8H9.3v-4.8H4.5V9.3h4.8Z',
    kinds: {
    hospital: 'Hospital', clinic: 'Clinic', doctors: 'Doctors', pharmacy: 'Pharmacy', chemist: 'Chemist', medical_supply: 'Medical supplies',
  } },
  { id: 'food', label: 'Food', letter: 'F',
    icon: 'M6.5 4v5.2a2.6 2.6 0 0 0 1.7 2.4V20h2v-8.4a2.6 2.6 0 0 0 1.7-2.4V4h-1.4v4.6h-.7V4H8.6v4.6h-.7V4ZM17.5 4c-2.2.8-3.3 3.6-3.3 8.4h1.4V20h1.9Z',
    kinds: {
    supermarket: 'Supermarket', convenience: 'Convenience shop', greengrocer: 'Greengrocer', butcher: 'Butcher', bakery: 'Bakery',
    farm: 'Farm shop', frozen_food: 'Frozen food shop', general: 'General store', marketplace: 'Market',
  } },
  { id: 'fuel', label: 'Fuel', letter: 'P',
    icon: 'M5 4.5A1.5 1.5 0 0 1 6.5 3h6A1.5 1.5 0 0 1 14 4.5V12h1a2 2 0 0 1 2 2v3a.8.8 0 0 0 1.6 0v-7L16 7.4l1.1-1.1 2.7 2.7c.3.3.4.6.4 1v7a2.4 2.4 0 0 1-4.8 0v-3.4H14V20H5ZM7 5v4h5V5Z',
    kinds: { fuel: 'Fuel station', gas: 'Bottled gas' } },
  { id: 'shelter', label: 'Shelter', letter: 'S',
    icon: 'M12 4 3.5 11.5H6V19h4.5v-4.5h3V19H18v-7.5h2.5Z',
    kinds: {
    shelter: 'Shelter', wilderness_hut: 'Bothy / hut', alpine_hut: 'Mountain hut', community_centre: 'Community centre',
    camp_site: 'Campsite', hostel: 'Hostel',
  } },
  { id: 'tools', label: 'Tools', letter: 'T',
    icon: 'M19.7 7.3a5 5 0 0 1-6.6 5.8l-6 6a1.9 1.9 0 0 1-2.7-2.7l6-6a5 5 0 0 1 5.8-6.6l-2.9 2.9.5 2.5 2.5.5Z',
    kinds: {
    hardware: 'Hardware shop', doityourself: 'DIY store', outdoor: 'Outdoor shop', tool_hire: 'Tool hire', trade: 'Trade supplier',
    agrarian: 'Farm supplies', military_surplus: 'Army surplus',
  } },
];
