/** Every longer text of the settings, in one place. Short names stand where they are used. */
export const PRIVACY = [
  'No cookies and no ad tracking. Your location, launches, limits and routes are saved on this phone.',
  'Visits are counted with Cloudflare Web Analytics.',
  'contact@windmark.app'
] as const;
export const ASSISTANT =
  'Ask an AI assistant about a launch. It reads the same forecast you do and gives the same call.';
export const ASSISTANT_URL = 'mcp.windmark.app/mcp';
export const REPORT_TO = 'contact@windmark.app';
export const SOURCES: readonly (readonly [name: string, what: string, href: string])[] = [
  ['OpenStreetMap', 'Map, © contributors, tiles by OpenFreeMap', 'https://www.openstreetmap.org/copyright'],
  ['Mapterhorn', 'Heights', 'https://mapterhorn.com/attribution'],
  ['ParaglidingEarth', 'Launches, CC BY-SA 3.0', 'https://www.paraglidingearth.com'],
  ['OpenAIP', 'Airspace, CC BY-NC 4.0', 'https://www.openaip.net'],
  ['DWD', 'ICON and ICON-EU', 'https://www.dwd.de'],
  ['NOAA', 'GFS, HRRR, RAP, NAM, RRFS', 'https://www.noaa.gov'],
  ['ECCC', 'HRDPS', 'https://weather.gc.ca'],
  ['Stations', 'Measured wind', 'https://www.windmark.app']
];
export const KEYS: readonly (readonly [keys: readonly string[], does: string])[] = [
  [['←', '→'], 'Hour'],
  [['PgUp', 'PgDn'], 'Day'],
  [['N'], 'Now'],
  [['/'], 'Find'],
  [['F'], 'Forecast in the middle of the map'],
  [['B'], 'My launches'],
  [['Enter'], 'Charts for the open launch'],
  [['C'], 'Every chart'],
  [['G'], 'Glide'],
  [['X'], 'Route'],
  [['Ctrl Z'], 'Undo in the route'],
  [['Esc'], 'Back'],
  [['L'], 'Layers'],
  [['I'], 'Live wind'],
  [['K'], 'Numbers on the map'],
  [['J'], 'Highest and lowest'],
  [['V'], 'Last layer'],
  [['H'], 'Hide the layer'],
  [['Space'], 'Bare map while held'],
  [[',', '.'], 'Fade the layer'],
  [['S'], 'Rising and sinking air'],
  [['W'], 'Wind on the map'],
  [['A'], 'Heights above sea or launch'],
  [['Z'], 'Airspace'],
  [['E'], 'Satellite'],
  [['[', ']'], 'Map look'],
  [['M'], 'Forecast model'],
  [['+', '−'], 'Zoom'],
  [['U'], 'Metres or feet'],
  [['?'], 'These keys']
];
