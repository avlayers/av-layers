/** Real launches (ParaglidingEarth, OpenStreetMap) of the sample region. Airspace and routes are invented. */
import type { Fit } from '@av/sky';

type LaunchRow = readonly [
  id: string,
  name: string,
  area: string,
  lat: number,
  lon: number,
  alt: number,
  sectors: string,
  guessed: 0 | 1,
  tow?: 'tow'
];
/** Suitability by direction, clockwise from north: 2 good, 1 possible. */
export const LAUNCHES: readonly LaunchRow[] = [
  ['elfer', 'Elfer', 'Neustift', 47.0986, 11.3243, 1790, '12100000', 0],
  ['kreuzjoch', 'Kreuzjoch', 'Fulpmes', 47.1451, 11.3078, 2080, '00122100', 0],
  ['seegrube', 'Seegrube', 'Innsbruck', 47.3052, 11.3774, 1900, '00122210', 0],
  ['patscherkofel', 'Patscherkofel', 'Igls', 47.2102, 11.4593, 2150, '21000012', 1],
  ['thaurer', 'Thaurer Alm', 'Thaur', 47.3146, 11.4524, 1480, '00121000', 1],
  ['hinterhorn', 'Hinterhorn Alm', 'Gnadenwald', 47.333, 11.5718, 1450, '00012100', 1],
  ['largotz', 'Largotz', 'Weer', 47.2422, 11.593, 2160, '22100012', 0],
  ['bergeralm', 'Bergeralm', 'Steinach', 47.0653, 11.4473, 1990, '21000012', 1],
  ['habicht', 'Habicht', 'Stubai', 47.0399, 11.2865, 2860, '00121000', 1],
  ['sedocker', 'Sedocker Hochalm', 'Stubai', 47.1102, 11.2078, 2180, '00121000', 1],
  ['franzsenn', 'Franz Senn Hut', 'Stubai', 47.0815, 11.1678, 2240, '22100012', 1],
  ['winnebach', 'Winnebachsee', 'Sellrain', 47.0858, 11.0704, 2590, '00000121', 1],
  ['telfs', 'Telfs', 'Telfs', 47.333, 11.1024, 1100, '00001210', 1],
  ['moesern', 'Mösern', 'Telfs', 47.3164, 11.1381, 1310, '00012210', 1],
  ['seefeld', 'Seefeld', 'Seefeld', 47.3406, 11.2393, 2050, '00001210', 0],
  ['wank', 'Wank', 'Garmisch', 47.5067, 11.1469, 1730, '00122210', 0],
  ['hausberg', 'Hausberg', 'Garmisch', 47.4658, 11.1014, 1240, '12100000', 0],
  ['kreuzeck', 'Kreuzeck', 'Garmisch', 47.4529, 11.0697, 1590, '12100000', 0],
  ['laber', 'Laber', 'Oberammergau', 47.5858, 11.1031, 1660, '21000001', 0],
  ['hoernle', 'Hörnle', 'Bad Kohlgrub', 47.6446, 11.054, 1380, '20000001', 0],
  ['staffel', 'Staffel', 'Jachenau', 47.5864, 11.4701, 1430, '01210000', 0],
  ['blombergn', 'Blomberg north', 'Bad Tölz', 47.7346, 11.5066, 1220, '22100001', 1],
  ['blomberge', 'Blomberg east', 'Bad Tölz', 47.7307, 11.5124, 1190, '22200001', 0],
  ['brauneck', 'Brauneck', 'Lenggries', 47.6634, 11.5233, 1540, '22222101', 0],
  ['sonnberg', 'Sonnberg', 'Kreuth', 47.6288, 11.6744, 1560, '00122210', 1],
  ['wallberg', 'Wallberg', 'Rottach-Egern', 47.6611, 11.7907, 1590, '10000122', 0],
  ['christlum', 'Christlum', 'Achenkirch', 47.5027, 11.6619, 1710, '01221000', 1],
  ['unnutz', 'Vorderunnutz', 'Achenkirch', 47.5139, 11.7381, 2050, '00001210', 0],
  ['guffert', 'Guffert', 'Steinberg', 47.5438, 11.7935, 1960, '00001210', 1],
  ['zwoelfer', 'Zwölferkopf', 'Pertisau', 47.428, 11.696, 1440, '12100122', 0],
  ['rofan', 'Rofan', 'Maurach', 47.4412, 11.7583, 1650, '00001210', 0],
  ['spieljoch', 'Spieljoch', 'Fügen', 47.3401, 11.8036, 1630, '01221000', 1],
  ['melchboden', 'Melchboden', 'Hippach', 47.2188, 11.8254, 2010, '12221000', 0],
  ['arbiskopf', 'Arbiskopf', 'Hippach', 47.221, 11.8221, 2130, '00122210', 1],
  ['penken', 'Penken', 'Mayrhofen', 47.1781, 11.8223, 1820, '02210000', 0],
  ['finkenberg', 'Finkenberg', 'Mayrhofen', 47.1684, 11.8096, 1910, '00122210', 0],
  ['perler', 'Perler', 'Schwendau', 47.2003, 11.8459, 1110, '00012100', 0],
  ['steineralm', 'Steiner Alm', 'Zell am Ziller', 47.2444, 11.8651, 1380, '00122100', 1],
  ['sonnalm', 'Sonnalm', 'Ramsau', 47.2115, 11.9039, 1160, '22100001', 1],
  ['rosenalm', 'Rosenalm', 'Zell am Ziller', 47.2446, 11.9472, 1870, '10000122', 1],
  ['ahorn', 'Ahorn', 'Mayrhofen', 47.1378, 11.8795, 1880, '10000012', 1],
  ['jaegerkamp', 'Jägerkamp', 'Schliersee', 47.6793, 11.9043, 1560, '00200121', 0],
  ['sonnwendjoch', 'Hinteres Sonnwendjoch', 'Bayrischzell', 47.5979, 11.9551, 1740, '00121000', 1],
  ['aying', 'Aying', 'Tow field', 47.9651, 11.7713, 600, '22222222', 0, 'tow']
];
export const sectorsOf = (text: string): Fit[] => [...text].map(digit => Number(digit) as Fit);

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
