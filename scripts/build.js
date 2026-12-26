// scripts/build.js
// Generates dist/index.html — the one-page Net Worth dashboard — from
// data/history.json (value over time), data/latest.json (per-institution
// holdings) and data/deposits.json (what went in, for the gain figures).
// DATA_DIR overrides the data folder, which is how a preview is built from
// sample data without touching the real files.
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, existsSync } from 'fs';
import { join, dirname, resolve } from 'path';
import { fileURLToPath } from 'url';
import { INSTITUTIONS } from './institutions.js';
import { measure, excludedOf, combined } from './invested.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const dataDir = process.env.DATA_DIR ? resolve(process.env.DATA_DIR) : join(root, 'data');
const readJSON = (f, fallback) => {
  const p = join(dataDir, f);
  try {
    return existsSync(p) ? JSON.parse(readFileSync(p, 'utf8')) : fallback;
  } catch (err) {
    console.warn(`Could not read data/${f} (${err.message}).`);
    return fallback;
  }
};

const history = readJSON('history.json', []);
const latest = readJSON('latest.json', null);
const depositsFile = readJSON('deposits.json', {});

// Institutions in a fixed order, limited to those with a snapshot.
const shortName = (i) => i.short || i.name;
const insts = INSTITUTIONS.filter((i) => latest?.institutions?.[i.id]).map((i) => ({ ...i, ...latest.institutions[i.id] }));
const total = latest ? latest.total : 0;
const asOf = latest?.date || history[history.length - 1]?.date || null;

