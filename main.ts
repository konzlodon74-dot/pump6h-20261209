// Selective momentum paper-trading bot for the pump.fun replay.
// Idea: most launches die, so trade rarely. Only buy young curves that already
// show real SOL inflow, one-sided buy pressure and a rising price that is
// still near its recent high, then exit mechanically: hard stop, trailing
// stop once well in profit, take-profit, and a time stop for stale trades.
// Fully deterministic: decisions depend only on harness state and events.
import { runBot, LAMPORTS_PER_SOL } from './vendor/makefun-bot.ts';

const SOL = Number(LAMPORTS_PER_SOL);
type Tick = { slot: number; price: number; buy: number; sell: number };
type Track = { ticks: Tick[]; buys: number };
type Held = { since: number; peakRatio: number };

const tracks = new Map<string, Track>();
const held = new Map<string, Held>();
const entries = new Map<string, number>();
const cooldownUntil = new Map<string, number>();
let initialCash = 0n;

function priceOf(vq: bigint, vt: bigint): number {
  return vt > 0n ? Number(vq) / Number(vt) : 0;
}

// Gross SOL a full sell would pull from the curve (constant product),
// before curve fees. Compared against cost_lamports this is our PnL gauge.
function exitValue(tokens: bigint, vq: bigint, vt: bigint): number {
  if (tokens <= 0n || vt <= 0n) return 0;
  return (Number(vq) * Number(tokens)) / (Number(vt) + Number(tokens));
}

function ingest(batch: any): void {
  for (const f of batch.fills) {
    if (f.side === 'buy' && f.status !== 'filled') held.delete(f.mint);
    if (f.side === 'sell' && f.status === 'filled') {
      held.delete(f.mint);
      cooldownUntil.set(f.mint, batch.slot + 1500);
    }
  }
  for (const e of batch.events) {
    if (e.event !== 'TradeEvent') continue;
    const price = priceOf(BigInt(e.virtual_quote_reserves), BigInt(e.virtual_token_reserves));
    if (!(price > 0)) continue;
    let t = tracks.get(e.mint);
    if (!t) { t = { ticks: [], buys: 0 }; tracks.set(e.mint, t); }
    const amt = Number(BigInt(e.quote_amount || e.sol_amount || '0')) / SOL;
    t.ticks.push({ slot: e.slot, price, buy: e.is_buy ? amt : 0, sell: e.is_buy ? 0 : amt });
    if (e.is_buy) t.buys++;
    while (t.ticks.length > 0 && t.ticks[0].slot < e.slot - 400) t.ticks.shift();
  }
}

// Momentum snapshot over the last ~160 slots: price change, buy share of
// volume, total inflow, and how close price sits to the window high.
function snapshot(mint: string, slot: number) {
  const t = tracks.get(mint);
  if (!t || t.ticks.length < 6) return null;
  const win = t.ticks.filter((x) => x.slot >= slot - 160);
  if (win.length < 6) return null;
  let buy = 0, sell = 0, hi = 0, buyCount = 0;
  for (const x of win) {
    buy += x.buy; sell += x.sell; hi = Math.max(hi, x.price);
    if (x.buy > 0) buyCount++;
  }
  const first = win[0].price;
  const last = win[win.length - 1].price;
  const short = win.filter((x) => x.slot >= slot - 35);
  const shortMom = short.length > 1 ? last / short[0].price - 1 : 0;
  return {
    mom: last / first - 1, shortMom, buy, sell, buyCount,
    buyShare: buy + sell > 0 ? buy / (buy + sell) : 0,
    nearHigh: hi > 0 ? last / hi : 0, last,
  };
}

