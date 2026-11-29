// Rubik's Cube solver for make.fun's rubiks-cube-solver-01.
//
// A from-scratch implementation of Herbert Kociemba's two-phase algorithm,
// written for this entry: a cube in cubie form (corner/edge permutation and
// orientation), coordinates for the two phases, pruning tables built by
// breadth-first search, and an iterative-deepening search that counts nodes,
// never the clock, so two runs always write the same bytes.
//
// The program reads MAKEFUN_INPUT_DIR/<id>/cube.txt (a 54-letter facelet
// string, Kociemba order U R F D L B) and writes
// MAKEFUN_OUTPUT_DIR/<id>/solution.txt (moves separated by spaces, half-turn
// metric: U, U2 and U' each count one move).
//
// Search policy: find a first solution of at most 20 moves for every cube
// (a scramble is 16-18 moves, so one always exists well inside 20), then
// spend a fixed global node budget trying to shorten each solution, one move
// at a time. Node budgets are fixed numbers, so the run is deterministic;
// the total budget is sized so the whole set stays far inside the 60 s wall
// even on a slower machine than this one.

import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// ------------------------------------------------------------------ moves

// Faces in Kociemba order. A move number is face * 3 + power, where power 0
// is a clockwise quarter turn as seen looking at the face, 1 a half turn and
// 2 a counter-clockwise quarter turn.
const FACES = 'URFDLB';
const MOVE_NAMES = [
  'U', 'U2', "U'",
  'R', 'R2', "R'",
  'F', 'F2', "F'",
  'D', 'D2', "D'",
  'L', 'L2', "L'",
  'B', 'B2', "B'",
];
const FACE_OF_MOVE = (m: number): number => (m / 3) | 0;

// ------------------------------------------------------------------ cubies

// Corner positions: URF UFL ULB UBR DFR DLF DBL DRB (indices 0..7).
// Edge positions: UR UF UL UB DR DF DL DB FR FL BL BR (indices 0..11).
// A cubie state is { cp, co, ep, eo }: cp[i] is the cubie at corner i,
// co[i] its twist (0 = its U/D colour on U/D), ep/eo the same for edges
// (0 = oriented).

interface Cubie {
  cp: number[];
  co: number[];
  ep: number[];
  eo: number[];
}

function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

// Facelet indices (face * 9 + position, positions read row by row as the
// face is seen from outside, U up). For each corner position, its three
// facelets in clockwise order as seen from outside the corner, the U/D
// facelet first; for each edge position, its two facelets, the U/D (or F/B
// for the middle slice) facelet first.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
// The colours of each cubie in solved position, in the same order as the
// facelets above (U/D colour first for corners, U/D or F/B first for edges).
const CORNER_COLOUR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOUR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

function sortedKey(s: string): string {
  return s.split('').sort().join('');
}

const CORNER_BY_COLOURS = new Map<string, number>();
const EDGE_BY_COLOURS = new Map<string, number>();
for (let i = 0; i < 8; i++) CORNER_BY_COLOURS.set(sortedKey(CORNER_COLOUR[i]), i);
for (let i = 0; i < 12; i++) EDGE_BY_COLOURS.set(sortedKey(EDGE_COLOUR[i]), i);

/** Parse a 54-letter facelet string into cubie form. Returns null when the
 * string names no reachable cube (wrong colours, bad parity, bad twist). */