const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const money = (n) =>
  '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const short$ = (n) => (n >= 1000 ? '$' + Math.round(n / 1000) + 'k' : '$' + Math.round(n));
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const MONTHS = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
const prettyDate = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${MONTHS[m - 1]} ${d}, ${y}`;
};
// When the last run got fresh data from Plaid, in Chicago time (the build
// runs in UTC on GitHub): the hero line shows "Snapshot · date · time" and
// the footer repeats it as "Last Updated: ...". Data from before
// updated_at existed has only a date.
const lastUpdated = latest?.updated_at
  ? 'Last Updated: ' + new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric',
      hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(latest.updated_at))
  : asOf ? `Last Updated: ${prettyDate(asOf)}` : '';

const snapshotWhen = latest?.updated_at
  ? new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', month: 'short', day: 'numeric', year: 'numeric',
    }).format(new Date(latest.updated_at)) + ' · ' + new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', hour: 'numeric', minute: '2-digit', timeZoneName: 'short',
    }).format(new Date(latest.updated_at))
  : asOf ? prettyDate(asOf) : null;
// History starts on the day the first account was linked, so the axis reads
// in days ("Sep 28") until there is most of a year to show, then in months
// ("Sep ’26").
const spanDays = history.length > 1
  ? (Date.parse(history[history.length - 1].date) - Date.parse(history[0].date)) / 86400000
  : 0;
const tickLabel = (iso) => {
  const [y, m, d] = iso.split('-').map(Number);
  return spanDays > 300 ? `${MONTHS[m - 1]} ’${String(y).slice(2)}` : `${MONTHS[m - 1]} ${d}`;
};
const signed = (n) => `${n >= 0 ? '+' : '−'}${money(Math.abs(n))}`; // a real minus sign

// ---- charts (SVG, time-scaled x axis) ----
// Colors are CSS custom properties, so the chart follows the active theme.
// Used for both the net worth line and the gains history. `fmt` writes a
// point's label, `axisFmt` a gridline's; gridVals runs from the bottom of the
// plot to the top and must include 0, which the fill is drawn from.
// With `k`, two series are drawn on the same axis: the real one, and the
// after-tax one (every point times `k`). The page shows one at a time, so
// toggling to after-tax visibly lowers the line rather than relabelling it.
function chartSVG(points, { name, label, fmt, axisFmt, gridVals, k = null, endDx = -12, signed: isSigned = false }) {
  const W = 680, H = 400, PL = 56, PR = 20, PT = 30, PB = 42;
  // The viewBox starts above y=0 purely to give the scrubber's value label
  // somewhere to sit when the point being read is at the top of the plot.
  const VT = -34;
  const t = (iso) => { const [y, m, d] = iso.split('-').map(Number); return new Date(y, m - 1, d).getTime(); };
  const t0 = t(points[0].date);
  const t1 = t(points[points.length - 1].date);
  const yMin = gridVals[0], yMax = gridVals[gridVals.length - 1];
  const X = (tt) => PL + ((tt - t0) / Math.max(t1 - t0, 1)) * (W - PL - PR);
  const Y = (v) => PT + (1 - (v - yMin) / (yMax - yMin)) * (H - PT - PB);

  const grid = gridVals.map((v) => `
      <line x1="${PL}" y1="${Y(v).toFixed(1)}" x2="${W - PR}" y2="${Y(v).toFixed(1)}" stroke="var(${v === 0 && yMin < 0 ? '--ink-muted' : '--rule-strong'})" stroke-dasharray="5 5"/>
      <text class="money" x="${PL - 10}" y="${(Y(v) + 4).toFixed(1)}" text-anchor="end" font-size="13" fill="var(--ink-muted)">${axisFmt(v)}</text>`).join('');

  const n = points.length;
    // Ticks sit at fractions of the full date range, so labels stay evenly spaced
  // no matter how unevenly the history points themselves are distributed.
  const xticks = (n > 1 ? [0, 0.25, 0.5, 0.75, 1] : [0]).map((f, fi) => {
    const tt = t0 + f * (t1 - t0);
    const d = new Date(tt);
    const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    // The first and last ticks sit on the plot edges, so a centred label there
    // would overflow the viewBox and get clipped. Anchor those two inward.
    const anchor = fi === 0 ? 'start' : fi === 4 ? 'end' : 'middle';
    return `
      <text x="${X(tt).toFixed(1)}" y="${H - 12}" text-anchor="${anchor}" font-size="13" fill="var(--ink-muted)">${tickLabel(iso)}</text>`;
  }).join('');

  const last = points[n - 1];
  const lx = X(t(last.date));
  const series = (f, cls) => {
    const line = points.map((p) => `${X(t(p.date)).toFixed(1)},${Y(p.value * f).toFixed(1)}`).join(' ');
    const area = `${PL},${Y(0).toFixed(1)} ${line} ${X(t1).toFixed(1)},${Y(0).toFixed(1)}`;
    const ly = Y(last.value * f);
    return `
    <g class="${cls}">
      <polygon points="${area}" fill="url(#fill-${name})"/>
      <polyline points="${line}" fill="none" stroke="var(--accent)" stroke-width="3.5" stroke-linejoin="round" stroke-linecap="round"/>
      <circle class="endmark" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="7" fill="var(--surface)" stroke="var(--accent)" stroke-width="3.5"/>
      <text class="endmark money" x="${(lx < W / 2 ? lx + 12 : lx + endDx).toFixed(1)}" y="${(ly - 14).toFixed(1)}" text-anchor="${lx < W / 2 ? 'start' : 'end'}" font-size="16" font-weight="700" fill="var(--ink-soft)">${fmt(last.value * f)}</text>
    </g>`;
  };

  // Only real history points are listed: the scrubber snaps to these rather
  // than interpolating, because a value read off the line between two points
  // is one the portfolio never held.
  const scrubData = (f) => JSON.stringify(points.map((p) => ({
    x: +X(t(p.date)).toFixed(1),
    y: +Y(p.value * f).toFixed(1),
    v: fmt(p.value * f),
    m: tickLabel(p.date),
  })));

  // The net worth fill fades in the line's colour. A signed chart is green
  // above zero and red below it, switching exactly on the zero line; the red
  // deepens again towards the lowest point, so a loss is easy to see.
  const stop = (at, color, opacity) =>
    `<stop offset="${(at * 100).toFixed(2)}%" stop-color="var(${color})" stop-opacity="${opacity.toFixed(3)}"/>`;
  const hi = Math.max(0, ...points.map((p) => p.value)), lo = Math.min(0, ...points.map((p) => p.value));
  const zero = hi / (hi - lo || 1); // how far down the fill the zero line is
  const atZero = 0.25 - 0.23 * zero;
  const stops = isSigned
    ? [stop(0, '--gain', 0.25), stop(zero, '--gain', atZero), ...(lo < 0 ? [stop(zero, '--loss', atZero), stop(1, '--loss', 0.25)] : [])].join('')
    : '<stop offset="0%" stop-color="var(--chart-fill-top)"/><stop offset="100%" stop-color="var(--chart-fill-bottom)"/>';

  return `
  <svg class="chart" viewBox="0 ${VT} ${W} ${H - VT}" style="width:100%;height:auto;display:block" role="img" aria-label="${label}"
       data-points='${scrubData(1)}' data-points-tax='${k == null ? '[]' : scrubData(k)}' data-w="${W}" data-pl="${PL}" data-pr="${PR}" data-top="${VT + 14}">
    <defs>
      <linearGradient id="fill-${name}" x1="0" y1="0" x2="0" y2="1">
        ${stops}
      </linearGradient>
    </defs>
    ${grid}${series(1, k == null ? '' : 'pre-only')}${k == null ? '' : series(k, 'tax-only')}
    <g class="xticks">${xticks}
    </g>
    <g class="scrub" opacity="0" pointer-events="none">
      <line class="scrubLine" y1="${PT}" y2="${H - PB}" stroke="var(--ink-muted)" stroke-width="1" stroke-dasharray="4 4"/>
      <circle class="scrubDot" r="7" fill="var(--surface)" stroke="var(--accent)" stroke-width="3.5"/>
      <text class="scrubVal money" text-anchor="middle" font-size="16" font-weight="700" fill="var(--ink)"></text>
      <text class="scrubMonth" text-anchor="middle" font-size="13" font-weight="700" fill="var(--ink)" y="${H - 12}"></text>
    </g>
    <rect x="0" y="0" width="${W}" height="${H}" fill="transparent"/>
  </svg>`;
}

// ---- what went in, per institution ----
// See invested.js. null means not known yet.
insts.forEach((i) => { Object.assign(i, measure(i, depositsFile[i.id])); });
// A bank account's one row is measured against what went in, so its gain is the interest.
for (const i of insts) if (i.kind === 'bank') i.positions = i.positions.map((p) => ({ ...p, cost_basis: i.invested }));

// ---- after-tax toggle ----
// What each institution is worth after the owner's rates in institutions.js.
// Principal is never taxed, a loss earns no credit, and excluded holdings (the
// unvested grant) aren't counted at all. When principal isn't known the whole
// value is treated as gain, so the figure errs low rather than high.
//
// Alongside the institution's figure, each funded account gets its share, for
// the Accounts card: its after-tax value, and its after-tax gain where what
// went into that one account is known (gain = after-tax value − what went in,
// so the 401(k)'s tax on its deposits shows as a loss). An excluded account
// is marked as such and counts for nothing.
function afterTaxParts(i) {
  const t = i.afterTax;
  const isExcluded = (a) => (i.excluded || []).some((e) => e.name === a.name);
  const funded = (i.accounts || []).filter((a) => a.value > 0);
  const accounts = {};
  let total;
  if (t && t.onGainsByAccount) {
    const ledger = depositsFile[i.id]?.ledger || [];
    if (ledger.some((e) => !e.account)) console.warn(`${i.name}: some deposits have no account yet, so the after-tax toggle counts less principal.`);
    const byType = {};
    for (const a of i.accounts || []) byType[a.type] = (byType[a.type] || 0) + a.value;
    const kept = {};
    for (const [type, value] of Object.entries(byType)) {
      const rate = t.onGainsByAccount[type];
      if (rate == null) {
        if (value > 0) console.warn(`${i.name}: no after-tax rate for "${type}", so the toggle leaves it untaxed.`);
        kept[type] = value;
        continue;
      }
      const principal = ledger.filter((e) => e.account === type && !e.reward).reduce((s, e) => s + (Number(e.amount) || 0), 0);
      kept[type] = value - Math.max(value - principal, 0) * rate;
    }
    total = round2(Object.values(kept).reduce((s, v) => s + v, 0));
    for (const a of funded) {
      const v = round2(kept[a.type] * (a.value / byType[a.type]));
      // What went in counts rewards, as invested() does, so the account gains
      // add up to the institution's.
      const put = ledger.filter((e) => e.account === a.type).reduce((s, e) => s + (Number(e.amount) || 0), 0);
      const alone = funded.filter((b) => b.type === a.type).length === 1;
      accounts[a.name] = { value: v, gain: alone ? round2(v - put) : null };
    }
    return { total, accounts };
  }
  if (!t) total = round2(i.total);
  else if (t.onTotal != null) total = round2(i.total * (1 - t.onTotal));
  else {
    const value = i.total - excludedOf(i);
    if (i.invested == null) console.warn(`${i.name}: no cost known, so the after-tax toggle treats its whole value as gain.`);
    total = round2(value - Math.max(value - (i.invested ?? 0), 0) * t.onGains);
  }
  const counted = funded.filter((a) => !isExcluded(a));
  const countedValue = counted.reduce((s, a) => s + a.value, 0);
  for (const a of funded) {
    if (isExcluded(a)) { accounts[a.name] = { excluded: true }; continue; }
    const v = round2(total * (a.value / countedValue));
    accounts[a.name] = { value: v, gain: counted.length === 1 && i.invested != null ? round2(v - i.invested) : null };
  }
  return { total, accounts };
}
const afterTaxValue = (i) => afterTaxParts(i).total;
insts.forEach((i) => { i.at = afterTaxParts(i); });
const atTotal = round2(insts.reduce((s, i) => s + i.at.total, 0));
// The after-tax chart is the real one scaled down by today's after-tax share:
// there's no after-tax figure for past dates, so every point keeps today's ratio.
const atRatio = total > 0 ? atTotal / total : 1;

// The combined stats row needs every institution's figure: a total that
// silently left one out would overstate the gain.
let statsHTML = '';
// An institution with nothing in it yet (a new savings account) counts as $0.
const allKnown = insts.length && insts.every((i) => i.invested != null);
const inv = allKnown ? round2(insts.reduce((s, i) => s + i.invested, 0)) : 0;
if (allKnown && inv > 0) {
  const gains = round2(total - insts.reduce((s, i) => s + excludedOf(i), 0) - inv);
  // After tax: the same money in, measured against what would be kept.
  const atGains = round2(atTotal - inv);
  // Market return: the same gain with the employer match counted as money in,
  // so it shows how the investments did rather than how much the owner's own
  // money grew. Only shown when there is a match to separate out.
  const match = round2(insts.reduce((s, i) => s + (i.match || 0), 0));
  const pct = (g, base) => `${g >= 0 ? '+' : '−'}${Math.abs((g / base) * 100).toFixed(1)}%`;
  const statsRow = (cls, g, gainLabel, returnLabel, marketLabel) => {
    const c = g >= 0 ? 'up' : 'down';
    const mg = round2(g - match);
    return `
    <div class="stats ${cls}">
      <div><div class="label">Net invested</div><div class="v money">${money(inv)}</div></div>
      <div><div class="label">${gainLabel}</div><div class="v ${c} money">${signed(g)}</div></div>
      <div><div class="label">${returnLabel}</div><div class="v ${c} money">${pct(g, inv)}</div></div>
    </div>` + (match > 0 && marketLabel ? `
    <div class="mkt ${cls}">${marketLabel} <b class="${mg >= 0 ? 'up' : 'down'} money">${pct(mg, inv + match)}</b></div>` : '');
  };
  // The market line shows in the pre-tax view only, at the owner's request.
  statsHTML = statsRow('pre-only', gains, 'Total gains', 'Return', 'Market return') + statsRow('tax-only', atGains, 'Gains after tax', 'Return after tax', null);
} else if (insts.length) {
  const missing = insts.filter((i) => i.invested == null).map((i) => i.name);
  statsHTML = `<div class="fine" style="text-align:left;margin-top:14px">Gains appear once net deposits are known for ${missing.join(', ')}.</div>`;
}

// ---- gains history ----
// The Market return figure over time: gain as a percent of the money in by
// then, with the employer match counted as money in. Each point's figures are
// saved with it in history.json (fetch.js), measured from the same run as its
// value. The current point is measured here, so it always agrees with the
// stats row.
const pctText = (n, digits = 1) => {
  const r = Number(n.toFixed(digits)) || 0; // no "−0.0%"
  return `${r > 0 ? '+' : r < 0 ? '−' : ''}${Math.abs(r).toFixed(digits)}%`;
};
const gainsHistory = history.flatMap((p, i) => {
  const g = i === history.length - 1 ? combined(insts, depositsFile) : p.gains;
  const paidIn = g ? g.invested + g.match : 0;
  return paidIn > 0 ? [{ date: p.date, value: (g.value / paidIn - 1) * 100 }] : [];
});
// Round gridlines that always include 0, since gains can be negative.
function percentGrid(values) {
  const lo = Math.min(0, ...values), hi = Math.max(0, ...values);
  const step = [1, 2, 5, 10, 20, 25, 50, 100, 200, 500].find((s) => (hi - lo) / s <= 4) ?? 1000;
  const first = Math.floor(lo / step), last = Math.max(Math.ceil(hi / step), first + 1);
  return Array.from({ length: last - first + 1 }, (_, i) => (first + i) * step);
}

// ---- institutions ----
// Each institution has one colour, used for its slice of the allocation bar,
// its legend dot and the letter in its badge. Everything else stays neutral.
const COLORS = ['var(--c1)', 'var(--c2)', 'var(--c3)', 'var(--c4)'];
const CHEVRON = `<svg class="chev" viewBox="0 0 12 12" width="12" height="12" aria-hidden="true"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
// Plaid names accounts "Brokerage Account", "Roth IRA"; the suffix is noise.
const cleanAcct = (name) => String(name).replace(/\s+account$/i, '');
const acctName = (a) => cleanAcct(a.name || a.type);
// Account types get their own colours, distinct from the institutions'.
const ACCOUNT_COLORS = { 'Roth IRA': 'var(--a1)', Brokerage: 'var(--a2)', ESPP: 'var(--a3)', Equity: 'var(--a4)' };
const acctColor = (name) => ACCOUNT_COLORS[name] || 'var(--ink-muted)';
const instColor = Object.fromEntries(insts.map((i, n) => [i.name, COLORS[n % COLORS.length]]));
// Only institutions with more than one funded account get account chips; a
// lone 401(k) chip would repeat what the institution chip already says.
const multiAcct = new Set(insts.filter((i) => (i.accounts || []).filter((a) => a.value > 0).length > 1).map((i) => i.name));
let allocBar = '';
let instRows = '';
if (insts.length && total > 0) {
  allocBar = `<div class="alloc" id="alloc">` +
    // A $0 institution gets no slice, but keeps its place in the legend.
    insts.map((i, n) => (i.total > 0 ? `<div style="width:${(i.total / total * 100).toFixed(2)}%;background:${COLORS[n % COLORS.length]}"></div>` : '')).join('') +
    `</div><div class="legend" id="legend">` +
    insts.map((i, n) => `<span><i style="background:${COLORS[n % COLORS.length]}"></i>${esc(shortName(i))} <b class="money">${(i.total / total * 100).toFixed(0)}%</b></span>`).join('') +
    `</div>`;
  instRows = insts.map((i, n) => {
    // Plaid lists empty sub-accounts too (Public's Treasury, Bond, …). An
    // institution that's empty altogether still names its account.
    const funded = (i.accounts || []).filter((a) => a.value > 0).sort((a, b) => b.value - a.value);
    const accts = funded.length ? funded : (i.accounts || []).slice(0, 1);
    const types = [...new Set(accts.map((a) => a.type))].join(' · ');
    const gain = i.invested != null ? round2(i.total - excludedOf(i) - i.invested) : null;
    const atGain = i.invested != null ? round2(i.at.total - i.invested) : null;
    const gl = (g) => g == null
      ? `<span style="color:var(--ink-muted)">—</span>`
      : `<span class="${g >= 0 ? 'up' : 'down'} money">${signed(g)}</span>`;
    const multi = accts.length > 1;
    const row = `
      <div class="badge" style="color:${COLORS[n % COLORS.length]}">${esc(i.name[0])}</div>
      <div style="flex:1;min-width:0">
        <div class="r-name">${esc(i.name)}${multi ? CHEVRON : ''}</div>
        <div class="r-sub">${esc(types)}</div>
      </div>
      <div class="r-right">
        <div class="money r-val pre-only">${money(i.total)}</div>
        <div class="pre-only" style="font-size:12.5px">${gl(gain)}</div>
        <div class="money r-val tax-only">${money(i.at.total)}</div>
        <div class="tax-only" style="font-size:12.5px">${gl(atGain)}</div>
      </div>`;
    if (!multi) return `
    <div class="row">${row}
    </div>`;
    // <details> opens and closes without any script, and the balances inside
    // carry .money so the privacy toggle still covers them.
    const subs = accts.map((a) => {
      const at = i.at.accounts[a.name] || {};
      const taxSide = at.excluded
        ? `<span class="tax-only note">Unvested, not counted</span>`
        : `<span class="tax-only"><span class="money">${money(at.value ?? 0)}</span>${at.gain != null ? ` <span class="gl ${at.gain >= 0 ? 'up' : 'down'} money">${signed(at.gain)}</span>` : ''}</span>`;
      return `
        <div class="acct-line${at.excluded ? ' excl-line' : ''}"><span><i style="background:${acctColor(acctName(a))}"></i>${esc(acctName(a))}</span><span class="money pre-only">${money(a.value)}</span>${taxSide}</div>`;
    }).join('');
    return `
    <details class="acct">
      <summary class="row">${row}
      </summary>
      <div class="subs">${subs}
      </div>
    </details>`;
  }).join('');
}

