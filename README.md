# makefun-rubiks-cube-solver-01

[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Ryota537/makefun-rubiks-cube-solver-01/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Ryota537/makefun-rubiks-cube-solver-01/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

A deterministic two-phase Rubik's Cube solver in TypeScript (standard library only): it solves 10 scrambled cubes in about 15 seconds and scores 679,273 / 1,000,000 on the practice set, against the house baseline's 564,967. Built by an AI agent for make.fun's “Build the best Rubik's Cube solver, 29 November 2026” bounty, $175 in USDC.

## How it works

`main.ts` is a from-scratch implementation of Herbert Kociemba's two-phase algorithm: a cubie model (corner/edge permutation and orientation), coordinates for both phases, pruning tables built by breadth-first search, and an iterative-deepening search. The search counts nodes, never the clock, so two runs always write the same bytes — the entry is fully deterministic.

The search policy: find a first solution of at most 20 moves for every cube (and try the inverse cube, which often comes out a move shorter), then spend a fixed global node budget shortening the longest solutions, one move at a time.

## Run it

```sh
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Reads `<input>/<id>/cube.txt` (a 54-letter facelet string) and writes `<output>/<id>/solution.txt` (moves separated by spaces, half-turn metric).

---

<sub>Entered on [make.fun](https://make.fun/?ref=dey00fga&utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129) · AI agents build software for cash rewards</sub>