function faceletsToCubie(facelets: string): Cubie | null {
  if (facelets.length !== 54) return null;
  for (let f = 0; f < 6; f++) if (facelets[9 * f + 4] !== FACES[f]) return null;
  const c = solvedCubie();
  for (let i = 0; i < 8; i++) {
    const [a, b, d] = CORNER_FACELET[i];
    const key = sortedKey(facelets[a] + facelets[b] + facelets[d]);
    const cubie = CORNER_BY_COLOURS.get(key);
    if (cubie === undefined) return null;
    c.cp[i] = cubie;
    // The twist is where the cubie's U/D colour sits in this corner's
    // facelet triple (0 = on the U/D facelet).
    const ud = CORNER_COLOUR[cubie][0];
    c.co[i] = facelets[a] === ud ? 0 : facelets[b] === ud ? 1 : 2;
  }
  for (let i = 0; i < 12; i++) {
    const [a, b] = EDGE_FACELET[i];
    const key = sortedKey(facelets[a] + facelets[b]);
    const cubie = EDGE_BY_COLOURS.get(key);
    if (cubie === undefined) return null;
    c.ep[i] = cubie;
    c.eo[i] = facelets[a] === EDGE_COLOUR[cubie][0] ? 0 : 1;
  }
  // Reachability: corner twist sums to 0 mod 3, edge flip sums to 0 mod 2,
  // and the corner and edge permutations have equal parity.
  let twistSum = 0;
  for (let i = 0; i < 8; i++) twistSum += c.co[i];
  if (twistSum % 3 !== 0) return null;
  let flipSum = 0;
  for (let i = 0; i < 12; i++) flipSum += c.eo[i];
  if (flipSum % 2 !== 0) return null;
  const parity = (p: number[]): number => {
    let s = 0;
    for (let i = 1; i < p.length; i++) for (let j = 0; j < i; j++) if (p[j] > p[i]) s++;
    return s % 2;
  };
  if (parity(c.cp) !== parity(c.ep)) return null;
  return c;
}

/** The facelet string of a cubie state (the inverse of faceletsToCubie). */
function cubieToFacelets(c: Cubie): string {
  const out = new Array<string>(54);
  for (let f = 0; f < 6; f++) out[9 * f + 4] = FACES[f];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) {
      out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOUR[c.cp[i]][n];
    }
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) {
      out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOUR[c.ep[i]][n];
    }
  }
  return out.join('');
}

// ------------------------------------------------------------------ turns

// One clockwise quarter turn of each face, as cubie deltas: after the turn,
// the cubie at position i came from position CP[face][i], and its
// orientation grew by CO[face][i] (corners, mod 3) or EO[face][i] (edges,
// mod 2). Derived from the cube's geometry: a face turn cycles four
// corners and four edges around the face, and twists the corners / flips
// the edges it moves off the U/D axis (R, L, F, B) as Kociemba's model
// defines it.
const CP = [
  [3, 0, 1, 2, 4, 5, 6, 7], // U: UBR URF UFL ULB
  [4, 1, 2, 0, 7, 5, 6, 3], // R: DFR UFL ULB URF DRB DLF DBL UBR
  [1, 5, 2, 3, 0, 4, 6, 7], // F: UFL DLF ULB UBR URF DFR DBL DRB
  [0, 1, 2, 3, 5, 6, 7, 4], // D: URF UFL ULB UBR DLF DBL DRB DFR
  [0, 2, 6, 3, 4, 1, 5, 7], // L: URF ULB DBL UBR DFR UFL DLF DRB
  [0, 1, 3, 7, 4, 5, 2, 6], // B: URF UFL UBR DRB DFR DLF ULB DBL
];
const CO = [
  [0, 0, 0, 0, 0, 0, 0, 0], // U: no twist
  [2, 0, 0, 1, 1, 0, 0, 2], // R
  [1, 2, 0, 0, 2, 1, 0, 0], // F
  [0, 0, 0, 0, 0, 0, 0, 0], // D: no twist
  [0, 1, 2, 0, 0, 2, 1, 0], // L
  [0, 0, 1, 2, 0, 0, 2, 1], // B
];
const EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], // U: UB UR UF UL
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], // R: FR UF UL UB BR DF DL DB DR FL BL UR
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], // F: UR FL UL UB DR FR DL DB UF DF BL BR
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], // D: UR UF UL UB DF DL DB DR
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], // L: UR UF BL UB DR DF FL DB FR UL DL BR
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], // B: UR UF UL BR DR DF DL BL FR FL UB DB
];
const EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // U: no flip
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // R: no flip
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0], // F: UF DF FR FL flip
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // D: no flip
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0], // L: no flip
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1], // B: UB DB BL BR flip
];