// ---- holdings, merged across institutions ----
// The same security held in two places is one row. Tickers are the key;
// 401(k) funds often have none, so their name stands in. Cash from every
// institution lands in the single "Cash" row.
const merged = new Map();
for (const i of insts) {
  for (const p of i.positions) {
    const key = p.cash ? 'CASH' : p.ticker || `name:${p.name}`;
    const m = merged.get(key) || { ...p, value: 0, quantity: p.quantity == null ? null : 0, from: [], accts: [], gainValue: 0, gainCost: 0, basisGap: false };
    m.value = round2(m.value + p.value);
    // A row's gain covers every part that has a cost, across accounts and
    // institutions. Parts left out of gains by design (the equity grant) are
    // skipped; any other part without a cost blanks the row's gain rather
    // than letting it describe only some of the shares.
    if (!p.cash && !p.exclude_from_gains) {
      if (p.cost_basis > 0) { m.gainValue += p.value; m.gainCost += p.cost_basis; } else m.basisGap = true;
    }
    if (m.quantity != null && p.quantity != null) m.quantity += p.quantity;
    // Public reports a price of 0 alongside correct values and share counts.
    if (!m.price) m.price = p.price || (p.quantity ? p.value / p.quantity : null);
    if (!m.from.includes(i.name)) m.from.push(i.name);
    if (multiAcct.has(i.name)) {
      for (const a of p.accounts || []) if (!m.accts.includes(cleanAcct(a))) m.accts.push(cleanAcct(a));
    }
    merged.set(key, m);
  }
}
// Sorted by gain, best first. Rows with no gain (cash, or a cost that could
// not be rebuilt) go last, largest first.
const positions = [...merged.values()]
  .map((p) => ({ ...p, gain: !p.cash && !p.basisGap && p.gainCost > 0 ? (p.gainValue / p.gainCost - 1) * 100 : null }))
  .sort((a, b) => (a.gain == null) - (b.gain == null) || (b.gain ?? 0) - (a.gain ?? 0) || b.value - a.value);

