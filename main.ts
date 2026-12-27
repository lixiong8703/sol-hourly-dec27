// Volatility-scaled EMA trend rotation over the seven solana-bars-1h symbols.
// Starter basket first (no warm-up is assumed), then every 12 bars rotate
// toward the five strongest trends with inverse-volatility weights, total
// exposure set by trend breadth, a trailing stop per name and a drawdown
// brake. Deterministic: decisions depend only on bars and account state.
import { runBars } from './vendor/makefun-bars.ts';
import type { BarsState, Batch, OrderInput } from './vendor/makefun-bars.ts';
import {
  newSymState, pushClose, trendScore, volatility,
  exposureForBreadth, cappedWeights,
} from './signals.ts';
import type { SymState } from './signals.ts';

const CAP = 0.23; // per-name target cap, buffer under the 25% hard cap
const DRIFT = 0.025; // ignore target drift below 2.5% of equity (fee control)
const TRAIL = 0.92; // trailing stop: sell if close falls 8% under held peak

const syms = new Map<string, SymState>();
let started = false;
let filledTrades = 0;
let peakEquity = 0;

function stateOf(symbol: string): SymState {
  let s = syms.get(symbol);
  if (!s) { s = newSymState(); syms.set(symbol, s); }
  return s;
}

function slipBps(state: BarsState, symbol: string, amount: bigint): number {
  const impact = state.impactBps(symbol, amount);
  const bps = 120 + (impact === null ? 60 : Number(impact));
  return Math.min(800, Math.max(100, Math.round(bps)));
}

// Turn target weights (fraction of equity) into orders: sells for the
// overweight first, then buys clipped by cash (sell proceeds cannot fund
// same-reply buys) and by the per-name weight room.
function ordersForTargets(
  state: BarsState,
  targets: Map<string, number>,
  forceSell: Set<string>,
): OrderInput[] {
  const orders: OrderInput[] = [];
  const equity = Number(state.equity);
  let cashLeft = Number(state.cash) * 0.995;
  const buys: { symbol: string; usd: number }[] = [];
  for (const symbol of state.symbols.keys()) {
    const pos = state.positions.get(symbol);
    const heldUsd = pos ? Number(state.value(symbol, pos.qty)) : 0;
    const targetUsd = (targets.get(symbol) ?? 0) * equity;
    const diff = targetUsd - heldUsd;
    if (forceSell.has(symbol) && pos && pos.qty > 0n) {
      orders.push({ side: 'sell', symbol, qty: pos.qty, max_slippage_bps: slipBps(state, symbol, BigInt(Math.round(heldUsd))) });
    } else if (diff < -DRIFT * equity && pos && pos.qty > 0n) {
      const frac = Math.min(1, -diff / Math.max(heldUsd, 1));
      const qty = (pos.qty * BigInt(Math.round(frac * 10000))) / 10000n;
      if (qty > 0n) orders.push({ side: 'sell', symbol, qty, max_slippage_bps: slipBps(state, symbol, BigInt(Math.round(-diff))) });
    } else if (diff > DRIFT * equity) {
      buys.push({ symbol, usd: diff });
    }
  }
  buys.sort((a, b) => b.usd - a.usd);
  for (const b of buys) {
    const room = Number(state.weightRoom(b.symbol)) * 0.98;
    const usd = Math.min(b.usd, cashLeft, room);
    if (usd < 50_000_000) continue;
    cashLeft -= usd;
    const amount = BigInt(Math.round(usd));
    orders.push({ side: 'buy', symbol: b.symbol, notional_quote_units: amount, max_slippage_bps: slipBps(state, b.symbol, amount) });
  }
  return orders.slice(0, state.hello.caps.max_orders_per_bar);
}

await runBars({
  onBatch(state: BarsState, batch: Batch): OrderInput[] {
    for (const fill of batch.fills) if (fill.status === 'filled') filledTrades++;
    for (const bar of batch.bars) {
      const info = state.symbols.get(bar.symbol);
      if (!info) continue;
      const close = Number(BigInt(bar.c)) / 10 ** info.price_scale;
      if (close > 0) pushClose(stateOf(bar.symbol), close);
    }
    if (state.warmingUp) return [];
    const equity = Number(state.equity);
    if (equity > peakEquity) peakEquity = equity;
    const seq = state.seq;

    // Starter basket on the first tradable bar: equal weight, 84% invested,
    // so an opening rally is not missed while indicators warm up.
    if (!started) {
      started = true;
      const names = [...state.symbols.keys()];
      const targets = new Map(names.map((n) => [n, 0.84 / names.length]));
      return ordersForTargets(state, targets, new Set());
    }

    // Trailing stops, checked every bar.
    const forceSell = new Set<string>();
    for (const [symbol, s] of syms) {
      const p = state.positions.get(symbol);
      if (!p || p.qty === 0n) s.peak = 0;
    }
    for (const [symbol, pos] of state.positions) {
      const s = stateOf(symbol);
      const close = s.closes[s.closes.length - 1] ?? 0;
      if (pos.qty > 0n) {
        if (close > s.peak) s.peak = close;
        if (s.peak > 0 && close < s.peak * TRAIL) {
          forceSell.add(symbol);
          s.cooldownUntil = seq + 12;
          s.peak = 0;
        }
      } else {
        s.peak = 0;
      }
    }
    const isRebalance = seq % 12 === 0;
    if (!isRebalance && forceSell.size === 0) {
      // Min-trades insurance: small probe buys late if fills are scarce.
      if (filledTrades < 10 && seq >= 40 && seq % 4 === 0) {
        for (const symbol of state.symbols.keys()) {
          const room = Number(state.weightRoom(symbol));
          if (room > 200_000_000 && Number(state.cash) > 500_000_000) {
            return [{ side: 'buy', symbol, notional_quote_units: 70_000_000n, max_slippage_bps: 300 }];
          }
        }
      }
      return [];
    }

    // Rank by trend score; names in stop cooldown sit out.
    const ranked = [...state.symbols.keys()]
      .filter((n) => stateOf(n).closes.length >= 6 && seq > stateOf(n).cooldownUntil)
      .map((n) => ({ symbol: n, score: trendScore(stateOf(n)), vol: volatility(stateOf(n), 12) }))
      .sort((a, b) => b.score - a.score);
    const up = ranked.filter((r) => stateOf(r.symbol).emaFast > stateOf(r.symbol).emaSlow).length;
    let exposure = exposureForBreadth(up, ranked.length);
    // Drawdown brake (peak never resets).
    const dd = peakEquity > 0 ? 1 - equity / peakEquity : 0;
    if (dd > 0.16) exposure *= 0.35;
    else if (dd > 0.1) exposure *= 0.6;
    const picks = ranked.slice(0, 5).filter((r) => r.score > -0.04);
    const targets = cappedWeights(picks, exposure, CAP);
    return ordersForTargets(state, targets, forceSell);
  },
});
