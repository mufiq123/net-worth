// scripts/invested.js
// What went into each institution. build.js uses it for the stats row, and
// fetch.js to save each history point's figures for the gains chart, so the
// two always measure gains the same way.
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// `inst` is an institution's config merged with its snapshot, `dep` its entry
// in deposits.json. history.json records value, not cash flow, so "invested"
// comes from deposits.json: base + ledger for the ledger method, or the
// holdings' cost basis for the equity plan. `invested` is null when it isn't
// known yet, and the page then shows no gain rather than a wrong one.
export function measure(inst, dep) {
  const known = (invested, match = 0) => ({ invested, match });
  if (!dep) return known(null);
  if (dep.method === 'cost_basis') return known(Number.isFinite(inst.cost_basis) ? inst.cost_basis : null);
  // A newly linked bank account while Plaid is still fetching its history:
  // what went in is taken as its balance, so it shows no gain and adds none to
  // the totals, rather than counting the whole balance as gain.
  if (dep.history_complete === false) return known(round2(inst.total));
  if (!Number.isFinite(dep.base)) return known(null);
  const ledger = Array.isArray(dep.ledger) ? dep.ledger : [];
  const paidIn = dep.base + ledger.reduce((s, e) => s + (Number(e.amount) || 0), 0);
  // With an employer match, each contribution row holds the owner's dollar
  // and the employer's `employerMatch` dollars together; only the owner's
  // share is money they put in. The rest is kept as `match`, for the market
  // return, which counts the match as money in rather than as gain.
  if (!inst.employerMatch) return known(round2(paidIn));
  const own = round2(paidIn / (1 + inst.employerMatch));
  return known(own, round2(paidIn - own));
}

// Holdings with no cost basis by design (the Merrill equity grant) count in
// the total and the chart but stay out of invested, gains and return.
export const excludedOf = (inst) => round2((inst.excluded || []).reduce((s, e) => s + e.value, 0));

// The page's combined figures: the value gains are measured on, the owner's
// money in, and the employer match. null unless every institution's figure is
// known, since a total that left one out would overstate the gain.
export function combined(insts, deposits) {
  const parts = insts.map((i) => ({ ...measure(i, deposits[i.id]), value: i.total - excludedOf(i) }));
  if (!parts.length || parts.some((p) => p.invested == null)) return null;
  const sum = (k) => round2(parts.reduce((s, p) => s + p[k], 0));
  return { value: sum('value'), invested: sum('invested'), match: sum('match') };
}