// 401(k) collective trusts have no real ticker; Plaid invents one from the
// abbreviated fund name. Known ones get a readable name and chip here.
const DISPLAY = {
  'TRP.LRG.CAP.GR.TR.D': { name: 'T. Rowe Price Large Cap Growth Trust', chip: 'TRP' },
  'SP.500.INDEX.PL.CL.D': { name: 'S&P 500 Index Pool', chip: 'S&P' },
};
const realTicker = (t) => (t && /^[A-Z]{1,5}(\.[A-Z])?$/.test(t) ? t : null);
function displayName(p) {
  if (DISPLAY[p.ticker]) return DISPLAY[p.ticker];
  // Plaid reports full legal names, "Issuer - Fund". Usually the fund is the
  // part after the first " - " ("Vanguard World Fund - Vanguard Information
  // Technology ETF"). When that part is a share-class or source label instead
  // ("… - Common shares of beneficial interest", "… - contribution"), the
  // part before it is the name.
  const cut = p.name.indexOf(' - ');
  let name = p.name;
  if (cut !== -1) {
    const before = p.name.slice(0, cut).trim();
    const after = p.name.slice(cut + 3).trim();
    name = !after || /^[a-z]/.test(after) || /\bshares\b/i.test(after) ? before : after;
  }
  const initials = name.replace(/[^A-Za-z ]/g, '').split(/\s+/).filter(Boolean).slice(0, 3).map((w) => w[0]).join('');
  return { name, chip: (realTicker(p.ticker) || initials).slice(0, 5).toUpperCase() };
}

