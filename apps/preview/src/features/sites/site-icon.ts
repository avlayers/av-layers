import { HAZARD_RED, HAZARD_RIM } from './launch-fit';

/** The launch icon: a paraglider wing in `ink` over a `halo` outline, 64 px square. */
export function wingIcon(ink: string, halo: string, doc: Document = document): ImageData {
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  g.lineCap = g.lineJoin = 'round';
  for (const [colour, width] of [[halo, 9], [ink, 2.5]] as const) {
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = width;
    g.beginPath(); g.moveTo(10, 30); g.quadraticCurveTo(32, 2, 54, 30); g.quadraticCurveTo(32, 16, 10, 30); g.closePath();
    g.stroke(); g.fill();
    g.lineWidth = Math.max(2, width * 0.6);
    g.beginPath(); g.moveTo(14, 30); g.lineTo(32, 52); g.lineTo(50, 30); g.moveTo(32, 24); g.lineTo(32, 52); g.stroke();
    g.beginPath(); g.arc(32, 54, 4.5 + width * 0.3, 0, 2 * Math.PI); g.fill();
  }
  return g.getImageData(0, 0, 64, 64);
}

/** The saved-place icon: a five-point star in `ink` over a `halo` outline, 64 px square. */
export function starIcon(ink: string, halo: string, doc: Document = document): ImageData {
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  g.lineCap = g.lineJoin = 'round';
  const trace = () => {
    g.beginPath();
    for (let i = 0; i < 10; i++) {
      const r = i % 2 === 0 ? 23 : 10.5, a = -Math.PI / 2 + i * Math.PI / 5;
      const x = 32 + r * Math.cos(a), y = 32 + r * Math.sin(a);
      if (i === 0) g.moveTo(x, y); else g.lineTo(x, y);
    }
    g.closePath();
  };
  for (const [colour, width] of [[halo, 10], [ink, 2]] as const) {
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = width;
    trace(); g.stroke(); g.fill();
  }
  return g.getImageData(0, 0, 64, 64);
}

/** A full warning disc or an interrupted ring for missing weather. */
export function weatherIcon(warning: boolean): ImageData {
  const canvas = document.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  g.arc(32, 32, 27, 0, 2 * Math.PI);
  g.fillStyle = warning ? HAZARD_RED : '#fff';
  g.fill();
  g.lineWidth = 5;
  g.strokeStyle = '#fff';
  g.stroke();
  if (!warning) {
    g.strokeStyle = '#444d57';
    g.setLineDash([14, 7.2]);
    g.stroke();
  }
  g.fillStyle = warning ? '#fff' : '#333b45';
  g.textAlign = 'center';
  g.font = 'bold 46px sans-serif';
  g.fillText(warning ? '!' : '?', 32, 48);
  return g.getImageData(0, 0, 64, 64);
}

/** A low-zoom hazard marker: a dark-rimmed red warning triangle over a white halo, 64 px square. */
export function hazardDotIcon(doc: Document = document): ImageData {
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 64;
  const g = canvas.getContext('2d')!;
  g.lineJoin = 'round';
  g.beginPath();
  g.moveTo(32, 8); g.lineTo(56, 52); g.lineTo(8, 52);
  g.closePath();
  g.strokeStyle = '#fff'; g.lineWidth = 12; g.stroke();
  g.strokeStyle = HAZARD_RIM; g.lineWidth = 6; g.stroke();
  g.fillStyle = HAZARD_RED; g.fill();
  return g.getImageData(0, 0, 64, 64);
}
