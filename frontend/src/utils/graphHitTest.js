/** Find the closest visible directed transfer at a canvas point. */
export function nearestEdgeAt(points, edges, x, y, threshold = 11) {
  const coordinates = new Map(points.map(point => [point.id, point]));
  let nearest = null;
  let minimum = threshold;
  for (const edge of edges.slice(0, 12000)) {
    const a = coordinates.get(edge.from);
    const b = coordinates.get(edge.to);
    if (!a || !b) continue;
    const vx = b.x - a.x;
    const vy = b.y - a.y;
    const length = vx * vx + vy * vy;
    if (length < 1) continue;
    const t = Math.max(0, Math.min(1, ((x - a.x) * vx + (y - a.y) * vy) / length));
    const distance = Math.hypot(x - (a.x + t * vx), y - (a.y + t * vy));
    if (distance < minimum) { minimum = distance; nearest = edge; }
  }
  return nearest;
}

/** Project a directed arc into screen space. Reversing endpoints bends the arc
 * to the other side, separating reciprocal transfers. */
export function curvePoint(a, b, t, curved = true) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const length = Math.hypot(dx, dy);
  const bend = curved && length > 1 ? Math.min(32, length * 0.16) : 0;
  const offset = 4 * t * (1 - t) * bend;
  return {
    x: a.x + dx * t - (length ? dy / length * offset : 0),
    y: a.y + dy * t + (length ? dx / length * offset : 0),
  };
}

export function nearestCurveAt(points, edges, x, y, threshold = 11) {
  const coordinates = new Map(points.map(point => [point.id, point]));
  const segments = edges.length > 1500 ? 1 : 6;
  let nearest = null;
  let minimum = threshold;
  for (const edge of edges.slice(0, 12000)) {
    const a = coordinates.get(edge.from);
    const b = coordinates.get(edge.to);
    if (!a || !b) continue;
    let start = a;
    for (let index = 1; index <= segments; index++) {
      const end = curvePoint(a, b, index / segments, segments > 1);
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = dx * dx + dy * dy;
      const t = length ? Math.max(0, Math.min(1, ((x - start.x) * dx + (y - start.y) * dy) / length)) : 0;
      const distance = Math.hypot(x - start.x - t * dx, y - start.y - t * dy);
      if (distance < minimum) {
        minimum = distance;
        nearest = edge;
      }
      start = end;
    }
  }
  return nearest;
}