let rows = '';
if (positions.length) {
  rows = positions.map((p) => {
    const pct = total > 0 ? (p.value / total) * 100 : 0;
    // Plaid reports full legal names ("Vanguard World Fund - Vanguard
    // Information Technology ETF"). Show whatever follows the first " - ",
    // falling back to the whole name when there is no prefix to strip.
    const d = displayName(p);
    const name = d.name;
    const chip = p.cash ? '$' : d.chip;
    const { gain } = p;
    const gainLine = gain == null ? '' : `<span class="${gain >= 0 ? 'up' : 'down'}">${gain >= 0 ? '+' : '−'}${Math.abs(gain).toFixed(1)}%</span>`;
    const detail = p.cash
      ? ''
      // Coins are held in small fractions, so crypto shows its full amount.
      : [p.quantity == null ? '' : p.crypto ? `${+Number(p.quantity).toFixed(8)} ${p.ticker || 'coins'}` : `${Number(p.quantity).toFixed(2)} shares`, p.price != null ? `@ ${money(p.price)}` : '']
          .filter(Boolean).join(' ');
    // The tag colour is passed as --t; the tag derives its tint from it.
    const tags = [
      ...p.from.map((f) => `<span class="tag" style="--t:${instColor[f]}">${esc(f)}</span>`),
      ...p.accts.sort().reverse().map((a) => `<span class="tag" style="--t:${acctColor(a)}">${esc(a)}</span>`),
    ].join('');
    return `
    <div class="row">
      <div class="chip"${chip.length > 3 ? ' style="font-size:10px"' : ''}>${esc(chip)}</div>
      <div style="flex:1;min-width:0">
        <div class="r-name">${esc(name)}</div>
        ${detail ? `<div class="r-sub money">${detail}</div>` : ''}
        <div class="tags">${tags}</div>
      </div>
      <div class="r-right">
        <div class="money r-val">${money(p.value)}</div>
        <div class="money r-gain">${gainLine}</div>
        <div class="money" style="color:var(--ink-muted);font-size:12.5px">${pct.toFixed(1)}%</div>
      </div>
    </div>`;
  }).join('');
} else {
  rows = `<div style="padding:18px 0;color:var(--ink-muted)">Holdings appear after the first data refresh.</div>`;
}

const valueTop = Math.max(...history.map((p) => p.value), 0) * 1.06 || 1;
const chartBlock = history.length
  ? chartSVG(history, {
      name: 'value', label: 'Net worth over time', fmt: (v) => money(round2(v)), axisFmt: short$,
      gridVals: [0, valueTop / 2, valueTop], k: atRatio,
    })
  : `<div style="padding:40px 0;text-align:center;color:var(--ink-muted)">The chart starts with the first data refresh.</div>`;

// One point is not a line, so the switch only appears from two.
const gainsBlock = gainsHistory.length < 2 ? '' : chartSVG(gainsHistory, {
  name: 'gains', label: 'Market return over time, as a percent of money in',
  fmt: (v) => pctText(v), axisFmt: (v) => pctText(v, 0),
  gridVals: percentGrid(gainsHistory.map((p) => p.value)),
  signed: true,
  endDx: 16, // short label: sits over the last point, clear of a falling line
});

// Per-institution snapshot dates, for the browser-side staleness check.
const asOfData = JSON.stringify(Object.fromEntries(insts.map((i) => [i.name, i.date])));

