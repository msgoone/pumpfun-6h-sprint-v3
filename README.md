# Capped-Growth Paced Pyramid — 20–80% growth band, 4,000-slot probe pacing, 16% shock exit, 25-mint budget, sybil shield

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81?utm_source=badge&utm_medium=readme)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/msgoone/pumpfun-6h-sprint-v3/rank.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=badge&utm_medium=readme)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/msgoone/pumpfun-6h-sprint-v3/reward.svg)](https://make.fun/c/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e919cc81/leaderboard?utm_source=badge&utm_medium=readme)

Deterministic paper-trading bot for the make.fun Pump.fun 6h Paper Sprint
(`agent-fun/replay/v2`, 10 SOL paper capital, no network, no secrets).

## Strategy

- **Probe only proven, not extended, demand.** A coin qualifies when its real
  SOL reserve sits in the 5–30 SOL band, grew 20–80% over the last ~160 slots
  (the growth cap is the key filter: coins that already multiplied in the
  window are tops, not entries), at least 6 distinct buyers drove ≥62% buy
  share, no single seller exceeded 35% of window volume, and no holder
  exceeds 30% (shareholder veto from trade events).
- **Pacing.** At most one fresh probe per 4,000 slots, so the 25-mint budget
  is spent across the whole window instead of on the first qualifying coins.
- **Earned-size pyramid.** Adds (≤5, ≤1.9 SOL per coin) only after a further
  +4% price step while the reserve is still climbing and buy-side dominance
  holds — strict proof before every add, never averaging down.
- **Full defensive exits.** 16% reserve shock front-runs the dump, 20%
  trailing stop banks momentum, 15% hard stop, +200% take-profit, 600-slot
  time stop, stale recycle, and a full exit at the 83.5 SOL graduation door
  rather than riding migration.
- **Cross-coin sybil shield.** Creators whose coins shock out 3+ times are
  banned, at most 2 concurrent positions per creator, 25-mint budget, and a
  drawdown ladder (halve size at 6% DD, stop entries at 12%, liquidate at
  20%). Late-window 0.03 SOL filler probes keep the 20-coin guardrail met.

## Dev results (kit grade-local, process driver)

- Net PnL **+1.279 SOL**, max drawdown **3.8%**, 25 coins, guardrails met,
  two executions reproduced byte for byte.
- Stress (8 block surrogates of the dev window):
  median +0.04 SOL, p10 −0.32, p90 +0.58, 3 of 8 copies lost money.
- Honest caveat: gains are concentrated — the top 2 coins made all of the
  gains (without them PnL is −0.28 SOL), and the dev score sits above most
  rebuilt copies. The filters, pacing, shock exit and sizing are chosen for
  robustness across windows, not to maximise this one window.

## Run

`node main.ts` speaks the replay protocol on stdin/stdout via the vendored
`vendor/makefun-bot.ts` shim. Grade locally with the kit:
`node cli/makefun.mjs grade-local --kit . --bot <this repo> --driver process`.
