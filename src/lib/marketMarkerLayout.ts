export type MarkerPoint = {
  id: string;
  x: number;
  y: number;
  radius: number;
  showLabel: boolean;
};

export type MarkerSize = { width: number; height: number };
type Box = MarkerSize & { x: number; y: number };
const clamp = (x: number, min: number, max: number) => Math.max(min, Math.min(x, max));
export const targetRadius = (point: MarkerPoint) => Math.max(12, Math.ceil(point.radius) + 4);

// Clip only the overlapping parts of adjacent circular targets. Each side of the
// perpendicular bisector belongs to the closest market, regardless of DOM order.
export function markerClip(point: MarkerPoint, points: MarkerPoint[]) {
  const r = targetRadius(point);
  let vertices: [number, number][] | undefined;
  for (const other of points) {
    if (other === point) continue;
    const dx = other.x - point.x, dy = other.y - point.y;
    const d2 = dx * dx + dy * dy;
    if (d2 === 0 || d2 >= (r + targetRadius(other)) ** 2) continue;
    const polygon: [number, number][] = vertices ?? [[-r, -r], [r, -r], [r, r], [-r, r]];
    vertices = [];
    for (let i = 0; i < polygon.length; i++) {
      const [x, y] = polygon[i];
      const [u, v] = polygon[(i + 1) % polygon.length];
      const a = x * dx + y * dy - d2 / 2;
      const b = u * dx + v * dy - d2 / 2;
      if (a <= 0) vertices.push([x, y]);
      if ((a <= 0) !== (b <= 0)) {
        const t = a / (a - b);
        vertices.push([x + (u - x) * t, y + (v - y) * t]);
      }
    }
  }
  return vertices ? `polygon(${vertices.map(([x, y]) => `${(x + r).toFixed(2)}px ${(y + r).toFixed(2)}px`).join(',')})` : '';
}

function overlaps(a: Box, b: Box, gap: number) {
  return a.x < b.x + b.width + gap && b.x < a.x + a.width + gap &&
    a.y < b.y + b.height + gap && b.y < a.y + a.height + gap;
}

// All markets use the same vertical leader. The text can slide along its
// top edge, but the line always stays at the projected x of its own dot.
const alignment = [0, -0.5, 0.5, -1, 1];

export function placeMarketLabels(points: MarkerPoint[], sizes: Map<string, MarkerSize>, viewport: MarkerSize, globe: boolean) {
  const placed = new Map<string, Box>();
  const stems: Box[] = [];
  const boxes: Box[] = globe
    ? [{ x: 0, y: 0, width: 205, height: 109 }, { x: viewport.width - 108, y: 0, width: 108, height: 94 }]
    : [{ x: 0, y: 0, width: viewport.width, height: 84 }, { x: viewport.width - 120, y: viewport.height - 52, width: 120, height: 52 }];
  const compact = !globe && viewport.width < 600;
  const gap = compact ? 2 : 4;
  // Read top to bottom, giving the eastern point of a close pair first choice.
  for (const p of [...points].sort((a, b) => (a.y - b.y) - 0.2 * (a.x - b.x))) {
    const size = sizes.get(p.id);
    if (!p.showLabel || !size?.width || !size.height) continue;
    const { width, height } = size;
    const bottom = viewport.height - height - 4;
    const minY = p.y + targetRadius(p) + (globe ? 5 : 0.5);
    const idealY = Math.min(bottom, minY + (globe ? 7 : compact ? 3 : 6));
    // At the bottom rim the point itself may fill the remaining height.
    // Dock the caption beside the stem rather than covering the target.
    const crowdedEdge = bottom < minY;
    const shift = crowdedEdge ? width / 2 + targetRadius(p) + 2 : width / 2 - (globe ? 5 : 2);
    let best: Box | undefined;
    let bestCost = Infinity;
    for (const bias of alignment) {
      const x = clamp(p.x - width / 2 + bias * shift, 4, viewport.width - width - 4);
      const box = { x, y: idealY, width, height };
      // Start at the preferred distance. For tighter gaps, try a shorter stem
      // before jumping below the next obstructing marker or caption.
      for (let i = 0; i < points.length + boxes.length + 2; i++) {
        let floor = box.y, cost = Math.abs(box.y - idealY) + Math.abs(bias) * 12;
        for (const m of points) {
          const dx = Math.abs(clamp(m.x, x, x + width) - m.x);
          const radius = targetRadius(m) + 0.25;
          if (dx >= radius) continue;
          const dy = Math.sqrt(radius * radius - dx * dx);
          if (m.y - dy < box.y + height && m.y + dy > box.y) {
            floor = Math.max(floor, m.y + dy + 0.5);
            cost += 10000;
          }
          if (dx < 2 && m !== p && !placed.has(m.id) && m.y < box.y && m.y > box.y - 30) cost += 34;
        }
        const stem = { x: p.x, y: p.y, width: 0, height: box.y - p.y };
        for (const b of boxes) {
          if (overlaps(box, b, gap)) {
            floor = Math.max(floor, b.y + b.height + gap + 0.1);
            cost += 1000;
          }
          if (overlaps(stem, b, 1)) cost += 65;
        }
        for (const s of stems) if (overlaps(box, s, 1)) cost += 65;
        if (cost < bestCost) {
          best = { ...box };
          bestCost = cost;
        }
        if (floor === box.y || bestCost === 0) break;
        if (i === 0 && minY < idealY) box.y = minY;
        else if (floor > bottom) break;
        else box.y = floor;
      }
      if (!bestCost) break;
    }
    if (!best) continue;
    placed.set(p.id, best);
    boxes.push(best);
    stems.push({ x: p.x, y: p.y, width: 0, height: best.y - p.y });
  }
  return placed;
}

// Leave breaks in long stems behind another price or market dot. This is
// visual only: the leader never participates in pointer hit testing.
export function leaderMask(p: MarkerPoint, points: MarkerPoint[], labels: Map<string, Box>, start: number, length: number) {
  if (length <= 0) return '';
  const top = p.y + start;
  const cuts: [number, number][] = [];
  for (const [id, b] of labels) {
    if (id !== p.id && b.y < top + length && b.y + b.height > top && p.x > b.x - 1 && p.x < b.x + b.width + 1) {
      cuts.push([b.y - top, b.y + b.height - top]);
    }
  }
  for (const m of points) {
    if (m !== p && Math.abs(m.x - p.x) < m.radius + 1 && m.y + m.radius > top && m.y - m.radius < top + length) {
      cuts.push([m.y - m.radius - 1 - top, m.y + m.radius + 1 - top]);
    }
  }
  if (!cuts.length) return '';
  const stops = cuts.sort(([a], [b]) => a - b).map(([a, b]) =>
    `#000 ${a}px, transparent ${a}px ${b}px, #000 ${b}px`);
  return `linear-gradient(to bottom, ${stops.join(',')})`;
}
