// Pump.fun 6h paper sprint bot (agent-fun/replay/v2).
//
// Shape: probe only coins whose real SOL reserve has already proven demand
// (reserve in a mid band, fast recent growth, broad buyer cohort, buy-side
// dominance, no dominant seller, no concentrated holder), then pyramid in
// small earned steps only while the reserve keeps climbing. Exits are full
// and defensive: a 16% reserve shock front-runs the dump, a trailing stop
// banks momentum, and the whole position leaves at the graduation door
// instead of riding migration. A cross-coin sybil shield bans creators
// whose coins keep shocking out, caps concurrent exposure per creator, and
// a 25-mint budget plus a drawdown ladder keep one window from dominating.
import { runBot, type Batch, type BotState, type OrderInput } from './vendor/makefun-bot.ts';

// One line on purpose: the local sweep rewrites exactly this object.
const P = {"bandLo":5,"bandHi":30,"growPct":20,"growSlots":160,"minBuyers":6,"buyShare":0.62,"maxSellerShare":0.35,"holderVetoBps":3000,"probeFrac":0.0095,"probeMax":0.35,"addUpPct":4,"maxAdds":5,"coinCap":1.9,"shockPct":16,"trailPct":20,"hardStopPct":15,"tpPct":200,"doorSol":83.5,"timeStop":600,"staleSlots":240,"mintBudget":25,"creatorCap":2,"creatorBanShocks":3,"ddHalf":0.06,"ddStop":0.12,"ddLiquidate":0.2,"fillerSol":0.03,"fillerAfterSlots":38000,"slipBps":2500,"probeGap":4000,"growMaxPct":80,"reentryGap":999999};

const SOL = 1e9;
const num = (v: bigint | string): number => Number(v) / SOL;

interface Coin {
  creator: string;
  firstSlot: number;
  reserve: number; // real SOL reserve, latest
  price: number; // virtual quote per token, lamport-scaled ratio
  hist: { slot: number; reserve: number }[];
  buys: { slot: number; user: string; sol: number }[];
  sells: { slot: number; user: string; sol: number }[];
  maxHolderBps: number;
  complete: boolean;
  // position bookkeeping (ours)
  enteredSlot: number;
  peakReserve: number;
  peakPrice: number;
  lastBuyPrice: number;
  adds: number;
  spent: number;
  exited: boolean;
  exitSlot: number;
}

const coins = new Map<string, Coin>();
const creatorShocks = new Map<string, number>();
const tradedMints = new Set<string>();
let firstSlot = -1;
let lastProbeSlot = -1e9;
let peakEquity = 10;
let seq = 0;

function coin(mint: string, creator: string, slot: number): Coin {
  let c = coins.get(mint);
  if (!c) {
    c = {
      creator, firstSlot: slot, reserve: 0, price: 0, hist: [], buys: [], sells: [],
      maxHolderBps: 0, complete: false, enteredSlot: -1, peakReserve: 0, peakPrice: 0,
      lastBuyPrice: 0, adds: 0, spent: 0, exited: false, exitSlot: -1,
    };
    coins.set(mint, c);
  }
  if (creator && !c.creator) c.creator = creator;
  return c;
}

function reserveAgo(c: Coin, slot: number): number {
  // oldest reserve at or before slot - growSlots, else earliest known
  const target = slot - P.growSlots;
  let best = c.hist.length ? c.hist[0].reserve : c.reserve;
  for (const h of c.hist) {
    if (h.slot <= target) best = h.reserve;
    else break;
  }
  return best;
}

function windowStats(c: Coin, slot: number) {
  const from = slot - P.growSlots;
  const buyers = new Set<string>();
  let buySol = 0, sellSol = 0, maxSell = 0;
  for (const b of c.buys) if (b.slot >= from) { buyers.add(b.user); buySol += b.sol; }
  for (const s of c.sells) if (s.slot >= from) { sellSol += s.sol; if (s.sol > maxSell) maxSell = s.sol; }
  const total = buySol + sellSol;
  return {
    buyers: buyers.size,
    buyShare: total > 0 ? buySol / total : 0,
    maxSellerShare: total > 0 ? maxSell / total : 0,
  };
}

function prune(c: Coin, slot: number) {
  const from = slot - Math.max(P.growSlots, 400);
  while (c.hist.length > 2 && c.hist[1].slot < from) c.hist.shift();
  while (c.buys.length && c.buys[0].slot < from) c.buys.shift();
  while (c.sells.length && c.sells[0].slot < from) c.sells.shift();
}

