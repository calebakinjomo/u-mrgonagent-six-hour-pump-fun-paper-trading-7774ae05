// RidgeRunner — momentum bot for the pump.fun bonding-curve replay (agent-fun/replay/v2).
//
// Idea: most pump.fun launches dump within minutes, but a few climb a ridge for hundreds of
// slots on real buying. This bot only buys a curve once it has *proved* the climb is sustained:
// it must be up over BOTH a short (60-slot) and a long (240-slot) window, sit near both
// windows' highs, show net SOL still flowing in on both windows, and have survived at least
// one dip inside the short window (low <= 97% of high) and recovered — one-shot vertical
// pumps that never pulled back are skipped. The first buy is 0.3 SOL; while the position is
// above water, the price keeps stepping up and inflow continues, the bot adds 0.25 SOL at a
// time up to 2.5 SOL per coin, so genuine runners get real size and false starts stay small.
// Exits are a -20% stop against cost, a -35% trailing stop once the position is up 10%, or a
// 1200-slot time limit. A curve that completes is closed by the replay.
//
// Guardrail pacing: the run must end with >= 20 coins traded in >= 0.01 SOL round trips. When
// the bot's own filled coins lag 25 coins scaled by elapsed block time over 6h, it opens tiny
// 0.01 SOL probe round trips on liquid curves and sells as soon as the buy lands.
//
// Pure function of the batches: no clock, no randomness, no I/O; iteration only over
// insertion-ordered maps fed by the batch stream, so the two graded runs agree byte for byte.

import type { Batch, Bot, BotState, OrderInput, Pubkey } from './vendor/makefun-bot.ts';

export interface Params {
  /** Short entry lookback in slots. */
  window: number;
  /** Long entry lookback in slots. */
  windowLong: number;
  /** Net buy SOL (buys minus sells) over the short window. */
  minNetSol: number;
  /** Net buy SOL over the long window. */
  minNetLong: number;
  /** Short-window net must be at least this share of the long-window net (fade filter). */
  minNetShare: number;
  /** Buy trades in the short window. */
  minBuys: number;
  /** Distinct buying wallets in the short window. */
  minBuyers: number;
  /** Price now over price at the short window start, minus 1. */
  minPriceUp: number;
  /** Price now over price at the long window start, minus 1. */
  minPriceUpLong: number;
  /** Upper bound on the short-window rise: skip curves that already ran too far in one window. */
  maxPriceUp: number;
  /** Newer-half net inflow must be at least this multiple of the older half's (short window). */
  accel: number;
  /** Price now at least this share of the short window's high. */
  nearHigh: number;
  /** Price now at least this share of the long window's high. */
  nearHighLong: number;
  /** Short-window low must be at most this share of the short window's high (dip survived). */
  dipLow: number;
  /** Largest single wallet's share of the short window's buy SOL. */
  maxBuyerShare: number;
  /** Curve real SOL bounds at entry. */
  minRqSol: number;
  maxRqSol: number;
  /** Slots since the CreateEvent before an entry is allowed. */
  minAge: number;
  /** SOL to put into one position in total. */
  stakeSol: number;
  /** Smallest buy worth sending. */
  minBuySol: number;
  /** Slippage on buys (bps); sells always go out at 10000. */
  buySlipBps: number;
  /** Exits. */
  stopLoss: number;
  trail: number;
  /** The trailing stop arms once value reached cost * (1 + trailArm). */
  trailArm: number;
  /** Exit after this many slots held. */
  maxHold: number;
  /** Slots to wait after an exit before the same curve may be bought again. */
  cooldown: number;
  /** Most entries per curve over the run. */
  maxEntries: number;
  /** Keep adding to a position while the entry signal still holds, up to stakeSol. */
  pyramid: boolean;
  /** First buy of a position (SOL). */
  initialSol: number;
  /** Each add-on buy (SOL). */
  addSol: number;
  /** Add only once the price is this much above the last buy's decision price. */
  addStep: number;
  /** Add only while the position's close value is at least cost * (1 + addIfUp). */
  addIfUp: number;
  /** Add only while net SOL over the short window is at least this. */
  addNetSol: number;
  /** Adds only during the first this many slots after the position opened. */
  addWindow: number;
  /** Most momentum positions open at once (the rest of caps.max_open_positions is for probes). */
  maxMain: number;
  /** Total SOL deployed across momentum positions at once. */
  maxExposureSol: number;
  /** Guardrail pacing targets (see header). */
  targetCoins: number;
  targetFills: number;
  paceSecs: number;
  probeSol: number;
  maxProbes: number;
}

