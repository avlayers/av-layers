/** Real launches (ParaglidingEarth, OpenStreetMap) and wind stations (Holfuy, av-stations catalogue) of the sample region; landing spots, airspace shapes and routes are made up. */
import type { Fit, StationKind } from '@av/pilot';

type LaunchRow = readonly [
  id: string,
  name: string,
  area: string,
  lat: number,
  lon: number,
  alt: number,
  sectors: string,
  guessed: 0 | 1,
  landing: string | null,
  tow?: 'tow'
];
/** Sectors from north, clockwise: 2 good, 1 possible. */
export const LAUNCHES: readonly LaunchRow[] = [
  ['elfer', 'Elfer', 'Neustift', 47.0986, 11.3243, 1790, '12100000', 0, 'neustift'],
  ['kreuzjoch', 'Kreuzjoch', 'Fulpmes', 47.1451, 11.3078, 2080, '00122100', 0, 'fulpmes'],
  ['seegrube', 'Seegrube', 'Innsbruck', 47.3052, 11.3774, 1900, '00122210', 0, 'thaur'],
  ['patscherkofel', 'Patscherkofel', 'Igls', 47.2102, 11.4593, 2150, '21000012', 1, 'igls'],
  ['thaurer', 'Thaurer Alm', 'Thaur', 47.3146, 11.4524, 1480, '00121000', 1, 'thaur'],
  ['hinterhorn', 'Hinterhorn Alm', 'Gnadenwald', 47.333, 11.5718, 1450, '00012100', 1, 'gnadenwald'],
  ['largotz', 'Largotz', 'Weer', 47.2422, 11.593, 2160, '22100012', 0, 'weer'],
  ['bergeralm', 'Bergeralm', 'Steinach', 47.0653, 11.4473, 1990, '21000012', 1, 'steinach'],
  ['habicht', 'Habicht', 'Stubai', 47.0399, 11.2865, 2860, '00121000', 1, 'neustift'],
  ['sedocker', 'Sedocker Hochalm', 'Stubai', 47.1102, 11.2078, 2180, '00121000', 1, 'neustift'],
  ['franzsenn', 'Franz Senn Hut', 'Stubai', 47.0815, 11.1678, 2240, '22100012', 1, 'neustift'],
  ['winnebach', 'Winnebachsee', 'Sellrain', 47.0858, 11.0704, 2590, '00000121', 1, null],
  ['telfs', 'Telfs', 'Telfs', 47.333, 11.1024, 1100, '00001210', 1, 'telfs'],
  ['moesern', 'Mösern', 'Telfs', 47.3164, 11.1381, 1310, '00012210', 1, 'telfs'],
  ['seefeld', 'Seefeld', 'Seefeld', 47.3406, 11.2393, 2050, '00001210', 0, 'seefeld'],
  ['gatterl', 'Gatterl', 'Ehrwald', 47.3906, 11.0077, 2140, '00012200', 0, null],
  ['wank', 'Wank', 'Garmisch', 47.5067, 11.1469, 1730, '00122210', 0, 'garmisch'],
  ['hausberg', 'Hausberg', 'Garmisch', 47.4658, 11.1014, 1240, '12100000', 0, 'garmisch'],
  ['kreuzeck', 'Kreuzeck', 'Garmisch', 47.4529, 11.0697, 1590, '12100000', 0, 'garmisch'],
  ['laber', 'Laber', 'Oberammergau', 47.5858, 11.1031, 1660, '21000001', 0, 'oberammergau'],
  ['hoernle', 'Hörnle', 'Bad Kohlgrub', 47.6446, 11.054, 1380, '20000001', 0, 'kohlgrub'],
  ['staffel', 'Staffel', 'Jachenau', 47.5864, 11.4701, 1430, '01210000', 0, 'jachenau'],
  ['blombergn', 'Blomberg north', 'Bad Tölz', 47.7346, 11.5066, 1220, '22100001', 1, 'toelz'],
  ['blomberge', 'Blomberg east', 'Bad Tölz', 47.7307, 11.5124, 1190, '22200001', 0, 'toelz'],
  ['brauneck', 'Brauneck', 'Lenggries', 47.6634, 11.5233, 1540, '22222101', 0, 'lenggries'],
  ['sonnberg', 'Sonnberg', 'Kreuth', 47.6288, 11.6744, 1560, '00122210', 1, 'kreuth'],
  ['wallberg', 'Wallberg', 'Rottach-Egern', 47.6611, 11.7907, 1590, '10000122', 0, 'rottach'],
  ['christlum', 'Christlum', 'Achenkirch', 47.5027, 11.6619, 1710, '01221000', 1, 'achenkirch'],
  ['unnutz', 'Vorderunnutz', 'Achenkirch', 47.5139, 11.7381, 2050, '00001210', 0, 'achenkirch'],
  ['guffert', 'Guffert', 'Steinberg', 47.5438, 11.7935, 1960, '00001210', 1, 'steinberg'],
  ['zwoelfer', 'Zwölferkopf', 'Pertisau', 47.428, 11.696, 1440, '12100122', 0, 'pertisau'],
  ['rofan', 'Rofan', 'Maurach', 47.4412, 11.7583, 1650, '00001210', 0, 'buchau'],
  ['spieljoch', 'Spieljoch', 'Fügen', 47.3401, 11.8036, 1630, '01221000', 1, 'fuegen'],
  ['melchboden', 'Melchboden', 'Hippach', 47.2188, 11.8254, 2010, '12221000', 0, 'zell'],
  ['arbiskopf', 'Arbiskopf', 'Hippach', 47.221, 11.8221, 2130, '00122210', 1, 'zell'],
  ['penken', 'Penken', 'Mayrhofen', 47.1781, 11.8223, 1820, '02210000', 0, 'mayrhofen'],
  ['finkenberg', 'Finkenberg', 'Mayrhofen', 47.1684, 11.8096, 1910, '00122210', 0, 'mayrhofen'],
  ['perler', 'Perler', 'Schwendau', 47.2003, 11.8459, 1110, '00012100', 0, 'mayrhofen'],
  ['steineralm', 'Steiner Alm', 'Zell am Ziller', 47.2444, 11.8651, 1380, '00122100', 1, 'zell'],
  ['sonnalm', 'Sonnalm', 'Ramsau', 47.2115, 11.9039, 1160, '22100001', 1, 'mayrhofen'],
  ['rosenalm', 'Rosenalm', 'Zell am Ziller', 47.2446, 11.9472, 1870, '10000122', 1, 'zell'],
  ['ahorn', 'Ahorn', 'Mayrhofen', 47.1378, 11.8795, 1880, '10000012', 1, 'mayrhofen'],
  ['jaegerkamp', 'Jägerkamp', 'Schliersee', 47.6793, 11.9043, 1560, '00200121', 0, 'schliersee'],
  ['sonnwendjoch', 'Hinteres Sonnwendjoch', 'Bayrischzell', 47.5979, 11.9551, 1740, '00121000', 1, null],
  ['aying', 'Aying', 'Tow field', 47.9651, 11.7713, 600, '22222222', 0, 'aying', 'tow']
];
export const sectorsOf = (text: string): Fit[] => [...text].map(digit => Number(digit) as Fit);

