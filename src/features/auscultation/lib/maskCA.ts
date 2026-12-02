import type { Grid, Rule } from '../../../shared/types';

/**
 * 听诊引擎专用的位掩码 CA 内核。
 *
 * 与 src/features/grid/lib/evolve.ts 的逐格语义完全一致（同样的 B/S 表与
 * wrap/wall 边界），只是把 N×N 网格压成一个大整数掩码以便批量枚举前驱。
 * N ≤ 6 时最多 36 格，游标（候选编号）仍是安全整数。
 */

export function gridToMask(grid: ArrayLike<number>): bigint {
  let mask = 0n;
  for (let i = 0; i < grid.length; i++) if (grid[i]) mask |= 1n << BigInt(i);
  return mask;
}

export function maskToGrid(mask: bigint, size: number): Grid {
  const grid: Grid = new Array<number>(size * size).fill(0);
  for (let i = 0; i < grid.length; i++) {
    if ((mask >> BigInt(i)) & 1n) grid[i] = 1;
  }
  return grid;
}

export function popcountMask(mask: bigint): number {
  let count = 0;
  let value = mask;
  while (value) {
    value &= value - 1n;
    count++;
  }
  return count;
}

/** 组合键位移：状态掩码位数不超过 36，40 位绰绰有余。 */
export const PAIR_SHIFT = 40n;
export const PAIR_MASK = (1n << PAIR_SHIFT) - 1n;
/** 分区投影是压缩后的小掩码（每分区至多 ~18 格）。 */
export const PROJ_SHIFT = 20n;
export const PROJ_MASK = (1n << PROJ_SHIFT) - 1n;

export function pairKey(early: bigint, late: bigint): bigint {
  return (early << PAIR_SHIFT) | (late & PAIR_MASK);
}
export function pairKeyParts(key: bigint): { early: bigint; late: bigint } {
  return { early: key >> PAIR_SHIFT, late: key & PAIR_MASK };
}
export function projPairKey(early: bigint, late: bigint): bigint {
  return (early << PROJ_SHIFT) | (late & PROJ_MASK);
}
export function projPairKeyParts(key: bigint): { early: bigint; late: bigint } {
  return { early: key >> PROJ_SHIFT, late: key & PROJ_MASK };
}

export interface MaskCA {
  size: number;
  cells: number;
  rule: Rule;
  /** 每个格子的 8 邻居位掩码（不含自身，已按边界处理）。 */
  neighbors: bigint[];
  transition(mask: bigint): bigint;
  /** 只计算某个输出格的下一状态（分区局部枚举用）。 */
  cellNext(index: number, mask: bigint): number;
}

export function createMaskCA(size: number, rule: Rule): MaskCA {
  const cells = size * size;
  const neighbors: bigint[] = new Array<bigint>(cells).fill(0n);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const index = y * size + x;
      let mask = 0n;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          if (dx === 0 && dy === 0) continue;
          let nx = x + dx;
          let ny = y + dy;
          if (rule.boundary === 'wrap') {
            nx = (nx + size) % size;
            ny = (ny + size) % size;
          }
          if (nx >= 0 && nx < size && ny >= 0 && ny < size) {
            mask |= 1n << BigInt(ny * size + nx);
          }
        }
      }
      neighbors[index] = mask;
    }
  }
  const birth = new Set(rule.birth);
  const survive = new Set(rule.survive);
  function cellNext(index: number, mask: bigint): number {
    const count = popcountMask(mask & neighbors[index]);
    const alive = ((mask >> BigInt(index)) & 1n) === 1n;
    return (alive ? survive : birth).has(count) ? 1 : 0;
  }
  function transition(mask: bigint): bigint {
    let next = 0n;
    for (let i = 0; i < cells; i++) {
      if (cellNext(i, mask)) next |= 1n << BigInt(i);
    }
    return next;
  }
  return { size, cells, rule, neighbors, transition, cellNext };
}

/** 组合数 C(n, k)，返回 Number（本功能 n ≤ 36，结果在安全整数内）。 */
export function binomial(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  const kk = Math.min(k, n - k);
  let value = 1n;
  for (let i = 1; i <= kk; i++) value = (value * BigInt(n - kk + i)) / BigInt(i);
  return Number(value);
}

/** 某活格数区间内的全部掩码数量（初始代范围的保证上界基数）。 */
export function populationUniverseCount(cells: number, lo: number, hi: number): number {
  const low = Math.max(0, lo);
  const high = Math.min(cells, hi);
  let total = 0;
  for (let p = low; p <= high; p++) total += binomial(cells, p);
  return total;
}

/** 确定性伪随机数（mulberry32），抽样可复现。 */
export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 生成恰好含 population 个活格的随机掩码（均匀抽取 p 元子集）。 */
export function randomMaskWithPopulation(cells: number, population: number, rng: () => number): bigint {
  const positions = Array.from({ length: cells }, (_, i) => i);
  for (let i = cells - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [positions[i], positions[j]] = [positions[j], positions[i]];
  }
  let mask = 0n;
  for (let i = 0; i < population; i++) mask |= 1n << BigInt(positions[i]);
  return mask;
}