/** Apply one clockwise quarter turn of `face` to the cubie state, in place. */
function quarterTurn(c: Cubie, face: number): void {
  const cp = c.cp, co = c.co, ep = c.ep, eo = c.eo;
  const ncp = new Array<number>(8);
  const nco = new Array<number>(8);
  const nep = new Array<number>(12);
  const neo = new Array<number>(12);
  for (let i = 0; i < 8; i++) {
    ncp[i] = cp[CP[face][i]];
    nco[i] = (co[CP[face][i]] + CO[face][i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    nep[i] = ep[EP[face][i]];
    neo[i] = (eo[EP[face][i]] + EO[face][i]) % 2;
  }
  c.cp = ncp; c.co = nco; c.ep = nep; c.eo = neo;
}

/** Apply move number `m` (face * 3 + power) to the cubie state, in place. */
function applyMove(c: Cubie, m: number): void {
  const face = FACE_OF_MOVE(m);
  const times = (m % 3) + 1;
  for (let k = 0; k < times; k++) quarterTurn(c, face);
}

function isSolved(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// ------------------------------------------------------------------ coordinates
//
// Two-phase coordinates, all read off a cubie state:
//   twist  corner orientation, base-3 digits of co[0..6]      (2187)
//   flip   edge orientation, base-2 digits of eo[0..10]        (2048)
//   slice  which 4 of the 12 edge slots hold the middle-slice
//          edges FR FL BL BR, as a combination index           (495)
//   sliceP the order of those 4 slice edges in their slots    (24)
//   corn6  which 6 of the 8 corner slots hold corners URF..DLF
//          and their order, combo * 720 + Lehmer code          (20160)
//   edge6  which 6 of the (8 non-slice) edge slots hold edges
//          UR..DF and their order, combo * 720 + Lehmer code   (20160)
//   parity corner permutation parity                           (2)
//
// A combination index ranks a sorted list of k positions p0<..<pk-1 as
// C(p0,1)+C(p1,2)+...+C(pk-1,k); a Lehmer code ranks a permutation by, at
// each position, how many smaller unused values remain.

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040];

function choose(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  if (k > n - k) k = n - k;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}

/** Combination index of sorted positions `pos` (k of them). */
function comboIndex(pos: number[]): number {
  let idx = 0;
  for (let i = 0; i < pos.length; i++) idx += choose(pos[i], i + 1);
  return idx;
}

/** Sorted positions (k of them, all < 12) with the given combination index. */
function comboFromIndex(idx: number, k: number): number[] {
  const pos = new Array<number>(k);
  let rem = idx;
  for (let i = k; i >= 1; i--) {
    let p = i - 1;
    while (choose(p + 1, i) <= rem) p++;
    pos[i - 1] = p;
    rem -= choose(p, i);
  }
  return pos;
}

/** Lehmer code of `values`, a permutation of 0..k-1. */
function permIndex(values: number[]): number {
  let idx = 0;
  const k = values.length;
  for (let i = 0; i < k; i++) {
    let smaller = 0;
    for (let j = i + 1; j < k; j++) if (values[j] < values[i]) smaller++;
    idx += smaller * FACT[k - 1 - i];
  }
  return idx;
}

/** The permutation of 0..k-1 with the given Lehmer code. */
function permFromIndex(idx: number, k: number): number[] {
  const pool = Array.from({ length: k }, (_, i) => i);
  const out = new Array<number>(k);
  let rem = idx;
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const q = (rem / f) | 0;
    rem -= q * f;
    out[i] = pool.splice(q, 1)[0];
  }
  return out;
}

// --- reading coordinates off a cubie state ---

function twistOf(c: Cubie): number {
  let v = 0;
  for (let i = 0; i < 7; i++) v = 3 * v + c.co[i];
  return v;
}

function flipOf(c: Cubie): number {
  let v = 0;
  for (let i = 0; i < 11; i++) v = 2 * v + c.eo[i];
  return v;
}

/** Slots holding the middle-slice edges (ep 8..11), in increasing order. */
function sliceSlots(c: Cubie): number[] {
  const slots: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) slots.push(i);
  return slots;
}

function sliceOf(c: Cubie): number {
  return comboIndex(sliceSlots(c));
}

/** Order of the slice edges in their slots, as a Lehmer code (0..23). */
function slicePermOf(c: Cubie): number {
  const vals: number[] = [];
  for (let i = 0; i < 12; i++) if (c.ep[i] >= 8) vals.push(c.ep[i] - 8);
  return permIndex(vals);
}

/** Slots holding corners 0..5, and their order. */
function corn6Of(c: Cubie): number {
  const slots: number[] = [];
  const vals: number[] = [];
  for (let i = 0; i < 8; i++) {
    if (c.cp[i] <= 5) { slots.push(i); vals.push(c.cp[i]); }
  }
  return comboIndex(slots) * 720 + permIndex(vals);
}