const html = `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="color-scheme" content="light dark">
<meta name="theme-color" content="#f6f7f9" media="(prefers-color-scheme: light)">
<meta name="theme-color" content="#0e1013" media="(prefers-color-scheme: dark)">
<meta name="robots" content="noindex, nofollow">
<link rel="apple-touch-icon" href="apple-touch-icon.png"><link rel="icon" type="image/png" href="icon-192.png"><link rel="manifest" href="site.webmanifest">
<title>Net Worth</title>
<style>
  /* Light theme (default). Every color is a token, so the dark override below
     also reaches colors used inside inline style attributes and the SVG —
     inline styles outrank a media query, but var() lookups still resolve. */
  :root {
    --bg: #f4f5f9;
    --surface: #ffffff;
    --ink: #111418;
    --ink-soft: #3b424c;
    --ink-muted: #8a919c;
    --rule: #eceef1;
    --rule-strong: #e1e4e8;
    --accent: #4a5cd0; --chart-fill-top: rgba(74,92,208,.25); --chart-fill-bottom: rgba(74,92,208,.02);
    --gain: #1f8a4c;
    --loss: #c0392b;
    --chip-bg: #f1f3f5;
    --chip-ink: #3b424c;
    --warn-bg: #fdf4e3;
    --warn-ink: #7a5312;
    --warn-border: #f0dcb4;
    --shadow: 0 1px 2px rgba(17,20,24,.04);
    --c1: #4338ca; --c2: #368727; --c3: #d4a855; --c4: #0284c7;
    --a1: #c23dff; --a2: #ffa13d; --a3: #14b8a6; --a4: #f0457a;
    /* Headline card: filled with the chart-line colour. */
    --hero-bg: linear-gradient(135deg, #6674e6 0%, #5262d6 55%, #4452c0 100%);
    --hero-ink: #ffffff; --hero-label: rgba(255,255,255,.74);
    /* Institution colours as they appear on the headline card: lifted a
       little so each one stays distinct against the indigo. */
    --hc1: #8f86ff; --hc2: #6fd35c; --hc3: #d4a855; --hc4: #7dd3fc;
  }
  /* Dark theme, following the OS / app appearance setting. */
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #0c0e14;
      --surface: #151823;
      --ink: #f2f4f7;
      --ink-soft: #c7ccd4;
      --ink-muted: #858c97;
      --rule: #222634;
      --rule-strong: #2a2f3f;
      --accent: #a878f6; --chart-fill-top: rgba(168,120,246,.30); --chart-fill-bottom: rgba(168,120,246,0);
      --gain: #4cc37e;
      --loss: #ef7a6a;
      --chip-bg: #1d2130;
      --chip-ink: #c7ccd4;
      --warn-bg: #2e2413;
      --warn-ink: #edcd8d;
      --warn-border: #4d3c1d;
      --shadow: none;
      --c1: #2c58ff; --c2: #5aa84a; --c3: #d4a855; --c4: #38bdf8;
      --a1: #c23dff; --a2: #ffa13d; --a3: #2dd4bf; --a4: #ff5c8a;
      /* The dark-mode line colour is light, so the headline card flips to dark text. */
      /* A lighter indigo, close to the chart line, still deep enough for white text. */
      --hero-bg:     radial-gradient(120% 90% at 15% 0%, rgba(168,120,246,.16) 0%, rgba(168,120,246,0) 55%),     linear-gradient(135deg, #352a55 0%, #221a40 55%, #151823 100%);   --hero-glow: 0 8px 28px rgba(168,120,246,.16);
      --hero-ink: #ffffff; --hero-label: rgba(255,255,255,.72);
      /* Public's slice uses its chip colour exactly. */
      --hc1: #2c58ff; --hc2: #6fd35c; --hc3: #d4a855; --hc4: #7dd3fc;
    }
  }
  * { box-sizing: border-box; margin: 0; padding: 0; }
  body { font-family: -apple-system, BlinkMacSystemFont, "SF Pro Text", "Segoe UI", sans-serif; background: var(--bg); color: var(--ink); -webkit-font-smoothing: antialiased; }
  .wrap { max-width: 520px; margin: 0 auto; padding: 20px 16px 40px; }
  .topbar { display: flex; align-items: center; gap: 12px; margin-bottom: 18px; }
  .topbar img { width: 44px; height: 44px; border-radius: 12px; object-fit: cover; border: 1px solid var(--rule); }
  .topbar .name { font-weight: 800; font-size: 18px; }
  .topbar .sub { color: var(--ink-muted); font-size: 12.5px; margin-top: 1px; }
  .eye { margin-left: 8px; width: 40px; height: 40px; border-radius: 99px; border: 1px solid var(--rule-strong); background: var(--surface); color: inherit; cursor: pointer; font-size: 18px; } .taxbtn { margin-left: auto; width: 40px; height: 40px; border-radius: 99px; border: 1px solid var(--rule-strong); background: var(--surface); color: inherit; cursor: pointer; font-size: 18px; display: inline-flex; align-items: center; justify-content: center; } .eye.active, .taxbtn.active { border-color: var(--accent); box-shadow: 0 0 0 1px var(--accent); }
  .card { background: var(--surface); border: 1px solid var(--rule); border-radius: 18px; padding: 20px; margin-bottom: 12px; box-shadow: var(--shadow); }
  .label { color: var(--ink-muted); font-size: 13px; font-weight: 600; }
  .hero { font-size: 42px; font-weight: 800; letter-spacing: -1px; margin-top: 4px; }
  .hero-sub { color: var(--ink-muted); font-size: 13px; margin-top: 6px; }
  .alloc { display: flex; gap: 3px; height: 8px; margin-top: 18px; }
  .alloc > div { border-radius: 99px; }
  .legend { display: flex; flex-wrap: wrap; gap: 6px 16px; margin-top: 10px; font-size: 12.5px; color: var(--ink-muted); }
  .legend i { display: inline-block; width: 8px; height: 8px; border-radius: 99px; margin-right: 6px; }
  .legend b { color: var(--ink-soft); font-weight: 700; margin-left: 2px; }
  /* The allocation bar and legend carry institution colours inline as
     var(--cN); redefining those here swaps in lifted versions (--hcN) that
     stay distinct on the indigo card, without touching the markup. */
  .hero-card { background: var(--hero-bg); box-shadow: var(--hero-glow, var(--shadow)); border-color: transparent; color: var(--hero-ink);
    --c1: var(--hc1); --c2: var(--hc2); --c3: var(--hc3); --c4: var(--hc4); }
  /* A dark inset track, so each slice reads against it rather than against
     the card's own blue-violet. */
  .hero-card .alloc { background: rgba(10,12,40,.35); border-radius: 99px; padding: 2px; height: 12px; }
  .hero-card .label, .hero-card .hero-sub, .hero-card .legend { color: var(--hero-label); }
  .hero-card .legend b { color: var(--hero-ink); }
  /* Three figures spread edge to edge: left, centre, right. Columns size to
     their content rather than splitting the width evenly, so a long gains
     figure on a phone can't run into its neighbour. */
  .stats { display: flex; justify-content: space-between; gap: 12px; margin-top: 16px; border-top: 1px solid var(--rule); padding-top: 14px; }
  .stats > div { display: flex; flex-direction: column; min-width: 0; }
  .stats > div:nth-child(2) { align-items: center; text-align: center; }
  .stats > div:nth-child(3) { align-items: flex-end; text-align: right; }
  .stats .label { font-size: 12.5px; line-height: 1.35; white-space: nowrap; }
  .stats .v { font-weight: 800; font-size: clamp(14px, 4.2vw, 16px); margin-top: 5px; white-space: nowrap; }
  /* Its own row, right-aligned under Return, so it can't widen that column. */
  .mkt { font-size: 12px; color: var(--ink-muted); margin-top: 4px; text-align: right; }
  .mkt b { font-weight: 700; }
  .up { color: var(--gain); }
  .down { color: var(--loss); }
  .sect { display: flex; align-items: baseline; justify-content: space-between; margin: 24px 4px 10px; }
  .sect h2 { font-size: 17px; font-weight: 750; }
  .sect span { color: var(--ink-muted); font-size: 12.5px; }
  .flip { align-self: center; display: flex; align-items: center; justify-content: center; width: 38px; height: 38px; margin: -8px 0 -4px; border-radius: 99px; border: 1px solid var(--rule-strong); background: var(--surface); color: var(--accent); cursor: pointer; -webkit-tap-highlight-color: transparent; }
  /* The two-arrow button swaps the charts by a class on <body>. Gains is a
     pre-tax chart, so the after-tax view always shows the net worth line. */
  body:not(.show-gains) .gains-only, body.after-tax .gains-only { display: none; }
  body.show-gains:not(.after-tax) .value-only { display: none; }
  /* Rows are separated by their container, so a row wrapped in <details>
     gets the same divider as a plain one. */
  .list { padding-top: 4px; padding-bottom: 4px; }
  .list > * + * { border-top: 1px solid var(--rule); }
  .row { display: flex; align-items: center; gap: 12px; padding: 14px 0; }
  .chip, .badge { width: 42px; height: 42px; border-radius: 12px; background: var(--chip-bg); font-weight: 800; display: flex; align-items: center; justify-content: center; flex: none; }
  .chip { color: var(--chip-ink); font-size: 11.5px; }
  .badge { font-size: 17px; }
  .r-name { font-weight: 650; font-size: 15px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .r-sub { color: var(--ink-muted); font-size: 12.5px; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .r-right { display: flex; flex-direction: column; justify-content: space-between; align-items: flex-end; align-self: stretch; flex: none; gap: 2px; }
  .r-val { font-weight: 750; font-size: 15px; }
  .r-gain { font-size: 12.5px; font-weight: 700; }
  .tags { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 5px; }
  .tag { --t: var(--ink-muted); font-size: 10.5px; font-weight: 650; color: var(--t); background: var(--chip-bg); background: color-mix(in srgb, var(--t) 14%, transparent); border-radius: 99px; padding: 2px 7px; }
  .acct summary { list-style: none; cursor: pointer; -webkit-tap-highlight-color: transparent; }
  .acct summary::-webkit-details-marker { display: none; }
  .chev { color: var(--ink-muted); margin-left: 6px; transition: transform .15s; }
  .acct[open] .chev { transform: rotate(180deg); }
  .subs { margin: -4px 0 12px 54px; border-left: 2px solid var(--rule); }
  .acct-line { display: flex; justify-content: space-between; gap: 12px; padding: 7px 0 7px 12px; font-size: 13.5px; color: var(--ink-soft); }
  .acct-line .money { font-weight: 650; color: var(--ink); }
  .acct-line i { display: inline-block; width: 7px; height: 7px; border-radius: 99px; margin-right: 8px; vertical-align: 1px; }
  .fine { color: var(--ink-muted); font-size: 11.5px; text-align: center; margin-top: 18px; line-height: 1.6; }
  .chart { touch-action: pan-y; user-select: none; -webkit-user-select: none; -webkit-tap-highlight-color: transparent; cursor: crosshair; }
  /* outline in the card colour, so a label stays readable where it crosses the line */
  .chart text.endmark, .chart .scrubVal { paint-order: stroke; stroke: var(--surface); stroke-width: 5px; stroke-linejoin: round; }
  /* blur scales with font size so a 12px share count is hidden as well as the 44px total */
  .hide-values .money { filter: blur(0.4em); }
  /* WebKit does not reliably apply CSS filters to individual SVG elements,
     so on iOS the chart's labels stayed sharp while everything else blurred.
     Hide them outright instead — opacity works on SVG text everywhere. */
  .hide-values text.money { opacity: 0; }
  .stale { display: flex; gap: 9px; align-items: flex-start; background: var(--warn-bg); color: var(--warn-ink); border: 1px solid var(--warn-border); border-radius: 14px; padding: 12px 14px; margin-bottom: 14px; font-size: 12.5px; line-height: 1.5; }
  .stale[hidden] { display: none; }
  /* The after-tax toggle swaps these by a class on <body>; both versions are
     built into the page, so nothing is recomputed in the browser. */
  body:not(.after-tax) .tax-only, body.after-tax .pre-only { display: none !important; }
  .acct-line .gl { font-size: 12.5px; font-weight: 700; margin-left: 8px; }
  .acct-line .up { color: var(--gain); }
  .acct-line .down { color: var(--loss); }
  .acct-line .note { color: var(--ink-muted); font-weight: 600; }
  body.after-tax .acct-line.excl-line { opacity: .6; }
  .stale b { font-weight: 800; }
</style>
</head>
<body data-asof='${esc(asOfData)}'>
<div class="wrap">
  <div class="topbar">
    <img src="assets/logo.png" alt="Net Worth logo">
    <div><div class="name">Net Worth</div><div class="sub">${esc(insts.map(shortName).join(' · ') || 'No accounts linked yet')}</div></div>
    <button class="taxbtn" id="taxbtn" aria-label="Show after-tax values" title="After-tax values"><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><text x="12" y="19.7" text-anchor="middle" font-family="-apple-system, BlinkMacSystemFont, sans-serif" font-size="22" font-weight="800" style="fill:var(--gain)">$</text><line x1="4.5" y1="19.5" x2="19.5" y2="4.5" stroke="#ff3b30" stroke-width="2.2" stroke-linecap="round"/></svg></button> <button class="eye" id="eye" aria-label="Hide or show dollar amounts">\u{1F441}</button>
  </div>

  <div class="stale" id="stale" hidden><span aria-hidden="true">⚠️</span><span><b>Some figures may be out of date.</b> <span id="stale-msg"></span></span></div>

  <div class="card hero-card">
    <div class="label" id="hero-label">Total net worth</div>
    <div class="hero money" id="hero-value">${money(total)}</div>
    <div class="hero-sub">${snapshotWhen ? `Snapshot · ${snapshotWhen}` : 'Waiting for the first refresh'}</div>
    ${allocBar}
  </div>

  <div class="sect"><h2 class="value-only">Net Worth</h2>${gainsBlock && `<h2 class="gains-only">Gains</h2>
    <button class="flip pre-only" id="flip" type="button" aria-label="Show gains chart"><svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 8h16M16 4l4 4-4 4M20 16H4M8 12l-4 4 4 4"/></svg></button>`}</div>
  <div class="card">
    <div class="value-only">${chartBlock}</div>${gainsBlock && `<div class="gains-only">${gainsBlock}</div>`}${statsHTML}
  </div>

  ${instRows ? `<div class="sect"><h2>Accounts</h2><span>${insts.length} institutions</span></div>
  <div class="card list">${instRows}</div>` : ''}

  <div class="pre-only">
  <div class="sect"><h2>Holdings</h2><span>${positions.length} positions</span></div>
  <div class="card list">${rows}</div>
  </div>
  <div class="tax-only">
  <div class="sect"><h2>Holdings</h2></div>
  <div class="card"><div class="fine" style="margin:0;text-align:left">Holdings show pre-tax values. Turn off after-tax to see them.</div></div>
  </div>

  <div class="fine">${lastUpdated}</div>
