import { DAYLIGHT, DAYLIGHT_CLOUDS, DAYLIGHT_RAIN, MAX_LIFT_M, type ThemeRecord } from './theme';

export const chartChrome = { id: 'chart', label: 'Chart-Crisp Topo', ...DAYLIGHT } as const;

export const chartLift = {
  remap: true,
  liftMode: 'stepped-contour',
  liftContourStepM: 500,
  liftStops: [
    { at: 0, r: 248, g: 231, b: 180, a: 34 },
    { at: 500, r: 244, g: 199, b: 112, a: 108 },
    { at: 1000, r: 236, g: 155, b: 66, a: 154 },
    { at: 1800, r: 221, g: 106, b: 44, a: 188 },
    { at: 2800, r: 194, g: 58, b: 40, a: 212 },
    { at: 4000, r: 150, g: 28, b: 42, a: 230 },
    { at: 5400, r: 106, g: 18, b: 45, a: 242 },
    { at: MAX_LIFT_M, r: 78, g: 12, b: 38, a: 248 }
  ]
} as const;

export const chart: ThemeRecord<'chart'> = {
  ...chartChrome,
  ...chartLift,
  swatch: 'linear-gradient(135deg, #f3efe6 0%, #d97724 55%, #0f4c5c 100%)',
  cloudStyle: 'nephanalysis',
  isobar: { minorColor: 'rgba(15, 76, 92, 0.56)', majorColor: 'rgba(11, 56, 68, 0.88)', haloColor: 'rgba(250, 247, 240, 0.96)', textColor: '#0b3844', highColor: '#0c4a6e', lowColor: '#581c87' },
  ...DAYLIGHT_CLOUDS,
  rainEdge: DAYLIGHT_RAIN,
  opacity: { lift: 0.9, field: 0.9 },
  rainLegend: [
    { color: 'linear-gradient(90deg, #ffffff 0 22%, rgba(20,29,44,0.48) 55%, transparent 100%)', label: 'Precip edge' },
    { color: 'repeating-linear-gradient(115deg, #f8fafc 0 2px, #0f172a 2px 4px)', label: 'Precip' },
    { color: 'rgba(15, 23, 42, 0.95)', label: '8+ mm/h' }
  ],
  basemap: {
    ocean: '#9ec2d8',
    relief: [
      'interpolate', ['linear'], ['elevation'],
      -1, '#9ec2d8', 0, '#9ec2d8', 0.5, '#dde5d0', 250, '#e5e7d3', 700, '#ece6d8',
      1400, '#e6dccb', 2200, '#dfd0bc', 3200, '#d8c5ae', 4500, '#e2d8ca'
    ],
    baseShadow: '#5b5346', baseHighlight: '#fffdf7', baseAccent: '#695f50', baseExaggeration: 0.48,
    topShadow: ['rgba(52, 46, 38, 0.44)', 'rgba(52, 46, 38, 0.57)'],
    topHighlight: ['rgba(255, 252, 244, 0.25)', 'rgba(255, 252, 244, 0.34)'],
    topAccent: 'rgba(46, 40, 32, 0.36)', topExaggeration: [0.50, 0.72],
    roadMajor: 'rgba(255, 254, 250, 0.72)', roadMinor: 'rgba(245, 241, 232, 0.50)', roadCase: 'rgba(168, 158, 142, 0.45)',
    railway: 'rgba(124, 114, 100, 0.50)', waterway: '#699bc2',
    borderMajor: 'rgba(92, 76, 108, 0.76)', borderMinor: 'rgba(116, 102, 128, 0.52)',
    aeroText: '#134074', peakText: '#1b4332', waterText: '#1d6396', waterHalo: 'rgba(250, 248, 242, 0.90)',
    placeText: '#1c1917', poiText: '#57534e', siteMarker: '#c2410c', ...chartChrome.basemap, textHalo: 'rgba(253, 251, 246, 0.92)'
  }
};