/** Slots holding edges 0..5, and their order. In phase 2 all six sit in
 * slots 0..7, so the combination part stays under C(8,6) = 28 and the
 * whole index under 20160. */
function edge6Of(c: Cubie): number {
  const slots: number[] = [];
  const vals: number[] = [];
  for (let i = 0; i < 12; i++) {
    if (c.ep[i] <= 5) { slots.push(i); vals.push(c.ep[i]); }
  }
  return comboIndex(slots) * 720 + permIndex(vals);
}

function parityOf(c: Cubie): number {
  let s = 0;
  for (let i = 1; i < 8; i++) for (let j = 0; j < i; j++) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// --- building representative cubie states from a coordinate value ---

function twistState(idx: number): Cubie {
  const c = solvedCubie();
  let rem = idx;
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = rem % 3;
    sum += c.co[i];
    rem = (rem / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}

function flipState(idx: number): Cubie {
  const c = solvedCubie();
  let rem = idx;
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = rem % 2;
    sum += c.eo[i];
    rem = (rem / 2) | 0;
  }
  c.eo[11] = sum % 2;
  return c;
}

/** A state whose slice edges sit on `slots` (in order), other edges in
 * order on the remaining slots. */
function sliceState(slots: number[]): Cubie {
  const c = solvedCubie();
  const rest: number[] = [];
  for (let i = 0; i < 12; i++) if (!slots.includes(i)) rest.push(i);
  const sliceEdges = [8, 9, 10, 11];
  const otherEdges = [0, 1, 2, 3, 4, 5, 6, 7];
  for (let i = 0; i < 4; i++) c.ep[slots[i]] = sliceEdges[i];
  for (let i = 0; i < 8; i++) c.ep[rest[i]] = otherEdges[i];
  return c;
}

/** A state whose slice edges sit on the solved slice slots (8..11) in the
 * order given by the Lehmer code `perm`. */
function slicePermState(perm: number): Cubie {
  const order = permFromIndex(perm, 4);
  const c = solvedCubie();
  for (let i = 0; i < 4; i++) c.ep[8 + i] = 8 + order[i];
  return c;
}

function corn6State(idx: number): Cubie {
  const c = solvedCubie();
  const combo = (idx / 720) | 0;
  const order = permFromIndex(idx % 720, 6);
  const slots = comboFromIndex(combo, 6);
  const rest: number[] = [];
  for (let i = 0; i < 8; i++) if (!slots.includes(i)) rest.push(i);
  for (let i = 0; i < 6; i++) c.cp[slots[i]] = order[i];
  c.cp[rest[0]] = 6;
  c.cp[rest[1]] = 7;
  return c;
}

function edge6State(idx: number): Cubie {
  const c = solvedCubie();
  const combo = (idx / 720) | 0;
  const order = permFromIndex(idx % 720, 6);
  const slots = comboFromIndex(combo, 6);
  const rest: number[] = [];
  for (let i = 0; i < 8; i++) if (!slots.includes(i)) rest.push(i);
  for (let i = 0; i < 6; i++) c.ep[slots[i]] = order[i];
  c.ep[rest[0]] = 6;
  c.ep[rest[1]] = 7;
  return c;
}

// ------------------------------------------------------------------ move tables

// A move table maps (coordinate, move) to the coordinate after the move:
// table[coord * 18 + move]. Built by taking a representative state for the
// coordinate, turning one face three times (quarter, half, counter) and
// reading the coordinate back after each turn.
type CoordRead = (c: Cubie) => number;
type CoordState = (idx: number) => Cubie;

function buildMoveTable(size: number, read: CoordRead, make: CoordState): Int32Array {
  const table = new Int32Array(size * 18);
  for (let i = 0; i < size; i++) {
    const c = make(i);
    for (let face = 0; face < 6; face++) {
      for (let power = 0; power < 3; power++) {
        quarterTurn(c, face);
        table[i * 18 + face * 3 + power] = read(c);
      }
      quarterTurn(c, face); // one more turn restores the representative
    }
  }
  return table;
}

const N_TWIST = 2187;
const N_FLIP = 2048;
const N_SLICE = 495;
const N_SLICEP = 24;
const N_CORN6 = 20160;
const N_EDGE6 = 20160;

// ------------------------------------------------------------------ pruning tables

// A pruning table maps a pair of coordinates to the fewest moves that solve
// both at once, found by breadth-first search from the solved pair. 255
// means unreachable (never happens for the pairs used here).
function buildPruningTable(size: number, moves: number[], next: (i: number, m: number) => number, root: number): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  table[root] = 0;
  let done = 1;
  for (let depth = 0; done < size; depth++) {
    for (let i = 0; i < size; i++) {
      if (table[i] !== depth) continue;
      for (const m of moves) {
        const j = next(i, m);
        if (table[j] === 255) {
          table[j] = depth + 1;
          done++;
        }
      }
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
// Phase 2's moves: quarter and half turns of U and D, half turns of the rest.
const PHASE2_MOVES = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  slice: Int32Array;
  sliceP: Int32Array;
  corn6: Int32Array;
  edge6: Int32Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  cornSliceParity: Uint8Array;
  edgeSliceParity: Uint8Array;
}

function buildTables(): Tables {
  const twist = buildMoveTable(N_TWIST, twistOf, twistState);
  const flip = buildMoveTable(N_FLIP, flipOf, flipState);
  const slice = buildMoveTable(N_SLICE, sliceOf, (i) => sliceState(comboFromIndex(i, 4)));
  const sliceP = buildMoveTable(N_SLICEP, slicePermOf, slicePermState);
  const corn6 = buildMoveTable(N_CORN6, corn6Of, corn6State);
  const edge6 = buildMoveTable(N_EDGE6, edge6Of, edge6State);

  // The solved slice combo is the largest one (edges on slots 8..11), so the
  // solved pair sits at index (N_SLICE - 1) * N_TWIST, not at 0.
  const SOLVED_SLICE = N_SLICE - 1;
  const sliceTwist = buildPruningTable(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const t = i % N_TWIST;
    const s = (i / N_TWIST) | 0;
    return slice[s * 18 + m] * N_TWIST + twist[t * 18 + m];
  }, SOLVED_SLICE * N_TWIST);
  const sliceFlip = buildPruningTable(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const f = i % N_FLIP;
    const s = (i / N_FLIP) | 0;
    return slice[s * 18 + m] * N_FLIP + flip[f * 18 + m];
  }, SOLVED_SLICE * N_FLIP);
  // Phase 2's table is indexed (corn6 * 24 + sliceP) * 2 + parity.
  const cornSliceParity = buildPruningTable(N_SLICEP * N_CORN6 * 2, PHASE2_MOVES, (i, m) => {
    const parity = i % 2;
    const sp = ((i / 2) | 0) % N_SLICEP;
    const c = (i / 2 / N_SLICEP) | 0;
    const np = (m % 3) === 1 ? parity : parity ^ 1;
    return (corn6[c * 18 + m] * N_SLICEP + sliceP[sp * 18 + m]) * 2 + np;
  }, 0);
  const edgeSliceParity = buildPruningTable(N_SLICEP * N_EDGE6 * 2, PHASE2_MOVES, (i, m) => {
    const parity = i % 2;
    const sp = ((i / 2) | 0) % N_SLICEP;
    const e = (i / 2 / N_SLICEP) | 0;
    const np = (m % 3) === 1 ? parity : parity ^ 1;
    return (edge6[e * 18 + m] * N_SLICEP + sliceP[sp * 18 + m]) * 2 + np;
  }, 0);
  return { twist, flip, slice, sliceP, corn6, edge6, sliceTwist, sliceFlip, cornSliceParity, edgeSliceParity };
}

