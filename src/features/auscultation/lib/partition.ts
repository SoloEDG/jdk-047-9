import type { Rule } from '../../../shared/types';
import { createMaskCA, popcountMask } from './maskCA';
import type { BoundaryAssociation, BoundaryHistogramRow } from '../model/types';

/**
 * 两分区共享边界的精确收缩分析。
 *
 * 把 N×N 窗沿一条缝分成 A/B 两个分区，各自只约束本分区拥有的输出格。
 * 每个输出格的下一状态只依赖其 3×3 邻域，因此：
 *   - 分区 A 的局部变量域 U_A = A 拥有输出格及其全部邻居；
 *   - 分区 B 同理 U_B；
 *   - 共有边界 Bnd = U_A ∩ U_B（按真实邻居掩码求交，wrap 接缝也自动计入）。
 *
 * 给定边界赋值 b 后两侧内部变量独立，所以全局单步前驱数为
 *   C = Σ_b n_A(b) · n_B(b)
 * 而朴素相乘 NA·NB = (Σ_b n_A(b))(Σ_b n_B(b)) 允许两侧采用不同的 b，
 * 会拼出跨边界互不相容、网格上根本不存在的“初态”。
 */

export type SeamAxis = 'vertical' | 'horizontal';

interface CellConstraint {
  outGlobal: number;
  centerLocal: number;
  neighborLocalMask: bigint;
  expected: number;
}

export class StripEnumeration {
  readonly axis: SeamAxis;
  readonly side: 'A' | 'B';
  readonly label: string;
  readonly size: number;
  readonly rule: Rule;
  readonly targetMask: bigint;
  /** 本侧变量域（全局格下标升序）。 */
  readonly universeGlobal: number[];
  readonly globalToLocal = new Map<number, number>();
  readonly constraints: CellConstraint[] = [];
  /** 共享边界格（全局下标升序，两侧共用同一顺序）。 */
  readonly boundaryGlobal: number[];
  /** boundary 紧凑键 -> 满足本侧约束的局部赋值数 n_s(b)。 */
  readonly counts = new Map<bigint, number>();
  cursor = 0;
  readonly total: number;
  solutions = 0;
  done = false;

  constructor(params: {
    axis: SeamAxis;
    side: 'A' | 'B';
    label: string;
    size: number;
    rule: Rule;
    targetMask: bigint;
    cut: number;
    boundaryGlobal: number[];
    ca: ReturnType<typeof createMaskCA>;
  }) {
    const { axis, side, label, size, rule, targetMask, cut, boundaryGlobal, ca } = params;
    this.axis = axis;
    this.side = side;
    this.label = label;
    this.size = size;
    this.rule = rule;
    this.targetMask = targetMask;
    this.boundaryGlobal = boundaryGlobal;

    const lineOf = (x: number, y: number) => (axis === 'vertical' ? x : y);
    const indexOf = (x: number, y: number) => y * size + x;
    const owned: number[] = [];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const line = lineOf(x, y);
        const isA = line < cut;
        if ((side === 'A' && isA) || (side === 'B' && !isA)) owned.push(indexOf(x, y));
      }
    }
    const universe = new Set<number>();
    for (const outGlobal of owned) {
      universe.add(outGlobal);
      let neighbors = ca.neighbors[outGlobal];
      while (neighbors) {
        const bit = neighbors & -neighbors;
        const globalIndex = bit.toString(2).length - 1;
        universe.add(globalIndex);
        neighbors &= neighbors - 1n;
      }
    }
    this.universeGlobal = [...universe].sort((a, b) => a - b);
    this.universeGlobal.forEach((globalIndex, local) => this.globalToLocal.set(globalIndex, local));
    this.total = 2 ** this.universeGlobal.length;

    for (const outGlobal of owned) {
      let neighborLocalMask = 0n;
      let neighbors = ca.neighbors[outGlobal];
      while (neighbors) {
        const bit = neighbors & -neighbors;
        const globalIndex = bit.toString(2).length - 1;
        const local = this.globalToLocal.get(globalIndex);
        if (local === undefined) throw new Error('分区邻居不在变量域内');
        neighborLocalMask |= 1n << BigInt(local);
        neighbors &= neighbors - 1n;
      }
      const centerLocal = this.globalToLocal.get(outGlobal);
      if (centerLocal === undefined) throw new Error('输出格不在变量域内');
      this.constraints.push({
        outGlobal,
        centerLocal,
        neighborLocalMask,
        expected: Number((targetMask >> BigInt(outGlobal)) & 1n),
      });
    }
  }

  /** 枚举至多 budget 个变量赋值，返回实际处理数。 */
  chunk(budget: number, shouldCancel?: () => boolean): number {
    const end = Math.min(this.total, this.cursor + Math.max(0, budget));
    let processed = 0;
    while (this.cursor < end) {
      if (shouldCancel?.()) break;
      const assignment = BigInt(this.cursor);
      this.cursor++;
      processed++;
      if (!this.matches(assignment)) continue;
      this.solutions++;
      let key = 0n;
      for (let i = 0; i < this.boundaryGlobal.length; i++) {
        const globalIndex = this.boundaryGlobal[i];
        const local = this.globalToLocal.get(globalIndex);
        if (local === undefined) continue;
        if ((assignment >> BigInt(local)) & 1n) key |= 1n << BigInt(i);
      }
      this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    }
    if (this.cursor >= this.total) this.done = true;
    return processed;
  }

  private matches(assignment: bigint): boolean {
    for (const constraint of this.constraints) {
      const count = popcountMask(assignment & constraint.neighborLocalMask);
      const alive = ((assignment >> BigInt(constraint.centerLocal)) & 1n) === 1n;
      const next = (alive ? this.rule.survive : this.rule.birth).includes(count) ? 1 : 0;
      if (next !== constraint.expected) return false;
    }
    return true;
  }

  /** 当前已扫描前缀给出的保证区间 [LB, UB]。 */
  bounds(): { low: number; high: number } {
    return { low: this.solutions, high: this.solutions + (this.total - this.cursor) };
  }
}

