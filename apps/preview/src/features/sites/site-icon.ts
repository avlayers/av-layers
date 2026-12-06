/** The launch icon: a paraglider wing in `ink` over a `halo` outline, 128 px square (drawn on a 64 px grid at 2×) so it stays sharp at 38 px on 3× screens. */
export function wingIcon(ink: string, halo: string, doc: Document = document): ImageData {
  const canvas = doc.createElement('canvas');
  canvas.width = canvas.height = 128;
  const g = canvas.getContext('2d')!;
  g.scale(2, 2);
  g.lineCap = g.lineJoin = 'round';
  for (const [colour, width] of [[halo, 11], [ink, 4.5]] as const) {
    g.strokeStyle = g.fillStyle = colour;
    g.lineWidth = width;
    g.beginPath(); g.moveTo(10, 30); g.quadraticCurveTo(32, 2, 54, 30); g.quadraticCurveTo(32, 22, 10, 30); g.closePath();
    g.stroke(); g.fill();
    g.lineWidth = Math.max(2, width * 0.6);
    g.beginPath(); g.moveTo(14, 30); g.lineTo(32, 52); g.lineTo(50, 30); g.moveTo(32, 24); g.lineTo(32, 52); g.stroke();
    g.beginPath(); g.arc(32, 54, 4.5 + width * 0.3, 0, 2 * Math.PI); g.fill();
  }
  return g.getImageData(0, 0, 128, 128);
}
