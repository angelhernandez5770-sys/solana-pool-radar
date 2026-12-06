// Helpers de formato. Todos toleran null/undefined devolviendo '—'.

export function fmtUsd(v, { compact = true } = {}) {
  if (v == null || isNaN(v)) return '—';
  const abs = Math.abs(v);
  if (!compact) return '$' + v.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (abs >= 1e9) return '$' + (v / 1e9).toFixed(2) + 'B';
  if (abs >= 1e6) return '$' + (v / 1e6).toFixed(2) + 'M';
  if (abs >= 1e3) return '$' + (v / 1e3).toFixed(1) + 'K';
  return '$' + v.toFixed(abs < 1 ? 4 : 2);
}

export function fmtPct(v, { decimals = 2, sign = false } = {}) {
  if (v == null || isNaN(v)) return '—';
  const s = sign && v > 0 ? '+' : '';
  return s + v.toFixed(decimals) + '%';
}

export function fmtPrice(v) {
  if (v == null || isNaN(v)) return '—';
  const abs = Math.abs(v);
  if (abs === 0) return '0';
  if (abs >= 10000) return v.toLocaleString('en-US', { maximumFractionDigits: 0 });
  if (abs >= 1) return v.toLocaleString('en-US', { maximumFractionDigits: 4 });
  // precios pequeños: 4 cifras significativas
  const digits = Math.max(4, -Math.floor(Math.log10(abs)) + 3);
  return v.toFixed(Math.min(digits, 12));
}

export function fmtDate(iso) {
  if (!iso) return '—';
  const d = new Date(iso);
  if (isNaN(d)) return '—';
  return d.toLocaleDateString('es-ES', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function fmtAge(iso) {
  if (!iso) return '—';
  const days = (Date.now() - new Date(iso).getTime()) / 86400e3;
  if (isNaN(days)) return '—';
  if (days < 1) return '<1 día';
  if (days < 60) return Math.round(days) + ' días';
  if (days < 730) return (days / 30.44).toFixed(1) + ' meses';
  return (days / 365.25).toFixed(1) + ' años';
}

export function shortAddr(a) {
  if (!a) return '—';
  return a.length > 14 ? a.slice(0, 6) + '…' + a.slice(-4) : a;
}

export function prettyProject(p) {
  if (!p) return '—';
  return p.split('-').map(w => /^v\d/.test(w) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// Clase css según signo
export function signClass(v) {
  if (v == null || isNaN(v) || v === 0) return '';
  return v > 0 ? 'pos' : 'neg';
}
