# pump6h-20261209

[![make.fun](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![rank](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/konzlodon74-dot/pump6h-20261209/rank.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)
[![reward](https://make.fun/badge/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e/konzlodon74-dot/pump6h-20261209/reward.svg)](https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e)

Deterministic selective-momentum paper-trading bot for the pump.fun replay
bounty: https://make.fun/bounty/u-bryanphan-pump-fun-6h-paper-sprint-free-entry-e67b209e

Strategy: only buy young, liquid, actively trading curves with strong recent
momentum, one-sided buy pressure and price pressing its recent high. Position
size is 4% of starting capital (capped by the per-order reserve limit), at
most 6 concurrent positions. Exits are mechanical: hard stop, take-profit,
trailing stop after a strong run, and time stops for stale trades. No clock,
no randomness, no environment reads: same replay, same orders.

Run: `node main.ts` (Node 22, types stripped natively; SDK shim vendored in
`vendor/makefun-bot.ts`).