/** Name, position, height. */
export const LANDINGS: Readonly<Record<string, readonly [name: string, lat: number, lon: number, alt: number]>> = {
  neustift: ['Neustift', 47.1121, 11.312, 980],
  fulpmes: ['Fulpmes', 47.1546, 11.355, 911],
  thaur: ['Thaur', 47.2813, 11.4692, 564],
  igls: ['Igls', 47.2283, 11.4048, 874],
  gnadenwald: ['Gnadenwald', 47.321, 11.5757, 874],
  weer: ['Weer', 47.3018, 11.6372, 562],
  steinach: ['Steinach', 47.0915, 11.4653, 1048],
  buchau: ['Buchau', 47.4308, 11.7329, 930],
  pertisau: ['Pertisau', 47.4367, 11.7007, 946],
  achenkirch: ['Achenkirch', 47.5212, 11.7056, 921],
  rottach: ['Rottach', 47.6871, 11.7778, 739],
  lenggries: ['Lenggries', 47.6812, 11.562, 696],
  toelz: ['Bad Tölz', 47.7482, 11.5229, 725],
  garmisch: ['Garmisch', 47.4961, 11.1079, 712],
  oberammergau: ['Oberammergau', 47.597, 11.0737, 859],
  kohlgrub: ['Bad Kohlgrub', 47.668, 11.0532, 820],
  mayrhofen: ['Mayrhofen', 47.1758, 11.8647, 614],
  zell: ['Zell am Ziller', 47.2355, 11.8862, 577],
  fuegen: ['Fügen', 47.3495, 11.855, 534],
  telfs: ['Telfs', 47.3031, 11.0845, 620],
  seefeld: ['Seefeld', 47.3276, 11.1948, 1203],
  schliersee: ['Schliersee', 47.7009, 11.8862, 786],
  kreuth: ['Kreuth', 47.6437, 11.7446, 777],
  jachenau: ['Jachenau', 47.6035, 11.4351, 771],
  steinberg: ['Steinberg', 47.5093, 11.8013, 1019],
  aying: ['Aying', 47.9657, 11.7729, 605]
};

