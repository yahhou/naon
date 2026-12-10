import React from 'react';
import { RadarAxis } from '../services/training';

/**
 * Dependency-free SVG radar chart (Status tab centerpiece).
 *
 * 5 axes on a pentagon grid; the data polygon is a translucent amber fill
 * with a solid stroke. Grid rings are drawn as faint pentagons; each axis
 * carries a TWO-LINE label (name / percentage) placed just outside the
 * pentagon. Paddings below are sized so two-line monospace labels never
 * spill outside the viewBox (labels were clipping on small screens).
 */

interface RadarChartProps {
  axes: RadarAxis[];
  /** SVG viewBox width in px (the chart scales to fit its container). */
  size?: number;
}

// Both-side two-line labels need ~66px; the top/bottom labels are narrower
// (placed near the vertical centre-line) so vertical padding is smaller.
const PAD_X = 70;
const PAD_Y = 46;

function axisPoint(cx: number, cy: number, radius: number, index: number, total: number) {
  // Axis 0 points up; the remaining axes fan out clockwise.
  const angle = -Math.PI / 2 + (2 * Math.PI * index) / total;
  return {
    x: cx + radius * Math.cos(angle),
    y: cy + radius * Math.sin(angle),
  };
}

function polygonPoints(cx: number, cy: number, radius: number, total: number): string {
  return Array.from({ length: total }, (_, i) => {
    const pt = axisPoint(cx, cy, radius, i, total);
    return `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`;
  }).join(' ');
}

function dataPoints(cx: number, cy: number, radius: number, axes: RadarAxis[]): Array<{ x: number; y: number }> {
  const total = axes.length;
  return axes.map((axis, i) => {
    const value = Math.max(0.02, Math.min(1, axis.value)); // keep a visible sliver at 0
    return axisPoint(cx, cy, radius * value, i, total);
  });
}

export const RadarChart: React.FC<RadarChartProps> = ({ axes, size = 300 }) => {
  const width = size;
  const height = size;
  const cx = width / 2;
  const cy = height / 2;
  // Radius is limited by BOTH edges so side labels never spill out.
  const radius = Math.min(cx - PAD_X, cy - PAD_Y);
  const count = axes.length;
  const data = dataPoints(cx, cy, radius, axes);
  const RINGS = [1 / 3, 2 / 3, 1];

  // Two-line label positions: name (x1,y1) + percentage right below.
  const labelPos = axes.map((_, i) => {
    const pt = axisPoint(cx, cy, radius, i, count);
    const isTop = Math.abs(pt.y - (cy - radius)) < 2;
    const isBottom = pt.y > cy + 4;
    const anchor =
      isTop || Math.abs(pt.x - cx) < 8 ? 'middle' : pt.x > cx ? 'start' : 'end';
    const x = pt.x > cx ? pt.x + 4 : pt.x < cx ? pt.x - 4 : pt.x;
    // Top label sits fully above the vertex; bottom/side labels hang below it.
    const y1 = isTop ? pt.y - (radius > 40 ? 14 : 8) : pt.y + 2;
    return { x, y1, y2: isBottom ? y1 + 11 : y1 + 11, anchor, isTop };
  });

  return (
    <svg width="100%" viewBox={`0 0 ${width} ${height}`} className="max-w-sm mx-auto block" role="img" aria-label="Learning radar chart">
      {/* Grid: concentric pentagon rings */}
      {RINGS.map((r, ri) => (
        <polygon
          key={ri}
          points={polygonPoints(cx, cy, radius * r, count)}
          fill="none"
          className="stroke-stone-200 dark:stroke-stone-700"
          strokeWidth={ri === RINGS.length - 1 ? 1.2 : 0.8}
        />
      ))}
      {/* Axis spokes */}
      {Array.from({ length: count }, (_, i) => {
        const pt = axisPoint(cx, cy, radius, i, count);
        return (
          <line
            key={i}
            x1={cx}
            y1={cy}
            x2={pt.x}
            y2={pt.y}
            className="stroke-stone-200 dark:stroke-stone-700"
            strokeWidth={0.8}
          />
        );
      })}

      {/* Data polygon: translucent fill + solid stroke */}
      <polygon
        points={data.map((pt) => `${pt.x.toFixed(2)},${pt.y.toFixed(2)}`).join(' ')}
        className="fill-amber-400/25 stroke-amber-500"
        strokeWidth={1.8}
        strokeLinejoin="round"
      />
      {/* Vertices */}
      {data.map((pt, i) => (
        <circle
          key={i}
          cx={pt.x}
          cy={pt.y}
          r={3}
          className="fill-amber-500"
        />
      ))}

      {/* Axis labels: two stacked lines (name / percentage) */}
      {axes.map((axis, i) => {
        const pos = labelPos[i];
        return (
          <g key={i}>
            <text
              x={pos.x}
              y={pos.y1}
              textAnchor={pos.anchor as 'start' | 'middle' | 'end'}
              className="fill-stone-500 dark:fill-stone-400"
              style={{ fontSize: 10.5, fontFamily: 'ui-monospace, monospace' }}
            >
              {axis.label}
            </text>
            <text
              x={pos.x}
              y={pos.y2}
              textAnchor={pos.anchor as 'start' | 'middle' | 'end'}
              className="fill-stone-800 dark:fill-stone-100 font-semibold"
              style={{ fontSize: 11.5, fontFamily: 'ui-monospace, monospace' }}
            >
              {Math.round(axis.value * 100)}%
            </text>
          </g>
        );
      })}
    </svg>
  );
};

export default RadarChart;