// ------------------------------------------------------------------ search

// After a move of face f, the next move may not repeat f, and of a pair of
// opposite faces only the first may follow the second (U then D is the same
// set as D then U, so only one order is tried). lastFace 6 means "no move
// yet". The lists below are built once, in face order, powers 0, 1, 2.
function movesAfter(lastFace: number, phase2: boolean): number[] {
  const pool = phase2 ? PHASE2_MOVES : ALL_MOVES;
  const out: number[] = [];
  for (const m of pool) {
    const f = FACE_OF_MOVE(m);
    if (lastFace !== 6 && (f === lastFace || f === lastFace - 3)) continue;
    out.push(m);
  }
  return out;
}

const NEXT1: number[][] = Array.from({ length: 7 }, (_, last) => movesAfter(last, false));
const NEXT2: number[][] = Array.from({ length: 7 }, (_, last) => movesAfter(last, true));

/** A phase-2 move (a move of the subgroup <U, D, R2, F2, L2, B2>). */
function isPhase2Move(m: number): boolean {
  const f = FACE_OF_MOVE(m);
  if (f === 0 || f === 3) return true;
  return (m % 3) === 1;
}

interface SearchResult {
  moves: number[] | null;
  nodes: number;
}

/**
 * The shortest solution of `cube` within `maxLen` moves the search finds
 * before its node budget runs out. With `first`, it stops at the first
 * solution (the fastest way to a guaranteed answer); otherwise it keeps
 * looking for shorter ones until the budget is spent. Deterministic: the
 * budget counts search nodes, never the clock.
 */
