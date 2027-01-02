// Resource categories, shared by the index builder, the server and the page.
// kinds: OpenStreetMap-derived "kind" values in the map's points of interest -> label shown to the user.
export const CATEGORIES = [
  { id: 'water', label: 'Water', letter: 'W', color: '#1c7ed6', kinds: {
    drinking_water: 'Drinking water', water_point: 'Water point', spring: 'Spring (untreated)',
  } },
  { id: 'medical', label: 'Medical', letter: 'M', color: '#d6336c', kinds: {
    hospital: 'Hospital', clinic: 'Clinic', doctors: 'Doctors', pharmacy: 'Pharmacy', chemist: 'Chemist', medical_supply: 'Medical supplies',
  } },
  { id: 'food', label: 'Food', letter: 'F', color: '#2b8a3e', kinds: {
    supermarket: 'Supermarket', convenience: 'Convenience shop', greengrocer: 'Greengrocer', butcher: 'Butcher', bakery: 'Bakery',
    farm: 'Farm shop', frozen_food: 'Frozen food shop', general: 'General store', marketplace: 'Market',
  } },
  { id: 'fuel', label: 'Fuel', letter: 'P', color: '#c2410c', kinds: { fuel: 'Fuel station', gas: 'Bottled gas' } },
  { id: 'shelter', label: 'Shelter', letter: 'S', color: '#7048e8', kinds: {
    shelter: 'Shelter', wilderness_hut: 'Bothy / hut', alpine_hut: 'Mountain hut', community_centre: 'Community centre',
    camp_site: 'Campsite', hostel: 'Hostel',
  } },
  { id: 'tools', label: 'Tools', letter: 'T', color: '#495057', kinds: {
    hardware: 'Hardware shop', doityourself: 'DIY store', outdoor: 'Outdoor shop', tool_hire: 'Tool hire', trade: 'Trade supplier',
    agrarian: 'Farm supplies', military_surplus: 'Army surplus',
  } },
];
