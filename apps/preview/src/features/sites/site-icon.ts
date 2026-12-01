/** The launch icon: a paraglider wing in `ink` over a `halo` outline, 64 px drawn for a 16 px sprite at `pixelRatio` 4. */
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
