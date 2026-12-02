import { regionAt } from '../../../shared/grid';
import { projPairKeyParts } from './maskCA';

/**
 * 从“相邻代状态对”的计数表计算条件熵 H(早代 | 晚代)（bits）。
 *
 * pairCounts 的键由 pairKey(early, late) 编码，值 n_ab 是诱导出该状态对的
 * 合法初态条数（合法初态等概率，每条初态对应唯一一条确定性链）。
 *
 *   H(A|B) = -Σ_{a,b} (n_ab / N) log2(n_ab / n_b)
 */
export function conditionalEntropy(pairCounts: Map<bigint, number>, decode: (key: bigint) => { early: bigint; late: bigint }): number {
  const marginLate = new Map<bigint, number>();
  let total = 0;
  for (const [key, count] of pairCounts) {
    const { late } = decode(key);
    marginLate.set(late, (marginLate.get(late) ?? 0) + count);
    total += count;
  }
  if (total === 0) return 0;
  let entropy = 0;
  for (const [key, count] of pairCounts) {
    const { late } = decode(key);
    const lateCount = marginLate.get(late) ?? 0;
    if (lateCount <= 0) continue;
    const pJoint = count / total;
    const pCond = count / lateCount;
    entropy -= pJoint * Math.log2(pCond);
  }
  return entropy;
}

/** 四象限分区的单元格下标（与主网格 regionAt 的切分一致）。 */
export function partitionCells(size: number): number[][] {
  const groups: number[][] = [[], [], [], []];
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      groups[regionAt(x, y, size)].push(y * size + x);
    }
  }
  return groups;
}

export interface PartitionProjection {
  /** 全局单元格下标 → 压缩后的局部位号。 */
  localIndex: Map<number, number>;
  cells: number[];
}

export function buildPartitionProjections(size: number): PartitionProjection[] {
  return partitionCells(size).map(cells => {
    const localIndex = new Map<number, number>();
    cells.forEach((globalIndex, local) => localIndex.set(globalIndex, local));
    return { localIndex, cells };
  });
}

/** 把掩码中某个分区的格压缩到连续低位，得到分区状态掩码。 */
export function projectMask(projection: PartitionProjection, mask: bigint): bigint {
  let projected = 0n;
  for (const [globalIndex, local] of projection.localIndex) {
    if ((mask >> BigInt(globalIndex)) & 1n) projected |= 1n << BigInt(local);
  }
  return projected;
}

export function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

/** 把条件熵归一到 [0,1]（上界为该层状态空间位数）。 */
export function normalizeEntropy(entropy: number, maxBits: number): number {
  if (maxBits <= 0) return 0;
  return clamp01(entropy / maxBits);
}

/** 格式化计数：大数用千分位，避免科学计数法。 */
export function formatCount(value: number | null | undefined): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return Math.round(value).toLocaleString('zh-CN');
}

export function formatBits(value: number): string {
  if (!Number.isFinite(value)) return '—';
  return `${value.toFixed(3)} bit`;
}

/** 分区条件熵表的解码辅助（projPairKey 编码）。 */
export const decodeProjPair = projPairKeyParts;