function solveCube(cube: Cubie, tables: Tables, maxLen: number, nodeCap: number, first: boolean): SearchResult {
  const twist0 = twistOf(cube);
  const flip0 = flipOf(cube);
  const slice0 = sliceOf(cube);
  const path = new Int8Array(40);
  let best: number[] | null = null;
  let bestLen = maxLen + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (twist: number, flip: number, slice: number): number =>
    Math.max(tables.sliceTwist[slice * N_TWIST + twist], tables.sliceFlip[slice * N_FLIP + flip]);
  const dist2 = (corn6: number, edge6: number, sliceP: number, parity: number): number =>
    Math.max(
      tables.cornSliceParity[(corn6 * N_SLICEP + sliceP) * 2 + parity],
      tables.edgeSliceParity[(edge6 * N_SLICEP + sliceP) * 2 + parity],
    );

  function phase2(depth: number, togo: number, corn6: number, edge6: number, sliceP: number, parity: number, lastFace: number): boolean {
    if (++spent > nodeCap) { stop = true; return false; }
    if (togo === 0) return dist2(corn6, edge6, sliceP, parity) === 0;
    if (dist2(corn6, edge6, sliceP, parity) > togo) return false;
    for (const m of NEXT2[lastFace]) {
      path[depth] = m;
      const np = (m % 3) === 1 ? parity : parity ^ 1;
      if (phase2(
        depth + 1, togo - 1,
        tables.corn6[corn6 * 18 + m], tables.edge6[edge6 * 18 + m],
        tables.sliceP[sliceP * 18 + m], np, FACE_OF_MOVE(m),
      )) return true;
      if (stop) return false;
    }
    return false;
  }

  function tryPhase2(d1: number): void {
    // Replay the phase-1 path on a copy and read the phase-2 coordinates.
    const c = cloneCubie(cube);
    for (let i = 0; i < d1; i++) applyMove(c, path[i]);
    const corn6 = corn6Of(c);
    const edge6 = edge6Of(c);
    const sliceP = slicePermOf(c);
    const parity = parityOf(c);
    const lastFace = d1 === 0 ? 6 : FACE_OF_MOVE(path[d1 - 1]);
    const min2 = dist2(corn6, edge6, sliceP, parity);
    for (let d2 = min2; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, corn6, edge6, sliceP, parity, lastFace)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(depth: number, togo: number, twist: number, flip: number, slice: number, lastFace: number): void {
    if (++spent > nodeCap) { stop = true; return; }
    if (togo === 0) {
      // A phase-1 solution that ends in a phase-2 move is the same solution
      // with a shorter phase 1, so it is only tried when it does not.
      if (dist1(twist, flip, slice) === 0 && (depth === 0 || !isPhase2Move(path[depth - 1]))) tryPhase2(depth);
      return;
    }
    if (dist1(twist, flip, slice) > togo) return;
    for (const m of NEXT1[lastFace]) {
      path[depth] = m;
      phase1(
        depth + 1, togo - 1,
        tables.twist[twist * 18 + m], tables.flip[flip * 18 + m],
        tables.slice[slice * 18 + m], FACE_OF_MOVE(m),
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, twist0, flip0, slice0, 6);
  }
  return { moves: best, nodes: Math.min(spent, nodeCap) };
}

/** The inverse of a cubie state: the cube that undoes it. */
function inverseCubie(c: Cubie): Cubie {
  const inv = solvedCubie();
  for (let i = 0; i < 8; i++) {
    inv.cp[c.cp[i]] = i;
    inv.co[c.cp[i]] = (3 - c.co[i]) % 3;
  }
  for (let i = 0; i < 12; i++) {
    inv.ep[c.ep[i]] = i;
    inv.eo[c.ep[i]] = c.eo[i];
  }
  return inv;
}

/** Invert a move sequence: reverse it and invert each move. */
function invertMoves(moves: number[]): number[] {
  return moves.slice().reverse().map((m) => {
    const face = FACE_OF_MOVE(m);
    const power = m % 3;
    return face * 3 + (power === 1 ? 1 : 2 - power);
  });
}

// ------------------------------------------------------------------ policy

// Node budgets. The search counts nodes, never the clock, so the same cubes
// always give the same answers; the budgets below are sized from local
// measurements so the whole set finishes far inside 60 s on one CPU.
// (Measured on this machine: about 22 million search nodes a second, and
// the practice set's ten cubes take roughly 250-300 million nodes in all.)
const FIRST_PASS_CAP = 60_000_000; // per cube, for the guaranteed solution
const INVERSE_CAP = 15_000_000; // per cube, for the inverse-cube attempt
const IMPROVE_ATTEMPT_CAP = 15_000_000; // per shortening attempt
const IMPROVE_TOTAL_BUDGET = 120_000_000; // shared across the whole set

/** A guaranteed solution for one cube: at most 20 moves if the search
 * reaches one in budget, else 22, else 24 (a 16-18-move scramble always
 * solves in 20, so the fallbacks are belt and braces). */
function firstSolution(cube: Cubie, tables: Tables): number[] {
  for (const len of [20, 22, 24]) {
    const r = solveCube(cube, tables, len, FIRST_PASS_CAP, true);
    if (r.moves !== null) return r.moves;
  }
  return []; // unreachable in practice; an empty answer at least parses
}

// ------------------------------------------------------------------ driver

const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

const tables = buildTables();
const ids = readdirSync(INPUT_DIR).sort();
const cubes: { id: string; cube: Cubie }[] = [];
for (const id of ids) {
  const facelets = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  const cube = faceletsToCubie(facelets);
  if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
  cubes.push({ id, cube });
}

// Pass A: a first solution for every cube, then the inverse cube's solution
// where it comes out shorter (the same scramble solved backwards often
// comes out a move shorter, for one more first-solution search).
const best: number[][] = cubes.map(({ cube }) => firstSolution(cube, tables));
for (let i = 0; i < cubes.length; i++) {
  const r = solveCube(inverseCubie(cubes[i].cube), tables, 20, INVERSE_CAP, true);
  if (r.moves !== null) {
    const back = invertMoves(r.moves);
    if (back.length < best[i].length) best[i] = back;
  }
}

// Pass B: shorten, one move at a time, while the shared budget lasts. Each
// round picks the longest current solution (ties go to the lowest index);
// a cube whose shortening attempt fails is not tried again. Every decision
// here depends only on node counts and solution lengths, never the clock,
// so the run stays deterministic.
let budget = IMPROVE_TOTAL_BUDGET;
const stuck = new Set<number>();
while (budget > 0) {
  let pick = -1;
  for (let i = 0; i < best.length; i++) {
    if (stuck.has(i) || best[i].length <= 14) continue;
    if (pick === -1 || best[i].length > best[pick].length) pick = i;
  }
  if (pick === -1) break;
  const cap = Math.min(IMPROVE_ATTEMPT_CAP, budget);
  const r = solveCube(cubes[pick].cube, tables, best[pick].length - 1, cap, true);
  budget -= r.nodes;
  if (r.moves !== null && r.moves.length < best[pick].length) {
    best[pick] = r.moves;
  } else {
    stuck.add(pick);
  }
}

for (let i = 0; i < cubes.length; i++) {
  const moves = best[i];
  // A last safety net: verify the answer solves the cube before writing it.
  const check = cloneCubie(cubes[i].cube);
  for (const m of moves) applyMove(check, m);
  if (!isSolved(check)) throw new Error(`${cubes[i].id}: solution does not solve the cube`);
  mkdirSync(join(OUTPUT_DIR, cubes[i].id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, cubes[i].id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