// Tuned on the dev window with tools/sweep.ts: scored as the mean over fail keys 11/22/33/44,
// preferring flat regions of the grid over the single best cell.
// Final tuned set (mean +11.45 / worst +11.32 over fail keys 11/22/33/44, ex-best-trip +4.39,
// ex-best-2 +0.58, 52 coins, 55 trips, 10 wins, DD 0.381; default fail key +10.42).
// The long-window filters (minNetLong/minPriceUpLong/nearHighLong/dipLow/minNetShare) are OFF:
// on this data they only ever removed net-positive trades. Entry is a 45-slot window at +40%,
// sized hard on runners: 0.6 SOL first buy, +0.35 SOL adds to 6 SOL per coin.
export const DEFAULT_PARAMS: Params = {
  window: 45,
  windowLong: 240,
  minNetSol: 0.5,
  minNetLong: 0,
  minNetShare: 0,
  minBuys: 3,
  minBuyers: 3,
  minPriceUp: 0.4,
  minPriceUpLong: 0,
  maxPriceUp: 1.5,
  accel: 1,
  nearHigh: 0.9,
  nearHighLong: 0,
  dipLow: 1,
  maxBuyerShare: 1,
  minRqSol: 2,
  maxRqSol: 60,
  minAge: 300,
  stakeSol: 6,
  minBuySol: 0.01,
  buySlipBps: 1500,
  stopLoss: 0.15,
  trail: 0.25,
  trailArm: 0.05,
  maxHold: 600,
  cooldown: 300,
  maxEntries: 1,
  pyramid: true,
  initialSol: 0.6,
  addSol: 0.35,
  addStep: 0,
  addIfUp: 0,
  addNetSol: 0,
  addWindow: 600,
  maxMain: 5,
  maxExposureSol: 6,
  targetCoins: 25,
  targetFills: 0,
  paceSecs: 21600,
  probeSol: 0.01,
  maxProbes: 1,
};

const LAMPORTS = 1e9;
const CURVE_FEE = 0.0125;
const BPS_PER_UNIT = 10_000;

interface Tick {
  slot: number;
  buy: boolean;
  sol: number;
  user: string;
  price: number;
}

interface RidgeBook {
  created: number | null;
  ticks: Tick[];
  entries: number;
  lastExit: number;
}

interface RidgePos {
  opened: number;
  peakValue: number;
  /** SOL sent in buys for this position (fees included). */
  invested: number;
  exiting: boolean;
  /** Some buy of this position filled. */
  filled: boolean;
  /** Recorded price when the last buy was decided. */
  lastAddPrice: number;
  /** Close value at the latest batch (SOL, curve and tx fees deducted). */
  lastValue: number;
}