export const STATIONS: readonly (readonly [id: string, name: string, lat: number, lon: number, z: number])[] = [
  ['holfuy:741', 'Jochdohlen landing', 47.14852, 11.34474, 915],
  ['holfuy:742', 'Jochdohlen launch', 47.1459, 11.3072, 2115],
  ['holfuy:1495', 'Hinterhorn', 47.33323, 11.5653, 1520],
  ['holfuy:388', 'Rofan launch', 47.444086, 11.763815, 1850],
  ['holfuy:972', 'Rofan slope', 47.44189, 11.75835, 1750],
  ['holfuy:1485', 'Spieljoch', 47.33237, 11.79462, 2100],
  ['holfuy:1473', 'Penken', 47.17592, 11.81631, 1985],
  ['holfuy:536', 'Melchboden', 47.21901, 11.82452, 2000],
  ['holfuy:487', 'Bruggerstube', 47.181185, 11.870915, 630],
  ['holfuy:575', 'Wank', 47.50676, 11.14764, 1730],
  ['holfuy:771', 'Osterfelder', 47.43917, 11.0502, 2050],
  ['holfuy:772', 'Osterfelder landing', 47.474436, 11.060652, 740],
  ['holfuy:773', 'Kreuzeck', 47.45274, 11.06951, 1650],
  ['holfuy:1670', 'Laber', 47.5861, 11.10375, 1680],
  ['holfuy:1810', 'Blomberg', 47.73443, 11.50679, 1220],
  ['holfuy:1343', 'Brauneck summit', 47.66365, 11.52303, 1555],
  ['holfuy:1516', 'Brauneck launch', 47.66338, 11.52648, 1500],
  ['holfuy:1811', 'Brauneck hut', 47.67722, 11.55288, 1555],
  ['holfuy:1202', 'Brauneck landing', 47.67909, 11.55241, 700]
];
export const STATION_KIND: StationKind = 'freeflight';

interface Zone {
  readonly name: string;
  readonly cls: string;
  readonly kind: 'ctl' | 'danger';
  readonly lo: number;
  readonly hi: number;
  readonly ring: readonly (readonly [lat: number, lon: number])[];
}
export const AIRSPACE: readonly Zone[] = [
  {
    name: 'Innsbruck CTR',
    cls: 'D',
    kind: 'ctl',
    lo: 0,
    hi: 2130,
    ring: [
      [47.3, 11.18],
      [47.3, 11.33],
      [47.29, 11.47],
      [47.27, 11.56],
      [47.238, 11.55],
      [47.235, 11.42],
      [47.24, 11.3],
      [47.262, 11.18]
    ]
  },
  {
    name: 'Innsbruck TMA',
    cls: 'D',
    kind: 'ctl',
    lo: 2900,
    hi: 4100,
    ring: [
      [47.375, 11.12],
      [47.38, 11.5],
      [47.36, 11.72],
      [47.18, 11.7],
      [47.13, 11.44],
      [47.15, 11.18],
      [47.25, 11.06]
    ]
  },
  {
    name: 'Munich TMA',
    cls: 'C',
    kind: 'ctl',
    lo: 1980,
    hi: 4100,
    ring: [
      [48.0, 11.25],
      [48.0, 11.99],
      [47.86, 11.99],
      [47.81, 11.64],
      [47.86, 11.25]
    ]
  },
  {
    name: 'Karwendel nature zone',
    cls: '',
    kind: 'danger',
    lo: 0,
    hi: 2300,
    ring: [
      [47.445, 11.44],
      [47.45, 11.54],
      [47.405, 11.59],
      [47.375, 11.52],
      [47.385, 11.43]
    ]
  }
];

export const ROUTES: readonly {
  readonly id: string;
  readonly name: string;
  readonly pts: readonly (readonly [lat: number, lon: number])[];
}[] = [
  {
    id: 'rofan',
    name: 'Rofan triangle',
    pts: [
      [47.4412, 11.7583],
      [47.354, 11.576],
      [47.2422, 11.593],
      [47.3177, 11.7697],
      [47.4308, 11.7329]
    ]
  },
  {
    id: 'stubai',
    name: 'Stubai and back',
    pts: [
      [47.1451, 11.3078],
      [47.0608, 11.247],
      [47.1451, 11.3078],
      [47.1546, 11.355]
    ]
  },
  {
    id: 'karwendel',
    name: 'Karwendel crossing',
    pts: [
      [47.3052, 11.3774],
      [47.402, 11.43],
      [47.5027, 11.6619],
      [47.6611, 11.7907],
      [47.6871, 11.7778]
    ]
  },
  {
    id: 'ziller',
    name: 'Zillertal out and return',
    pts: [
      [47.1781, 11.8223],
      [47.3401, 11.8036],
      [47.1781, 11.8223],
      [47.1758, 11.8647]
    ]
  }
];
