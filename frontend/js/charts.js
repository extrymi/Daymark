/**
 * Custom zero-dependency SVG charts for Daymark (Stage 2):
 * 1) 6-Axis RPG Muscle Radar (chest, back, arms, legs, core, stamina)
 * 2) Per-Exercise Progression Line/Area Chart (best set & daily volume)
 */

const SVG_NS = 'http://www.w3.org/2000/svg';

function svgEl(tag, attrs = {}, text = null) {
  const el = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) {
    el.setAttribute(k, String(v));
  }
  if (text !== null) el.textContent = String(text);
  return el;
}

export function renderRpgRadar(container, musclesMap, muscleOrder) {
  container.textContent = '';
  const size = 280;
  const cx = size / 2;
  const cy = size / 2;
  const maxR = 96;
  const n = muscleOrder.length;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${size} ${size}`,
    class: 'rpg-radar-svg',
    role: 'img',
    'aria-label': 'RPG-радар 6 групп мышц',
  });

  // Concentric pentagon/hexagon rings for Stages 1..4 + max (5.0)
  for (let ring = 1; ring <= 5; ring++) {
    const r = (maxR * ring) / 5;
    const pts = [];
    for (let i = 0; i < n; i++) {
      const ang = -Math.PI / 2 + (2 * Math.PI * i) / n;
      pts.push(`${(cx + Math.cos(ang) * r).toFixed(1)},${(cy + Math.sin(ang) * r).toFixed(1)}`);
    }
    svg.appendChild(svgEl('polygon', {
      points: pts.join(' '),
      fill: ring % 2 === 0 ? 'rgba(255,255,255,0.015)' : 'none',
      stroke: ring === 5 ? '#434f6e' : '#2b344a',
      'stroke-width': ring === 5 ? 1.2 : 0.9,
    }));
  }

  // Axis spokes + short Russian labels
  const currentPts = [];
  const peakPts = [];

  muscleOrder.forEach((m, i) => {
    const ang = -Math.PI / 2 + (2 * Math.PI * i) / n;
    const xEnd = cx + Math.cos(ang) * maxR;
    const yEnd = cy + Math.sin(ang) * maxR;
    svg.appendChild(svgEl('line', {
      x1: cx,
      y1: cy,
      x2: xEnd.toFixed(1),
      y2: yEnd.toFixed(1),
      stroke: '#2e3850',
      'stroke-width': 1,
    }));

    const data = musclesMap[m.id] || { score: 0, peak_score: 0, stage: 0 };
    // Ensure a small visible core dot even at score 0 so the radar feels alive
    const curR = Math.max(6, (Math.min(5, data.score) / 5) * maxR);
    const pkR = Math.max(6, (Math.min(5, data.peak_score || data.score) / 5) * maxR);
    currentPts.push({
      x: cx + Math.cos(ang) * curR,
      y: cy + Math.sin(ang) * curR,
      color: m.color,
    });
    peakPts.push(`${(cx + Math.cos(ang) * pkR).toFixed(1)},${(cy + Math.sin(ang) * pkR).toFixed(1)}`);

    const lx = cx + Math.cos(ang) * (maxR + 22);
    const ly = cy + Math.sin(ang) * (maxR + 18) + 4;
    svg.appendChild(svgEl('text', {
      x: lx.toFixed(1),
      y: ly.toFixed(1),
      'text-anchor': 'middle',
      fill: '#d8d2c5',
      'font-size': 11,
      'font-weight': 600,
    }, m.short));
  });

  // Peak (muscle memory) ghost outline if higher than current
  svg.appendChild(svgEl('polygon', {
    points: peakPts.join(' '),
    fill: 'none',
    stroke: 'rgba(199, 125, 255, 0.45)',
    'stroke-width': 1.2,
    'stroke-dasharray': '3,3',
  }));

  // Active muscle polygon
  svg.appendChild(svgEl('polygon', {
    points: currentPts.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' '),
    fill: 'rgba(232, 168, 72, 0.24)',
    stroke: '#e8a848',
    'stroke-width': 2,
  }));

  currentPts.forEach((p) => {
    svg.appendChild(svgEl('circle', {
      cx: p.x.toFixed(1),
      cy: p.y.toFixed(1),
      r: 3.6,
      fill: p.color,
      stroke: '#10131c',
      'stroke-width': 1.4,
    }));
  });

  container.appendChild(svg);
}

export function renderExerciseChart(container, series, metric = 'best_set') {
  container.textContent = '';
  const points = series && series.points ? series.points : [];
  if (!points.length) {
    const empty = document.createElement('div');
    empty.className = 'muted small';
    empty.style.padding = '18px 0';
    empty.textContent = 'Нет записей за выбранный период. Запиши пару подходов — и график оживёт!';
    container.appendChild(empty);
    return;
  }

  const W = 560;
  const H = 200;
  const pad = { top: 18, right: 18, bottom: 30, left: 44 };
  const plotW = W - pad.left - pad.right;
  const plotH = H - pad.top - pad.bottom;

  const vals = points.map((p) => Number(p[metric] || 0));
  const maxV = Math.max(1, ...vals) * 1.15;
  const minV = 0;

  const svg = svgEl('svg', {
    viewBox: `0 0 ${W} ${H}`,
    class: 'line-chart-svg',
    role: 'img',
    'aria-label': `График прогресса: ${series.exercise_name}`,
  });

  // Horizontal grid lines (4 steps)
  for (let i = 0; i <= 4; i++) {
    const y = pad.top + (plotH * i) / 4;
    const vLbl = Math.round(maxV - ((maxV - minV) * i) / 4);
    svg.appendChild(svgEl('line', {
      x1: pad.left,
      y1: y.toFixed(1),
      x2: W - pad.right,
      y2: y.toFixed(1),
      stroke: '#252d42',
      'stroke-width': 1,
    }));
    svg.appendChild(svgEl('text', {
      x: pad.left - 8,
      y: (y + 4).toFixed(1),
      'text-anchor': 'end',
      fill: '#8e98b0',
      'font-size': 10.5,
    }, String(vLbl)));
  }

  const coords = points.map((p, i) => {
    const x = points.length === 1
      ? pad.left + plotW / 2
      : pad.left + (plotW * i) / (points.length - 1);
    const y = pad.top + plotH - ((Number(p[metric] || 0) - minV) / (maxV - minV)) * plotH;
    return { x, y, point: p };
  });

  const lineColor = metric === 'best_set' ? '#e8a848' : '#52b788';
  const fillColor = metric === 'best_set' ? 'rgba(232,168,72,0.16)' : 'rgba(82,183,136,0.16)';

  if (coords.length > 1) {
    const areaD = [
      `M ${coords[0].x.toFixed(1)} ${(pad.top + plotH).toFixed(1)}`,
      ...coords.map((c) => `L ${c.x.toFixed(1)} ${c.y.toFixed(1)}`),
      `L ${coords[coords.length - 1].x.toFixed(1)} ${(pad.top + plotH).toFixed(1)}`,
      'Z',
    ].join(' ');
    svg.appendChild(svgEl('path', { d: areaD, fill: fillColor }));

    const lineD = coords.map((c, idx) => `${idx === 0 ? 'M' : 'L'} ${c.x.toFixed(1)} ${c.y.toFixed(1)}`).join(' ');
    svg.appendChild(svgEl('path', {
      d: lineD,
      fill: 'none',
      stroke: lineColor,
      'stroke-width': 2.2,
      'stroke-linejoin': 'round',
      'stroke-linecap': 'round',
    }));
  }

  coords.forEach((c) => {
    const dot = svgEl('circle', {
      cx: c.x.toFixed(1),
      cy: c.y.toFixed(1),
      r: coords.length > 35 ? 2.5 : 4,
      fill: lineColor,
      stroke: '#10131c',
      'stroke-width': 1.3,
    });
    const unit = series.unit === 'seconds' ? 'сек' : 'раз';
    const title = svgEl('title', {}, `${c.point.date}: лучший ${c.point.best_set} ${unit}, всего за день ${c.point.daily_total} ${unit} (${c.point.sets} подх.)`);
    dot.appendChild(title);
    svg.appendChild(dot);
  });

  // X-axis first, middle, last date labels
  const labelIdxs = coords.length <= 2
    ? coords.map((_, i) => i)
    : [0, Math.floor((coords.length - 1) / 2), coords.length - 1];
  const seen = new Set();
  labelIdxs.forEach((idx) => {
    if (seen.has(idx)) return;
    seen.add(idx);
    const c = coords[idx];
    svg.appendChild(svgEl('text', {
      x: c.x.toFixed(1),
      y: H - 8,
      'text-anchor': idx === 0 ? 'start' : (idx === coords.length - 1 ? 'end' : 'middle'),
      fill: '#8e98b0',
      'font-size': 10.5,
    }, c.point.date.slice(5)));
  });

  container.appendChild(svg);
}