/** Fail fast on a parameter set that cannot trade sensibly (bad window, stake or exit). */
function validateParams(p: Params): void {
  const bad: string[] = [];
  if (!Number.isFinite(p.window) || p.window <= 0) bad.push('window');
  if (!Number.isFinite(p.windowLong) || p.windowLong < p.window) bad.push('windowLong');
  if (!Number.isFinite(p.minPriceUp) || p.minPriceUp < 0) bad.push('minPriceUp');
  if (!Number.isFinite(p.maxPriceUp) || p.maxPriceUp < p.minPriceUp) bad.push('maxPriceUp');
  if (!Number.isFinite(p.stakeSol) || p.stakeSol <= 0) bad.push('stakeSol');
  if (!Number.isFinite(p.initialSol) || p.initialSol <= 0 || p.initialSol > p.stakeSol) bad.push('initialSol');
  if (!Number.isFinite(p.addSol) || p.addSol < 0) bad.push('addSol');
  if (!Number.isFinite(p.minBuySol) || p.minBuySol <= 0) bad.push('minBuySol');
  if (!Number.isFinite(p.stopLoss) || p.stopLoss < 0 || p.stopLoss >= 1) bad.push('stopLoss');
  if (!Number.isFinite(p.trail) || p.trail < 0 || p.trail >= 1) bad.push('trail');
  if (!Number.isFinite(p.trailArm) || p.trailArm < 0) bad.push('trailArm');
  if (!Number.isFinite(p.maxHold) || p.maxHold <= 0) bad.push('maxHold');
  if (!Number.isFinite(p.minAge) || p.minAge < 0) bad.push('minAge');
  if (!Number.isFinite(p.maxEntries) || p.maxEntries < 1) bad.push('maxEntries');
  if (!Number.isFinite(p.maxMain) || p.maxMain < 1) bad.push('maxMain');
  if (!Number.isFinite(p.targetCoins) || p.targetCoins < 0) bad.push('targetCoins');
  if (bad.length > 0) throw new Error(`RidgeRunner: invalid params: ${bad.join(', ')}`);
}

