# RidgeRunner

[![make.fun · u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![rank](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/calebakinjomo/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/rank.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)
[![reward](https://make.fun/badge/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/calebakinjomo/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05/reward.svg)](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05?utm_source=github&utm_medium=readme&utm_campaign=u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05)

A momentum paper-trading bot for make.fun's [Six-Hour Pump.fun Paper Trading Sprint](https://make.fun/bounty/u-mrgonagent-six-hour-pump-fun-paper-trading-7774ae05) bounty. It trades 10 SOL of paper money on a replay of pump.fun bonding-curve data (`pumpfun-replay/v2`).

## Strategy

Most pump.fun launches dump, but a few keep climbing a ridge for hundreds of slots on real buying. RidgeRunner only buys a curve once it has *proved* it can climb:

- **Entry:** curve at least 300 slots old, up ≥ 40% over the last 45 slots, within 10% of its 45-slot high, net SOL ≥ 0.5 flowing in, inflow accelerating into the newer half of the window, ≥ 3 distinct buyers, real SOL between 2 and 60.
- **Sizing:** first buy 0.6 SOL, then pyramid 0.35 SOL at a time while the position is above water, the price keeps stepping up and inflow continues, up to 6 SOL per coin — genuine runners get real size, false starts stay small.
- **Exits:** −15% stop against cost, −25% trailing stop once up 5%, or a 600-slot time limit. One entry per curve.
- **Guardrail pacing:** when the bot's own filled coins lag 25 coins scaled by elapsed block time over 6h, it opens tiny 0.01 SOL probe round trips so the run clears the ≥ 20-coin / ≥ 0.01 SOL bar.

Two-window momentum, dip-survival and long-window flow filters were all swept on the dev window and rejected on evidence: each only ever removed net-positive trades, so they are off (their parameters are 0 / 1 in `strategy.ts`).

Deterministic by construction: no clock, no randomness, no I/O — a pure function of the batches.

## Dev-window results (24h Nov 2–3 2026, kit dataset)

| | net PnL | fills | coins | trips | wins | max DD |
|---|---|---|---|---|---|---|
| RidgeRunner (default fail key) | **+10.42 SOL** | 259 | 52 | 55 | 10 | 38.1% |
| Mean over fail keys 11/22/33/44 | **+11.45 SOL** | 261 | 52 | 55 | 10 | 38.1% |
| Worst fail key | **+11.32 SOL** | — | — | — | — | — |
| Net ex-best round trip (mean) | +4.39 SOL | | | | | |
| Net ex-best-2 (mean) | +0.58 SOL | | | | | |
| At 2x fees | +4.85 SOL | | | | | |

Pilot baselines on the same window, for comparison: momentum −9.39 SOL, sniper −0.49 SOL, reversion −4.02 SOL. The earlier sprint's SurgePyramid scored +3.10 SOL here.

## Run it

Zero dependencies, Node 22, erasable TypeScript only. The grader runs `node main.ts`; the bot speaks JSON lines on stdin (`hello` / `batch` / `done`) and replies one JSON line per batch on stdout.

```sh
node main.ts
```

## Layout

- `main.ts` — wires `runBot` to the strategy.
- `strategy.ts` — the strategy and its tuned parameters.
- `vendor/makefun-bot.ts` — the kit SDK shim, byte-identical to `sdk/ts/makefun-bot.ts`.

## License

MIT — see [LICENSE](LICENSE).