</div>
<script>
  var INST_TOTALS = ${JSON.stringify(Object.fromEntries(insts.map((i) => [i.name, round2(i.total)])))}; var INST_COLORS = ${JSON.stringify(COLORS)}; var INST_SHORT = ${JSON.stringify(insts.map(shortName))}; var AFTER_TAX = ${JSON.stringify(Object.fromEntries(insts.map((i) => [i.name, afterTaxValue(i)])))}; document.getElementById('eye').addEventListener('click', function () { var hidden = document.body.classList.toggle('hide-values'); this.classList.toggle('active', hidden); }); /* After-tax hero toggle: the values come from afterTaxValue() above. */ (function () { var btn = document.getElementById('taxbtn'); var alloc = document.getElementById('alloc'); var legend = document.getElementById('legend'); if (!btn || !alloc || !legend) return; var label = document.getElementById('hero-label'); var value = document.getElementById('hero-value'); var origLabel = label.textContent; var origValue = value.textContent; var origAlloc = alloc.innerHTML; var origLegend = legend.innerHTML; function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); } function money(n) { return '$' + n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }); } var afterTax = false; btn.addEventListener('click', function () { afterTax = !afterTax; btn.classList.toggle('active', afterTax); btn.setAttribute('aria-label', afterTax ? 'Show pre-tax values' : 'Show after-tax values'); if (document.body) document.body.classList.toggle('after-tax', afterTax); if (!afterTax) { label.textContent = origLabel; value.textContent = origValue; alloc.innerHTML = origAlloc; legend.innerHTML = origLegend; return; } var names = Object.keys(INST_TOTALS); var adj = names.map(function (n) { return AFTER_TAX[n]; }); var t = adj.reduce(function (a, b) { return a + b; }, 0); if (!t) return; label.textContent = 'Total value after taxes'; value.textContent = money(t); alloc.innerHTML = names.map(function (n, i) { return adj[i] > 0 ? '<div style="width:' + (adj[i] / t * 100).toFixed(2) + '%;background:' + INST_COLORS[i % INST_COLORS.length] + '"></div>' : ''; }).join(''); legend.innerHTML = names.map(function (n, i) { return '<span><i style="background:' + INST_COLORS[i % INST_COLORS.length] + '"></i>' + esc(INST_SHORT[i]) + ' <b class="money">' + (adj[i] / t * 100).toFixed(0) + '%</b></span>'; }).join(''); }); })();

  // Staleness is worked out in the browser, not at build time, so the warning
  // still appears if the daily workflow stops running and this page is never
  // rebuilt. Each institution is checked on its own: one that keeps failing
  // holds its last snapshot, and this is where that becomes visible.
  (function () {
    var dates;
    try { dates = JSON.parse(document.body.getAttribute('data-asof') || '{}'); } catch (e) { return; }
    var now = new Date();
    var today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    var old = [];
    Object.keys(dates).forEach(function (name) {
      var p = String(dates[name]).split('-').map(Number);
      if (p.length !== 3 || p.some(isNaN)) return;
      var days = Math.round((today - new Date(p[0], p[1] - 1, p[2])) / 86400000);
      if (days >= 2) old.push(name + ' was last updated ' + days + ' days ago');
    });
    if (!old.length) return;
    document.getElementById('stale-msg').textContent = old.join('; ') + '. The daily refresh may have stopped, or that account may need reconnecting.';
    document.getElementById('stale').hidden = false;
  })();

  // The two-arrow button swaps the net worth chart and the gains chart.
  (function () {
    var flip = document.getElementById('flip');
    if (!flip) return;
    flip.addEventListener('click', function () {
      var gains = document.body.classList.toggle('show-gains');
      flip.setAttribute('aria-label', gains ? 'Show net worth chart' : 'Show gains chart');
    });
  })();

  // Chart scrubber: press and drag across the graph to read the value at a
  // point in time. Readings snap to real history points. While scrubbing, the
  // fixed x-axis labels give way to a single label for the point being read.
  document.querySelectorAll('svg.chart').forEach(function (svg) {
    var prePts, taxPts;
    try {
      prePts = JSON.parse(svg.getAttribute('data-points') || '[]');
      taxPts = JSON.parse(svg.getAttribute('data-points-tax') || '[]');
    } catch (e) { return; }
    if (!prePts.length) return;
    var pts = prePts;

    var W = +svg.getAttribute('data-w');
    var PL = +svg.getAttribute('data-pl');
    var PR = +svg.getAttribute('data-pr');
    var TOP = +svg.getAttribute('data-top'); // highest the label may sit
    var el = function (cls) { return svg.querySelector('.' + cls); };
    var scrub = el('scrub'), sLine = el('scrubLine'), sDot = el('scrubDot');
    var sVal = el('scrubVal'), sMon = el('scrubMonth');
    var ticks = el('xticks'), ends = svg.querySelectorAll('.endmark');
    var active = false;
    function setEnds(o) { for (var i = 0; i < ends.length; i++) ends[i].setAttribute('opacity', o); }

    function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }

    function nearest(clientX) {
      var r = svg.getBoundingClientRect();
      if (!r.width) return pts[pts.length - 1];
      var sx = (clientX - r.left) * (W / r.width);
      var best = pts[0], bd = Infinity;
      for (var i = 0; i < pts.length; i++) {
        var d = Math.abs(pts[i].x - sx);
        if (d < bd) { bd = d; best = pts[i]; }
      }
      return best;
    }

    function show(clientX) {
      // Read whichever line is showing: the after-tax one while the toggle is on.
      pts = document.body.classList.contains('after-tax') && taxPts.length ? taxPts : prePts;
      var p = nearest(clientX);
      sLine.setAttribute('x1', p.x); sLine.setAttribute('x2', p.x);
      sDot.setAttribute('cx', p.x); sDot.setAttribute('cy', p.y);
      // keep both labels inside the viewBox no matter which point is picked
      var tx = clamp(p.x, PL + 48, W - PR - 48);
      sVal.setAttribute('x', tx);
      sVal.setAttribute('y', Math.max(p.y - 56, TOP));
      sVal.textContent = p.v;
      sMon.setAttribute('x', tx);
      sMon.textContent = p.m;
      scrub.setAttribute('opacity', '1');
      ticks.setAttribute('opacity', '0');
      setEnds('0');
    }

    function hide() {
      if (!active) return;
      active = false;
      scrub.setAttribute('opacity', '0');
      ticks.setAttribute('opacity', '1');
      setEnds('1');
    }

    svg.addEventListener('pointerdown', function (e) {
      active = true;
      if (svg.setPointerCapture) { try { svg.setPointerCapture(e.pointerId); } catch (err) {} }
      show(e.clientX);
    });
    svg.addEventListener('pointermove', function (e) { if (active) show(e.clientX); });
    // pointercancel fires when the browser takes the gesture over for a
    // vertical scroll, which is exactly when the scrubber should get out of
    // the way rather than fight the page.
    ['pointerup', 'pointercancel', 'pointerleave'].forEach(function (ev) {
      svg.addEventListener(ev, hide);
    });
  });
</script>
</body>
</html>`;

const out = process.env.OUT_DIR ? resolve(process.env.OUT_DIR) : join(root, 'dist');
mkdirSync(join(out, 'assets'), { recursive: true });
writeFileSync(join(out, 'index.html'), html);
copyFileSync(join(root, 'assets', 'logo.png'), join(out, 'assets', 'logo.png'));
for (const f of ['apple-touch-icon.png', 'icon-192.png', 'icon-512.png', 'site.webmanifest']) {
  copyFileSync(join(root, f), join(out, f));
}
console.log(
  `Wrote ${out}/index.html (${(html.length / 1024).toFixed(1)} KB), ${history.length} history points, ${gainsHistory.length} gains points, ` +
  `${insts.length} institutions, ${positions.length} merged positions` +
  (allKnown ? '.' : ' (gains hidden until every institution has net deposits).')
);