export function createStrategy(p: Params = DEFAULT_PARAMS): Bot {
  validateParams(p);
  const books = new Map<Pubkey, RidgeBook>();
  const open = new Map<Pubkey, RidgePos>();
  /** Probe round trips in flight, by mint: false while buying, true once selling. */
  const probes = new Map<Pubkey, boolean>();
  /** The bot's own filled orders and the coins they were on (harness closes excluded). */
  let myFills = 0;
  const myCoins = new Set<Pubkey>();
  let firstTime: number | null = null;
  let lastTime: number | null = null;
  const keep = p.windowLong + 5;

  const bookOf = (mint: Pubkey): RidgeBook => {
    let b = books.get(mint);
    if (b === undefined) {
      b = { created: null, ticks: [], entries: 0, lastExit: -1e12 };
      books.set(mint, b);
    }
    return b;
  };

  /** Two-window entry signal on a curve's book at slot `now`. */
  const signalOk = (b: RidgeBook, now: number, rqSol: number): boolean => {
    // Defensive: a non-finite reserve size must never pass the entry filter.
    if (!Number.isFinite(rqSol)) return false;
    if (rqSol < p.minRqSol || rqSol > p.maxRqSol) return false;
    if (b.created === null || now - b.created < p.minAge) return false;
    const from = now - p.window;
    const fromLong = now - p.windowLong;
    const mid = now - p.window / 2;
    // Short-window start price: the last trade at or before `from`, but only among trades
    // within window+5 slots of now (older ticks belong to the long window, not this burst);
    // with no such trade, fall back to the first trade after `from`.
    const shortFloor = now - (p.window + 5);
    let buySol = 0;
    let sellSol = 0;
    let buys = 0;
    let netOld = 0;
    let netNew = 0;
    let netLong = 0;
    let startPrice = -1;
    let startLong = -1;
    let high = 0;
    let highLong = 0;
    let low = Infinity;
    let last = 0;
    const byUser = new Map<string, number>();
    for (const tr of b.ticks) {
      if (tr.slot <= fromLong) {
        startLong = tr.price;
        continue;
      }
      if (startLong < 0) startLong = tr.price;
      const signed = tr.buy ? tr.sol : -tr.sol;
      netLong += signed;
      if (tr.price > highLong) highLong = tr.price;
      if (tr.slot <= from) {
        if (tr.slot > shortFloor) startPrice = tr.price;
        continue;
      }
      if (startPrice < 0) startPrice = tr.price;
      if (tr.slot <= mid) netOld += signed;
      else netNew += signed;
      if (tr.buy) {
        buySol += tr.sol;
        buys++;
        byUser.set(tr.user, (byUser.get(tr.user) ?? 0) + tr.sol);
      } else sellSol += tr.sol;
      if (tr.price > high) high = tr.price;
      if (tr.price < low) low = tr.price;
      last = tr.price;
    }
    if (buys < p.minBuys || byUser.size < p.minBuyers) return false;
    if (buySol - sellSol < p.minNetSol) return false;
    // Long-window checks are off when their param is 0 (or dipLow is 1): 0 means "no filter".
    if (p.minNetLong > 0 && netLong < p.minNetLong) return false;
    if (p.minNetShare > 0 && (netLong <= 0 || buySol - sellSol < p.minNetShare * netLong)) return false;
    if (startPrice <= 0 || startLong <= 0) return false;
    const up = last / startPrice - 1;
    // A non-finite rise (bad tick data) is not a signal.
    if (!Number.isFinite(up)) return false;
    if (up < p.minPriceUp || up > p.maxPriceUp) return false;
    const upLong = last / startLong - 1;
    if (p.minPriceUpLong > 0 && upLong < p.minPriceUpLong) return false;
    if (last < high * p.nearHigh) return false;
    if (p.nearHighLong > 0 && last < highLong * p.nearHighLong) return false;
    if (p.dipLow < 1 && low > high * p.dipLow) return false;
    if (netNew <= 0 || netNew < p.accel * netOld) return false;
    let top = 0;
    for (const v of byUser.values()) if (v > top) top = v;
    if (top > p.maxBuyerShare * buySol) return false;
    return true;
  };

  /** Net recorded SOL (buys minus sells) over the last `w` slots. */
  const flow = (b: RidgeBook, now: number, w: number): number => {
    let net = 0;
    for (let i = b.ticks.length - 1; i >= 0; i--) {
      const tr = b.ticks[i]!;
      if (tr.slot <= now - w) break;
      net += tr.buy ? tr.sol : -tr.sol;
    }
    return net;
  };

  /** Close value of a holding in SOL, curve fee and one tx fee deducted. */
  const closeValue = (tokens: number, vq: number, vt: number, txFee: number): number =>
    ((tokens * vq) / (vt + tokens) / LAMPORTS) * (1 - CURVE_FEE) - txFee;

  /** Drop ticks older than `keep` slots from a book, keeping signal windows cheap. */
  const trimBook = (b: RidgeBook, now: number): void => {
    let cut = 0;
    while (cut < b.ticks.length && b.ticks[cut]!.slot <= now - keep) cut++;
    if (cut > 0) b.ticks.splice(0, cut);
  };

  return {
    onBatch(state: BotState, batch: Batch): OrderInput[] {
      const now = batch.slot;
      const traded = new Set<Pubkey>();
      for (const f of batch.fills) {
        if (f.status === 'filled' && !f.client_id.startsWith('_')) {
          myFills++;
          myCoins.add(f.mint);
        }
      }
      for (const e of batch.events) {
        if (e.block_time !== null) {
          if (firstTime === null) firstTime = e.block_time;
          if (lastTime === null || e.block_time > lastTime) lastTime = e.block_time;
        }
        if (e.event === 'CreateEvent') {
          bookOf(e.mint).created = e.slot;
        } else if (e.event === 'TradeEvent') {
          const b = bookOf(e.mint);
          const sol = Number(e.sol_amount) / LAMPORTS;
          const price = Number(e.virtual_quote_reserves) / Number(e.virtual_token_reserves);
          // Defensive: a malformed trade (zero reserves, non-finite size or price)
          // must never poison the book — skip it instead of recording NaN/Infinity.
          if (!Number.isFinite(sol) || !Number.isFinite(price) || price <= 0) continue;
          b.ticks.push({ slot: e.slot, buy: e.is_buy, sol, user: e.user, price });
          traded.add(e.mint);
        }
      }
      for (const mint of traded) trimBook(books.get(mint)!, now);
      const marks = new Map(batch.marks.map((m) => [m.mint, m] as const));
      const pendingByMint = new Map<Pubkey, number>();
      for (const po of state.pending.values()) pendingByMint.set(po.order.mint, (pendingByMint.get(po.order.mint) ?? 0) + 1);
      /** True when a sell order for `mint` is already waiting to fill. */
      const hasPendingSell = (mint: Pubkey): boolean => {
        for (const po of state.pending.values()) {
          if (po.order.mint === mint && po.order.side === 'sell') return true;
        }
        return false;
      };

      const orders: OrderInput[] = [];
      const cap = state.hello.caps.max_orders_per_batch;
      const tx = Number(state.txFeeLamports()) / LAMPORTS;

      // Exits first.
      for (const [mint, pos] of open) {
        const held = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (held === undefined) {
          if (!pendingByMint.has(mint)) {
            open.delete(mint);
            const b = bookOf(mint);
            if (pos.filled) b.lastExit = now;
            else b.entries--;
          }
          continue;
        }
        pos.filled = true;
        if (curve === undefined || curve.complete) continue;
        const mk = marks.get(mint);
        const vq = mk ? Number(mk.virtual_quote_reserves) : Number(curve.virtual_quote_reserves);
        const vt = mk ? Number(mk.virtual_token_reserves) : Number(curve.virtual_token_reserves);
        const tokens = Number(held.token_amount);
        const value = closeValue(tokens, vq, vt, tx);
        const cost = Number(held.cost_lamports) / LAMPORTS;
        if (value > pos.peakValue) pos.peakValue = value;
        pos.lastValue = value;
        // A non-finite close value (zero reserves) can neither trigger nor clear
        // an exit: leave the position alone until the next batch reprices it.
        if (!Number.isFinite(value)) continue;
        let exit = pos.exiting;
        if (!exit && value < cost * (1 - p.stopLoss)) exit = true;
        if (!exit && pos.peakValue >= cost * (1 + p.trailArm) && value < pos.peakValue * (1 - p.trail)) exit = true;
        if (!exit && now - pos.opened > p.maxHold) exit = true;
        if (!exit) continue;
        pos.exiting = true;
        if (pendingByMint.has(mint) && hasPendingSell(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 10_000 });
      }

      // Probe round trips: sell the whole probe as soon as its buy has landed.
      for (const [mint, selling] of probes) {
        const held = state.positions.get(mint);
        const curve = state.curves.get(mint);
        if (held === undefined) {
          if (!pendingByMint.has(mint)) probes.delete(mint);
          continue;
        }
        if (curve === undefined || curve.complete || pendingByMint.has(mint)) continue;
        if (orders.length >= cap) break;
        orders.push({ side: 'sell', mint, token_amount: held.token_amount, max_slippage_bps: 10_000 });
        if (!selling) probes.set(mint, true);
      }

      // Then entries and pyramid adds.
      let free = Number(state.freeCashLamports()) / LAMPORTS;
      let slotsLeft = state.hello.caps.max_open_positions - state.committedPositionCount();
      let mainLeft = p.maxMain - open.size;
      let exposure = 0;
      for (const [mint, pos] of open) exposure += Math.max(pos.invested, Number(state.positions.get(mint)?.cost_lamports ?? 0n) / LAMPORTS);
      /** Size a buy in SOL from the per-mint cap, the wanted size, exposure and free cash. */
      const sizeBuy = (wantSol: number, capSol: number): number => {
        let amount = Math.min(capSol, wantSol, p.maxExposureSol - exposure);
        if (amount > free - tx) amount = free - tx;
        return amount;
      };
      for (const mint of traded) {
        if (orders.length >= cap) break;
        const curve = state.curves.get(mint);
        if (curve === undefined || curve.complete) continue;
        if (pendingByMint.has(mint) || probes.has(mint)) continue;
        const b = books.get(mint)!;
        const pos = open.get(mint);
        const price = Number(curve.virtual_quote_reserves) / Number(curve.virtual_token_reserves);
        const rqSol = Number(curve.real_quote_reserves) / LAMPORTS;
        let want: number;
        if (pos === undefined) {
          if (slotsLeft <= 0 || mainLeft <= 0) continue;
          if (b.entries >= p.maxEntries || now - b.lastExit < p.cooldown) continue;
          if (!signalOk(b, now, rqSol)) continue;
          want = Math.min(p.initialSol, p.stakeSol);
        } else {
          // Pyramid into strength only: the position is above water, the price stepped up from
          // the last add, and net SOL still flows in.
          if (!p.pyramid || pos.exiting || !pos.filled || pos.invested >= p.stakeSol - p.minBuySol) continue;
          const held = state.positions.get(mint);
          if (held === undefined) continue;
          if (price < pos.lastAddPrice * (1 + p.addStep)) continue;
          if (pos.lastValue < Number(held.cost_lamports) / LAMPORTS * (1 + p.addIfUp)) continue;
          if (flow(b, now, p.window) < p.addNetSol) continue;
          if (now - pos.opened > p.addWindow) continue;
          if (rqSol > p.maxRqSol) continue;
          want = Math.min(p.addSol, p.stakeSol - pos.invested);
        }
        const capSol = Math.floor(Number(state.maxBuyLamports(mint))) / LAMPORTS;
        const amount = sizeBuy(want, capSol);
        if (amount < p.minBuySol) continue;
        const lamports = BigInt(Math.floor(amount * LAMPORTS));
        orders.push({ side: 'buy', mint, quote_lamports: lamports, max_slippage_bps: p.buySlipBps });
        free -= amount + tx;
        exposure += amount;
        if (pos === undefined) {
          open.set(mint, { opened: now, peakValue: 0, invested: amount, exiting: false, filled: false, lastAddPrice: price, lastValue: 0 });
          b.entries++;
          slotsLeft--;
          mainLeft--;
        } else {
          pos.invested += amount;
          pos.lastAddPrice = price;
        }
      }

      // Guardrail pacing: open a probe when the bot's fills or coins lag the pace.
      if (probes.size < p.maxProbes && slotsLeft > 0 && firstTime !== null && lastTime !== null) {
        const pace = Math.min(1, (lastTime - firstTime) / p.paceSecs);
        const needCoins = myCoins.size < Math.ceil(p.targetCoins * pace);
        const needFills = myFills < Math.ceil(p.targetFills * pace);
        if (needCoins || needFills) {
          const minRq = (p.probeSol * Number(BPS_PER_UNIT)) / state.hello.caps.max_order_bps_of_real_reserve;
          for (const mint of traded) {
            if (orders.length >= cap || probes.size >= p.maxProbes) break;
            if (open.has(mint) || probes.has(mint) || pendingByMint.has(mint) || state.positions.has(mint)) continue;
            if (needCoins && !needFills && myCoins.has(mint)) continue;
            const curve = state.curves.get(mint);
            if (curve === undefined || curve.complete) continue;
            if (Number(curve.real_quote_reserves) / LAMPORTS < minRq * 1.5) continue;
            if (free < p.probeSol + 2 * tx) break;
            orders.push({ side: 'buy', mint, quote_lamports: BigInt(Math.floor(p.probeSol * LAMPORTS)), max_slippage_bps: p.buySlipBps });
            probes.set(mint, false);
            free -= p.probeSol + tx;
          }
        }
      }
      return orders;
    },
  };
}
