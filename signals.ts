// Indicator and target-weight logic for the EMA trend-rotation bot.
// Pure functions over close-price history; no clock, random, network or env.

export interface SymState {
  closes: number[];
  emaFast: number;
  emaSlow: number;
  peak: number; // highest close while held (trailing-stop reference)
  cooldownUntil: number;
}

export function newSymState(): SymState {
  return { closes: [], emaFast: 0, emaSlow: 0, peak: 0, cooldownUntil: -1 };
}

export function pushClose(s: SymState, close: number): void {
  s.closes.push(close);
  if (s.closes.length > 96) s.closes.shift();
  const kf = 2 / (4 + 1); // EMA4
  const ks = 2 / (12 + 1); // EMA12
  s.emaFast = s.emaFast === 0 ? close : s.emaFast + kf * (close - s.emaFast);
  s.emaSlow = s.emaSlow === 0 ? close : s.emaSlow + ks * (close - s.emaSlow);
}

export function retOver(s: SymState, bars: number): number {
  const n = s.closes.length;
  if (n <= bars) return 0;
  const past = s.closes[n - 1 - bars];
  return past > 0 ? s.closes[n - 1] / past - 1 : 0;
}

// Hourly-return volatility over the last `bars` bars (population stdev).
export function volatility(s: SymState, bars: number): number {
  const c = s.closes;
  const n = c.length;
  if (n < 4) return 0.02;
  const start = Math.max(1, n - bars);
  let mean = 0;
  let count = 0;
  for (let i = start; i < n; i++) {
    if (c[i - 1] > 0) { mean += c[i] / c[i - 1] - 1; count++; }
  }
  if (count === 0) return 0.02;
  mean /= count;
  let varSum = 0;
  for (let i = start; i < n; i++) {
    if (c[i - 1] > 0) { const d = c[i] / c[i - 1] - 1 - mean; varSum += d * d; }
  }
  const sd = Math.sqrt(varSum / count);
  return sd > 0.002 ? sd : 0.002;
}

// Trend score: EMA separation (trend direction/strength) plus 12h momentum,
// penalised by volatility so a wild name must trend harder to rank first.
export function trendScore(s: SymState): number {
  if (s.emaSlow <= 0) return -1;
  const sep = s.emaFast / s.emaSlow - 1;
  return sep * 2 + retOver(s, 12) * 0.6 - volatility(s, 12) * 0.8;
}

// Total exposure from market breadth (share of symbols in an uptrend).
// High breadth keeps the bot near buy-and-hold's ~100% in rising windows;
// weak breadth cuts exposure instead of riding a falling basket.
export function exposureForBreadth(up: number, total: number): number {
  const frac = total > 0 ? up / total : 0;
  if (frac >= 0.7) return 0.96;
  if (frac >= 0.55) return 0.88;
  if (frac >= 0.4) return 0.7;
  if (frac >= 0.25) return 0.5;
  return 0.32;
}

// Inverse-volatility weights for the chosen names, capped per name with
// the excess redistributed to the uncapped names (two passes are enough
// for at most seven names).
export function cappedWeights(
  picks: { symbol: string; vol: number }[],
  exposure: number,
  cap: number,
): Map<string, number> {
  const out = new Map<string, number>();
  if (picks.length === 0) return out;
  let remaining = exposure;
  let pool = picks.slice();
  for (let pass = 0; pass < 8 && pool.length > 0; pass++) {
    const invSum = pool.reduce((a, p) => a + 1 / p.vol, 0);
    const next: typeof pool = [];
    let cappedAny = false;
    for (const p of pool) {
      const w = (remaining * (1 / p.vol)) / invSum;
      if (w > cap) {
        out.set(p.symbol, cap);
        remaining -= cap;
        cappedAny = true;
      } else {
        next.push(p);
      }
    }
    if (!cappedAny) {
      for (const p of next) out.set(p.symbol, (remaining * (1 / p.vol)) / invSum);
      pool = [];
      break;
    }
    pool = next;
  }
  return out;
}