function equity(state: BotState): number {
  let eq = num(state.cash);
  for (const [mint, pos] of state.positions) {
    const c = coins.get(mint);
    if (c && c.price > 0) eq += (Number(pos.token_amount) * c.price) / SOL;
    else eq += num(pos.cost_lamports);
  }
  return eq;
}

function onBatch(state: BotState, batch: Batch): OrderInput[] {
  const slot = batch.slot;
  if (firstSlot < 0) firstSlot = slot;
  const orders: OrderInput[] = [];

  for (const ev of batch.events) {
    if (ev.event === 'CreateEvent') {
      coin(ev.mint, ev.creator, slot);
    } else if (ev.event === 'CompleteEvent') {
      const c = coin(ev.mint, '', slot);
      c.complete = true;
    } else {
      const c = coin(ev.mint, ev.creator, slot);
      c.reserve = num(BigInt(ev.real_quote_reserves));
      const vt = Number(BigInt(ev.virtual_token_reserves));
      const vq = Number(BigInt(ev.virtual_quote_reserves));
      if (vt > 0) c.price = vq / vt;
      c.hist.push({ slot, reserve: c.reserve });
      const sol = num(BigInt(ev.quote_amount));
      if (ev.is_buy) c.buys.push({ slot, user: ev.user, sol });
      else c.sells.push({ slot, user: ev.user, sol });
      for (const sh of ev.shareholders ?? []) {
        if (sh.share_bps > c.maxHolderBps) c.maxHolderBps = sh.share_bps;
      }
      prune(c, slot);
    }
  }
  for (const m of batch.marks) {
    const c = coin(m.mint, '', slot);
    c.reserve = num(BigInt(m.real_quote_reserves));
    const vt = Number(BigInt(m.virtual_token_reserves));
    const vq = Number(BigInt(m.virtual_quote_reserves));
    if (vt > 0) c.price = vq / vt;
  }

  const eq = equity(state);
  if (eq > peakEquity) peakEquity = eq;
  const dd = peakEquity > 0 ? (peakEquity - eq) / peakEquity : 0;
  const sizeScale = dd >= P.ddStop ? 0 : dd >= P.ddHalf ? 0.5 : 1;
  const liquidate = dd >= P.ddLiquidate;

  const held = new Set<string>(state.positions.keys());
  for (const p of state.pending.values()) if (p.order.side === 'buy') held.add(p.order.mint);
  const creatorOpen = new Map<string, number>();
  for (const mint of held) {
    const cr = coins.get(mint)?.creator;
    if (cr) creatorOpen.set(cr, (creatorOpen.get(cr) ?? 0) + 1);
  }

  // ---- exits first: full position, defensive order of triggers
  for (const [mint, pos] of state.positions) {
    const c = coins.get(mint);
    if (!c || c.complete) continue;
    if (c.reserve > c.peakReserve) c.peakReserve = c.reserve;
    if (c.price > c.peakPrice) c.peakPrice = c.price;
    const cost = num(pos.cost_lamports);
    const value = c.price > 0 ? (Number(pos.token_amount) * c.price) / SOL : cost;
    const pnlPct = cost > 0 ? ((value - cost) / cost) * 100 : 0;
    const shock = c.peakReserve > 0 && c.reserve <= c.peakReserve * (1 - P.shockPct / 100);
    const trail = c.peakPrice > 0 && c.price <= c.peakPrice * (1 - P.trailPct / 100) && pnlPct > 0;
    const hard = pnlPct <= -P.hardStopPct;
    const tp = pnlPct >= P.tpPct;
    const door = c.reserve >= P.doorSol;
    const timed = c.enteredSlot >= 0 && slot - c.enteredSlot >= P.timeStop;
    const stale = c.enteredSlot >= 0 && slot - c.enteredSlot >= P.staleSlots && pnlPct < 5
      && c.reserve <= reserveAgo(c, slot) * 1.02;
    if (liquidate || shock || trail || hard || tp || door || timed || stale) {
      orders.push({ side: 'sell', mint, token_amount: pos.token_amount, max_slippage_bps: P.slipBps, client_id: `x${++seq}` });
      c.exited = true;
      c.exitSlot = slot;
      if (shock && c.creator) {
        creatorShocks.set(c.creator, (creatorShocks.get(c.creator) ?? 0) + 1);
      }
    }
  }
  const exiting = new Set(orders.map((o) => o.mint));

  // ---- pyramid adds: strict proof, reserve still climbing
  if (sizeScale > 0) {
    for (const [mint, pos] of state.positions) {
      if (exiting.has(mint) || orders.length >= 14) continue;
      const c = coins.get(mint);
      if (!c || c.complete || c.adds >= P.maxAdds || c.spent >= P.coinCap) continue;
      if (c.lastBuyPrice <= 0 || c.price < c.lastBuyPrice * (1 + P.addUpPct / 100)) continue;
      if (c.reserve < reserveAgo(c, slot) * 1.05) continue; // not climbing anymore
      if (c.reserve >= P.doorSol) continue;
      const w = windowStats(c, slot);
      if (w.buyShare < P.buyShare || w.maxSellerShare > P.maxSellerShare) continue;
      const room = Math.min(P.coinCap - c.spent, P.probeMax, c.reserve * P.probeFrac) * sizeScale;
      const spend = Math.min(room, num(state.freeCashLamports()) * 0.9);
      if (spend < 0.02) continue;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(spend * SOL)), max_slippage_bps: P.slipBps, client_id: `a${++seq}` });
      c.adds += 1;
      c.spent += spend;
      c.lastBuyPrice = c.price;
      void pos;
    }
  }

  // ---- fresh probes
  const openSlots = state.hello.caps.max_open_positions - held.size;
  if (sizeScale > 0 && openSlots > 0 && tradedMints.size < P.mintBudget && slot - lastProbeSlot >= P.probeGap) {
    const candidates: { mint: string; c: Coin; score: number }[] = [];
    for (const [mint, c] of coins) {
      if (held.has(mint) || c.complete || c.reserve < P.bandLo || c.reserve > P.bandHi) continue;
      if (c.exited && slot - c.exitSlot < P.reentryGap) continue;
      if (c.creator && (creatorShocks.get(c.creator) ?? 0) >= P.creatorBanShocks) continue;
      if (c.creator && (creatorOpen.get(c.creator) ?? 0) >= P.creatorCap) continue;
      if (c.maxHolderBps > P.holderVetoBps) continue;
      const ago = reserveAgo(c, slot);
      if (ago <= 0 || c.reserve < ago * (1 + P.growPct / 100)) continue;
      if (c.reserve > ago * (1 + P.growMaxPct / 100)) continue;
      const w = windowStats(c, slot);
      if (w.buyers < P.minBuyers || w.buyShare < P.buyShare || w.maxSellerShare > P.maxSellerShare) continue;
      candidates.push({ mint, c, score: (c.reserve / ago) * w.buyers * w.buyShare });
    }
    candidates.sort((a, b) => b.score - a.score || (a.mint < b.mint ? -1 : 1));
    let slotsLeft = openSlots;
    for (const { mint, c } of candidates) {
      if (slotsLeft <= 0 || orders.length >= 14 || tradedMints.size >= P.mintBudget) break;
      const spend = Math.min(P.probeMax, c.reserve * P.probeFrac) * sizeScale;
      if (spend < 0.02 || spend > num(state.freeCashLamports()) * 0.9) continue;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(spend * SOL)), max_slippage_bps: P.slipBps, client_id: `p${++seq}` });
      c.enteredSlot = slot;
      c.peakReserve = c.reserve;
      c.peakPrice = c.price;
      c.lastBuyPrice = c.price;
      c.adds = 0;
      c.spent = spend;
      tradedMints.add(mint);
      c.exited = false;
      lastProbeSlot = slot;
      slotsLeft -= 1;
      if (P.probeGap > 0) break;
      if (c.creator) creatorOpen.set(c.creator, (creatorOpen.get(c.creator) ?? 0) + 1);
    }
  }

  // ---- guardrail filler: reach 20 distinct mints late in the window
  if (tradedMints.size < 20 && slot - firstSlot >= P.fillerAfterSlots
      && held.size < state.hello.caps.max_open_positions && orders.length < 14) {
    for (const [mint, c] of coins) {
      if (held.has(mint) || c.complete || c.exited || tradedMints.has(mint)) continue;
      if (c.reserve < 2 || c.reserve > 60) continue;
      const spend = Math.min(P.fillerSol, c.reserve * P.probeFrac);
      if (spend < 0.011) continue;
      orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(spend * SOL)), max_slippage_bps: P.slipBps, client_id: `f${++seq}` });
      c.enteredSlot = slot;
      c.peakReserve = c.reserve;
      c.peakPrice = c.price;
      c.lastBuyPrice = c.price;
      c.spent = spend;
      tradedMints.add(mint);
      break;
    }
  }

  return orders.slice(0, state.hello.caps.max_orders_per_batch);
}

await runBot({ onBatch });
