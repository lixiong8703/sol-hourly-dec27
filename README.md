# Volatility-scaled EMA trend rotation

[![make.fun](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2.svg)](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![rank](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/lixiong8703/sol-hourly-dec27/rank.svg)](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-bb48c7e2)
[![reward](https://make.fun/badge/u-anhtan7d123-hourly-solana-trading-bb48c7e2/lixiong8703/sol-hourly-dec27/reward.svg)](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-bb48c7e2)

Entry for [make.fun](https://make.fun/c/u-anhtan7d123-hourly-solana-trading-bb48c7e2).

Starter basket, then 12-hourly rotation into the five strongest EMA(4/12) trends with inverse-volatility weights, breadth-set exposure, trailing stops and a drawdown brake.

Deterministic, no network/clock/random. Run via the kit: `node cli/makefun.mjs grade-local --kit <kit> --bot .`