await runBot({
  onHello(state: any) { initialCash = state.cash; },
  onBatch(state: any, batch: any) {
    ingest(batch);
    const slot: number = batch.slot;
    const cap: number = state.hello.caps.max_orders_per_batch;
    const orders: any[] = [];
    const pendingSell = new Set<string>();
    const pendingBuy = new Set<string>();
    for (const p of state.pending.values()) {
      (p.order.side === 'sell' ? pendingSell : pendingBuy).add(p.order.mint);
    }

    // ---- exits first: they free slots and lock in / cut losses ----
    for (const [mint, pos] of state.positions) {
      if (orders.length >= cap || pendingSell.has(mint)) continue;
      const curve = state.curves.get(mint);
      if (!curve || curve.complete) continue;
      let h = held.get(mint);
      if (!h) { h = { since: slot, peakRatio: 1 }; held.set(mint, h); }
      const cost = Number(pos.cost_lamports);
      if (cost <= 0) continue;
      const ratio = exitValue(pos.token_amount, curve.virtual_quote_reserves, curve.virtual_token_reserves) / cost;
      h.peakRatio = Math.max(h.peakRatio, ratio);
      const age = slot - h.since;
      const snap = age > 240 ? snapshot(mint, slot) : null;
      const pressureGone = snap !== null && snap.buyShare < 0.38 && snap.sell > 0.8;
      const exit =
        (pressureGone && ratio > 1.04) ||                  // buyers left: bank it
        ratio <= 0.72 ||                                   // hard stop -28%
        ratio >= 2.1 ||                                    // take profit
        (h.peakRatio >= 1.45 && ratio <= h.peakRatio * 0.8) || // trailing stop
        (age > 2600 && ratio < 1.15) ||                    // stale, not working
        age > 6500;                                        // absolute time stop
      if (exit) {
        orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: 1200 });
      }
    }

    // ---- entries: selective, small, capped concurrency ----
    const maxOpen = Math.min(6, state.hello.caps.max_open_positions);
    let committed = state.committedPositionCount();
    const budget = initialCash > 0n ? initialCash / 25n : state.cash / 25n; // 4% of capital
    const candidates: { mint: string; score: number; size: bigint }[] = [];
    if (committed < maxOpen && budget > 0n) {
      for (const [mint, curve] of state.curves) {
        if (curve.complete || state.positions.has(mint) || pendingBuy.has(mint)) continue;
        if ((entries.get(mint) ?? 0) >= 2) continue;
        if (slot < (cooldownUntil.get(mint) ?? 0)) continue;
        const realSol = Number(curve.real_quote_reserves) / SOL;
        if (realSol < 3 || realSol > 62) continue;         // liquidity, pre-graduation
        if (curve.trades < 10) continue;
        if (curve.created_slot !== null && slot - curve.created_slot > 4500) continue;
        if (slot - curve.reserves_slot > 60) continue;     // must be actively trading
        const s = snapshot(mint, slot);
        if (!s) continue;
        if (s.mom < 0.28 || s.mom > 2.2) continue;         // strong but not vertical
        if (s.shortMom > 0.85) continue;                   // do not chase a spike top
        if (s.buyShare < 0.66 || s.buy < 1.6 || s.buyCount < 5) continue;
        if (s.nearHigh < 0.93) continue;                   // still pressing highs
        const maxBuy = state.maxBuyLamports(mint);
        let size = budget < maxBuy ? budget : (maxBuy * 9n) / 10n;
        if (size < LAMPORTS_PER_SOL / 50n) continue;       // dust is not worth fees
        if (size > state.freeCashLamports() / 2n) continue;
        candidates.push({ mint, score: s.mom * s.buyShare * Math.min(s.buy, 8), size });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    let buys = 0;
    for (const c of candidates) {
      if (orders.length >= cap || buys >= 3 || committed >= maxOpen) break;
      orders.push({ side: 'buy', mint: c.mint, quote_lamports: c.size, max_slippage_bps: 900 });
      held.set(c.mint, { since: slot, peakRatio: 1 });
      entries.set(c.mint, (entries.get(c.mint) ?? 0) + 1);
      committed++; buys++;
    }

    // Bound memory on long replays: forget stale curves we do not hold.
    if (batch.seq % 600 === 599) {
      for (const [mint, t] of tracks) {
        const last = t.ticks[t.ticks.length - 1];
        if ((!last || slot - last.slot > 2000) && !state.positions.has(mint)) tracks.delete(mint);
      }
    }
    return orders;
  },
});
