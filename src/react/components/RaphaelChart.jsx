import { useEffect, useRef } from 'react';
import { renderRaphaelChart } from '../../charts/raphael.js';

export default function RaphaelChart({ title, points, type = 'bars', suffix = '%' }) {
  const host = useRef(null);
  useEffect(() => renderRaphaelChart(host.current, { title, points, type, suffix }), [title, points, type, suffix]);
  return <div ref={host} />;
}
