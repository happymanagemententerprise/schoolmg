import Raphael from 'raphael';
import './charts.css';

const charts = new Map();
const ink = '#334740';
const muted = '#65756f';
const grid = '#e1e9e5';
const accent = '#287b70';
const clamp = value => Math.max(0, Math.min(100, value));

function dispose(host) {
  const chart = charts.get(host);
  if (!chart) return;
  chart.observer?.disconnect();
  chart.paper?.remove();
  charts.delete(host);
}

// All chart values also appear as text, including when SVG is unavailable.
export function renderRaphaelChart(host, { title, points = [], type = 'bars', suffix = '%', animate = true }) {
  if (!host) return () => {};
  for (const existing of charts.keys()) if (!existing.isConnected) dispose(existing);
  dispose(host);
  host.replaceChildren();
  const data = points.filter(p => p && p.value !== null && p.value !== undefined && Number.isFinite(Number(p.value)))
    .map(p => ({ label: String(p.label), value: Number(p.value), detail: p.detail }));
  if (!data.length) {
    const empty = document.createElement('p');
    empty.className = 'chart-empty';
    empty.textContent = 'No recorded values are available for this chart yet.';
    host.append(empty);
    return () => {};
  }
  const stage = document.createElement('div');
  stage.className = 'raphael-stage';
  stage.setAttribute('aria-hidden', 'true');
  const detail = document.createElement('p');
  detail.className = 'chart-detail';
  detail.setAttribute('role', 'status');
  detail.textContent = 'Select or hover over a value for details.';
  const values = document.createElement('details');
  values.className = 'chart-values';
  const summary = document.createElement('summary');
  summary.textContent = `${title} values`;
  const list = document.createElement('ul');
  data.forEach(p => {
    const item = document.createElement('li');
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = `${p.label}: ${p.value}${suffix}${p.detail ? ` · ${p.detail}` : ''}`;
    button.addEventListener('click', () => { detail.textContent = button.textContent; });
    item.append(button);
    list.append(item);
  });
  values.append(summary, list);
  host.append(stage, detail, values);
  if (!Raphael.svg && !Raphael.vml) {
    stage.hidden = true;
    detail.textContent = 'Open the values below to explore this chart.';
    return () => {};
  }
  const chart = { paper: null, observer: null, active: true, width: 0 };
  charts.set(host, chart);
  const motion = () => animate && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const draw = () => {
    if (!chart.active || !host.isConnected) return;
    const width = Math.round(stage.getBoundingClientRect().width);
    if (width < 120 || width === chart.width) return;
    chart.width = width;
    chart.paper?.remove();
    const height = type === 'line' ? 210 : Math.max(85, data.length * 42 + 12);
    const paper = chart.paper = Raphael(stage, width, height);
    const label = (x, y, text, anchor = 'middle', color = muted) => paper.text(x, y, text)
      .attr({ 'text-anchor': anchor, fill: color, 'font-family': 'Arial, sans-serif', 'font-size': 11 });
    const interactive = (shape, p) => {
      const show = () => { detail.textContent = `${p.label}: ${p.value}${suffix}${p.detail ? ` · ${p.detail}` : ''}`; };
      const highlight = () => {
        show();
        const attrs = shape.type === 'circle' ? { r: 7 } : { opacity: 0.75 };
        if (motion()) shape.stop().animate(attrs, 140);
        else shape.attr(attrs);
      };
      const reset = () => {
        const attrs = shape.type === 'circle' ? { r: 5 } : { opacity: 1 };
        if (motion()) shape.stop().animate(attrs, 140);
        else shape.attr(attrs);
      };
      shape.node.addEventListener('pointerenter', highlight);
      shape.node.addEventListener('pointerleave', reset);
      shape.node.addEventListener('click', show);
      shape.node.setAttribute('title', `${p.label}: ${p.value}${suffix}`);
    };
    if (type === 'line') {
      const left = 37, right = width - 16, top = 15, bottom = 174;
      const x = i => data.length === 1 ? (left + right) / 2 : left + i * (right - left) / (data.length - 1);
      const y = v => bottom - clamp(v) / 100 * (bottom - top);
      [0, 25, 50, 75, 100].forEach(v => {
        paper.path(`M${left},${y(v)}H${right}`).attr({ stroke: grid });
        label(left - 5, y(v), `${v}%`, 'end');
      });
      const path = data.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.value)}`).join('');
      const line = paper.path(path).attr({ stroke: accent, 'stroke-width': 3, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
      if (motion()) line.attr({ opacity: 0 }).animate({ opacity: 1 }, 350);
      data.forEach((p, i) => {
        const dot = paper.circle(x(i), y(p.value), 5).attr({ fill: '#fff', stroke: accent, 'stroke-width': 2.5 });
        interactive(dot, p);
        if (data.length <= Math.max(2, Math.floor(width / 75)) || i === 0 || i === data.length - 1) {
          label(x(i), 192, p.label.length > 15 ? `${p.label.slice(0, 13)}…` : p.label);
        }
      });
    } else {
      const labelWidth = Math.min(145, Math.round(width * 0.38));
      const start = labelWidth + 8, available = Math.max(12, width - start - 45);
      const max = type === 'distribution' ? Math.max(...data.map(p => p.value), 1) : 100;
      data.forEach((p, i) => {
        const y = 9 + i * 42;
        const name = p.label.length > Math.floor(labelWidth / 7) ? `${p.label.slice(0, Math.max(3, Math.floor(labelWidth / 7) - 1))}…` : p.label;
        label(labelWidth, y + 12, name, 'end', ink);
        paper.rect(start, y + 3, available, 18, 5).attr({ fill: grid, stroke: 'none' });
        const bar = paper.rect(start, y + 3, Math.max(2, available * Math.max(0, Math.min(max, p.value)) / max), 18, 5)
          .attr({ fill: accent, stroke: 'none' });
        if (motion()) bar.attr({ opacity: 0 }).animate({ opacity: 1 }, 300);
        interactive(bar, p);
        label(start + available + 5, y + 12, `${p.value}${suffix}`, 'start', ink);
      });
    }
  };
  chart.resume = () => { chart.active = true; chart.width = 0; draw(); };
  chart.pause = () => { chart.active = false; chart.paper?.remove(); chart.paper = null; chart.width = 0; };
  chart.observer = new ResizeObserver(draw);
  chart.observer.observe(stage);
  draw();
  return () => dispose(host);
}

export function setChartsActiveWithin(root, active) {
  if (!root) return;
  for (const [host, chart] of charts) {
    if (root.contains(host)) active ? chart.resume() : chart.pause();
    else if (!host.isConnected) dispose(host);
  }
}