export class SeamAnalysis {
  readonly axis: SeamAxis;
  readonly cut: number;
  readonly size: number;
  readonly boundaryGlobal: number[];
  readonly sideA: StripEnumeration;
  readonly sideB: StripEnumeration;

  constructor(params: { axis: SeamAxis; cut: number; size: number; rule: Rule; targetMask: bigint }) {
    const { axis, cut, size, rule, targetMask } = params;
    this.axis = axis;
    this.cut = cut;
    this.size = size;
    const ca = createMaskCA(size, rule);
    const lineOf = (x: number, y: number) => (axis === 'vertical' ? x : y);
    // 先求两侧变量域，再取交作为共有边界。
    const domains: Set<number>[] = [new Set(), new Set()];
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const index = y * size + x;
        const side = lineOf(x, y) < cut ? 0 : 1;
        domains[side].add(index);
        let neighbors = ca.neighbors[index];
        while (neighbors) {
          const bit = neighbors & -neighbors;
          domains[side].add(bit.toString(2).length - 1);
          neighbors &= neighbors - 1n;
        }
      }
    }
    this.boundaryGlobal = [...domains[0]].filter(i => domains[1].has(i)).sort((a, b) => a - b);
    const shared = { axis, cut, boundaryGlobal: this.boundaryGlobal, size, rule, targetMask, ca };
    this.sideA = new StripEnumeration({ ...shared, side: 'A', label: axis === 'vertical' ? '左分区' : '上分区' });
    this.sideB = new StripEnumeration({ ...shared, side: 'B', label: axis === 'vertical' ? '右分区' : '下分区' });
  }

  get complete(): boolean {
    return this.sideA.done && this.sideB.done;
  }

  chunk(budget: number, target: 'A' | 'B' | 'auto' = 'auto', shouldCancel?: () => boolean): { units: number; task: 'seamA' | 'seamB' } {
    if (target === 'A' || (target === 'auto' && !this.sideA.done)) {
      return { units: this.sideA.chunk(budget, shouldCancel), task: 'seamA' };
    }
    if (target === 'B' || (target === 'auto' && !this.sideB.done)) {
      return { units: this.sideB.chunk(budget, shouldCancel), task: 'seamB' };
    }
    return { units: 0, task: 'seamA' };
  }

  buildAssociation(): BoundaryAssociation {
    const a = this.sideA;
    const b = this.sideB;
    const na = a.solutions;
    const nb = b.solutions;
    const naiveProduct = na * nb;
    let contracted = 0;
    const rows: BoundaryHistogramRow[] = [];
    for (const [key, countA] of a.counts) {
      const countB = b.counts.get(key) ?? 0;
      const c = countA * countB;
      contracted += c;
      rows.push({ key: key.toString(2).padStart(this.boundaryGlobal.length, '0'), sideA: countA, sideB: countB, contracted: c });
    }
    rows.sort((r1, r2) => r2.contracted - r1.contracted);
    const complete = this.complete;
    const invented = complete ? naiveProduct - contracted : null;
    const inflation = complete && contracted > 0 ? naiveProduct / contracted : null;
    const incompatFraction = invented !== null && naiveProduct > 0 ? invented / naiveProduct : null;
    const associationBits = inflation !== null ? Math.log2(inflation) : null;
    return {
      seam: this.axis,
      cut: this.cut,
      boundaryCellCount: this.boundaryGlobal.length,
      boundaryConfigCount: 2 ** this.boundaryGlobal.length,
      sideNames: [a.label, b.label],
      sideTotals: [na, nb],
      sideComplete: [a.done, b.done],
      sideSearched: [a.cursor, b.cursor],
      sideTotal: [a.total, b.total],
      naiveProduct,
      contracted: complete ? contracted : null,
      invented,
      inflation,
      incompatFraction,
      associationBits,
      histogram: rows.slice(0, 8),
      complete,
    };
  }
}
