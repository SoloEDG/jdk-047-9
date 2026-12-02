import type {
  AuscultationBasis,
  BoundaryAssociation,
  CountEvidence,
  LossReport,
  LayerLoss,
  PredecessorExample,
} from '../model/types';
import {
  createMaskCA,
  maskToGrid,
  popcountMask,
  pairKey,
  pairKeyParts,
  projPairKey,
  populationUniverseCount,
  mulberry32,
  randomMaskWithPopulation,
} from './maskCA';
import {
  buildPartitionProjections,
  conditionalEntropy,
  projectMask,
  decodeProjPair,
  type PartitionProjection,
} from './entropy';
import { SeamAnalysis, type SeamAxis } from './partition';

const EXAMPLE_LIMIT = 30;

function nowIso(): string {
  return new Date().toISOString();
}

/**
 * 听诊计算引擎（框架无关，可在 Node 测试中直接驱动）。
 *
 * 三条证据通道彼此独立、互不冒充：
 *  1. 整链前缀扫描：逐一枚举初态掩码，跑满 D 代并校验各代活格范围与末态；
 *     扫完即精确计数 + 精确条件熵；未扫完给出保证区间与前缀经验熵。
 *  2. 分层抽样：在“初代活格范围”的等概率掩码宇宙中均匀抽样，给估计与区间，
 *     命中的具体前驱可核验，但抽样永远不是精确计数。
 *  3. 分区边界收缩：两个分区按共享边界相容相乘（见 partition.ts），
 *     支持分块预算与“先最不确定分区精算”。
 */
export class AuscultationAnalyzer {
  readonly basis: AuscultationBasis;
  readonly ca: ReturnType<typeof createMaskCA>;
  readonly targetMask: bigint;
  readonly projections: PartitionProjection[];
  readonly seamVertical: SeamAnalysis;
  readonly seamHorizontal: SeamAnalysis;

  // —— 通道 1：整链扫描 ——
  cursor = 0;
  readonly totalCandidates: number;
  legalCount = 0;
  scanDone = false;
  readonly pairMaps: Map<bigint, number>[];
  readonly partPairMaps: Map<bigint, number>[][];
  readonly popRangeUniverse: number;
  readonly examples: PredecessorExample[] = [];
  private readonly seenMasks = new Set<number>();

  // —— 通道 2：抽样 ——
  private rng: () => number;
  sampleSeed: number;
  sampleDraws = 0;
  sampleHits = 0;
  readonly samplePairMaps: Map<bigint, number>[];
  readonly samplePartPairMaps: Map<bigint, number>[][];

  constructor(basis: AuscultationBasis, sampleSeed = 20261202) {
    this.basis = basis;
    const n = basis.size;
    this.ca = createMaskCA(n, basis.rule);
    this.targetMask = basis.target.reduce((mask, value, i) => (value ? mask | (1n << BigInt(i)) : mask), 0n);
    this.projections = buildPartitionProjections(n);
    this.totalCandidates = 2 ** (n * n);
    this.popRangeUniverse = populationUniverseCount(n * n, basis.ranges[0]?.lo ?? 0, basis.ranges[0]?.hi ?? n * n);
    this.pairMaps = Array.from({ length: basis.depth }, () => new Map<bigint, number>());
    this.partPairMaps = this.projections.map(() => Array.from({ length: basis.depth }, () => new Map<bigint, number>()));
    this.samplePairMaps = Array.from({ length: basis.depth }, () => new Map<bigint, number>());
    this.samplePartPairMaps = this.projections.map(() => Array.from({ length: basis.depth }, () => new Map<bigint, number>()));
    this.sampleSeed = sampleSeed >>> 0;
    this.rng = mulberry32(this.sampleSeed);
    const cut = Math.floor(n / 2);
    this.seamVertical = new SeamAnalysis({ axis: 'vertical', cut, size: n, rule: basis.rule, targetMask: this.targetMask });
    this.seamHorizontal = new SeamAnalysis({ axis: 'horizontal', cut, size: n, rule: basis.rule, targetMask: this.targetMask });
  }

  get seam(): Record<SeamAxis, SeamAnalysis> {
    return { vertical: this.seamVertical, horizontal: this.seamHorizontal };
  }

  /** 评估一个初态掩码（编号即掩码本身），合法则累积全部统计。 */
  private evaluateChain(initial: bigint, provenance: PredecessorExample['provenance'], intoSampleMaps: boolean): boolean {
    const { depth, ranges, size } = this.basis;
    if (popcountMask(initial) < (ranges[0]?.lo ?? 0) || popcountMask(initial) > (ranges[0]?.hi ?? size * size)) return false;
    let current = initial;
    const layers: bigint[] = [initial];
    for (let j = 0; j < depth; j++) {
      current = this.ca.transition(current);
      layers.push(current);
      if (j < depth - 1) {
        const population = popcountMask(current);
        const range = ranges[j + 1];
        if (range && (population < range.lo || population > range.hi)) return false;
      }
    }
    if (current !== this.targetMask) return false;

    const pairMaps = intoSampleMaps ? this.samplePairMaps : this.pairMaps;
    const partMaps = intoSampleMaps ? this.samplePartPairMaps : this.partPairMaps;
    for (let j = 0; j < depth; j++) {
      const key = pairKey(layers[j], layers[j + 1]);
      pairMaps[j].set(key, (pairMaps[j].get(key) ?? 0) + 1);
      for (let p = 0; p < 4; p++) {
        const pa = projectMask(this.projections[p], layers[j]);
        const pb = projectMask(this.projections[p], layers[j + 1]);
        const pkey = projPairKey(pa, pb);
        partMaps[p][j].set(pkey, (partMaps[p][j].get(pkey) ?? 0) + 1);
      }
    }
    const maskNumber = Number(initial);
    if (!this.seenMasks.has(maskNumber) && this.examples.length < EXAMPLE_LIMIT) {
      this.seenMasks.add(maskNumber);
      this.examples.push({
        id: `pre-${this.examples.length + 1}-${maskNumber.toString(36)}`,
        initialGrid: maskToGrid(initial, size),
        chainGrids: layers.map(layer => maskToGrid(layer, size)),
        provenance,
        verified: false,
      });
    }
    return true;
  }

  /** 扫描一个预算微块，返回实际评估的候选数。 */
  scanChunk(units: number, shouldCancel?: () => boolean): number {
    const end = Math.min(this.totalCandidates, this.cursor + Math.max(0, units));
    let processed = 0;
    while (this.cursor < end) {
      if (shouldCancel?.()) break;
      const mask = BigInt(this.cursor);
      this.cursor += 1;
      processed++;
      if (this.evaluateChain(mask, 'scan', false)) this.legalCount++;
    }
    if (this.cursor >= this.totalCandidates) this.scanDone = true;
    return processed;
  }

  /** 分层等概率抽样一个微块（在初代活格范围内均匀抽掩码）。 */
  sampleChunk(units: number): { draws: number; hits: number } {
    let hits = 0;
    const lo = this.basis.ranges[0]?.lo ?? 0;
    const hi = Math.min(this.basis.size * this.basis.size, this.basis.ranges[0]?.hi ?? this.basis.size * this.basis.size);
    const strata: { p: number; weight: number }[] = [];
    let weightSum = 0;
    for (let p = lo; p <= hi; p++) {
      const weight = populationUniverseCount(this.basis.size * this.basis.size, p, p);
      strata.push({ p, weight });
      weightSum += weight;
    }
    for (let i = 0; i < units; i++) {
      let roll = this.rng() * weightSum;
      let chosen = strata[strata.length - 1];
      for (const stratum of strata) {
        roll -= stratum.weight;
        if (roll <= 0) { chosen = stratum; break; }
      }
      const mask = randomMaskWithPopulation(this.basis.size * this.basis.size, chosen.p, this.rng);
      this.sampleDraws++;
      if (this.evaluateChain(mask, 'sample', true)) {
        this.sampleHits++;
        hits++;
      }
    }
    return { draws: units, hits };
  }

  globalEvidence(): CountEvidence {
    const at = nowIso();
    if (this.scanDone) {
      return {
        scope: 'global', label: '合流初态总数 · 整链穷举', kind: 'exact',
        value: this.legalCount, complete: true, searched: this.cursor, total: this.totalCandidates,
        updatedAt: at, note: `已穷举全部 ${this.totalCandidates.toLocaleString('zh-CN')} 个初态，D=${this.basis.depth} 代范围与末态全部核验。`,
      };
    }
    const upperByRange = this.popRangeUniverse;
    const upperByCoverage = this.legalCount + (this.totalCandidates - this.cursor);
    const high = Math.min(upperByRange, upperByCoverage);
    return {
      scope: 'global', label: '合流初态总数 · 预算扫描', kind: 'bounds',
      low: this.legalCount, high, complete: false, searched: this.cursor, total: this.totalCandidates,
      updatedAt: at,
      note: `已扫描前缀中确认 ${this.legalCount} 个合法初态（下界）；上界取“初代活格范围宇宙”与“已证+未扫”的较小值。`,
    };
  }

  sampleEvidence(): CountEvidence | null {
    if (this.sampleDraws === 0) return null;
    const p = this.sampleHits / this.sampleDraws;
    const estimate = this.popRangeUniverse * p;
    const se = this.popRangeUniverse * Math.sqrt(Math.max(0, p * (1 - p)) / this.sampleDraws);
    const low = Math.max(0, estimate - 1.96 * se);
    const high = Math.min(this.popRangeUniverse, estimate + 1.96 * se);
    return {
      scope: 'sample:global', label: '抽样估计（非精确计数）', kind: 'estimate',
      value: estimate, low, high, samples: this.sampleDraws, hits: this.sampleHits, seed: this.sampleSeed,
      complete: false, updatedAt: nowIso(),
      note: `在初代活格范围的 ${this.popRangeUniverse.toLocaleString('zh-CN')} 个等概率掩码中均匀抽样；命中即一条真实合流前驱。未命中只代表样本内未发现，不能判定不存在。`,
    };
  }

  seamEvidence(axis: SeamAxis): CountEvidence[] {
    const analysis = this.seam[axis];
    const at = nowIso();
    const make = (side: 'A' | 'B', strip: SeamAnalysis['sideA']): CountEvidence => {
      const scope = `seam:${axis}:${side}`;
      const label = `${analysis.buildAssociation().sideNames[side === 'A' ? 0 : 1]}局部前驱`;
      if (strip.done) {
        return { scope, label, kind: 'exact', value: strip.solutions, complete: true, searched: strip.cursor, total: strip.total, updatedAt: at, note: `已枚举该分区变量域全部 ${strip.total.toLocaleString('zh-CN')} 个赋值。` };
      }
      const bounds = strip.bounds();
      return { scope, label, kind: 'bounds', low: bounds.low, high: bounds.high, complete: false, searched: strip.cursor, total: strip.total, updatedAt: at, note: '分块枚举进行中：已确认解为下界，未扫描赋值每个至多贡献一个解。' };
    };
    return [make('A', analysis.sideA), make('B', analysis.sideB)];
  }

  associationEvidence(axis: SeamAxis): CountEvidence | null {
    const association = this.association(axis);
    if (!association.complete || association.contracted === null) return null;
    return {
      scope: `association:${axis}`, label: '边界相容收缩总数', kind: 'exact',
      value: association.contracted, complete: true, updatedAt: nowIso(),
      note: `Σ_b nA(b)·nB(b)；朴素相乘 ${association.naiveProduct.toLocaleString('zh-CN')} 会凭空多出 ${(association.invented ?? 0).toLocaleString('zh-CN')} 个不相容初态。`,
    };
  }

  association(axis: SeamAxis): BoundaryAssociation {
    return this.seam[axis].buildAssociation();
  }

  /** 由计数表构造损耗报告。 */
  private reportFromMaps(
    pairMaps: Map<bigint, number>[],
    partMaps: Map<bigint, number>[][],
    level: LossReport['evidenceLevel'],
    represented: number,
  ): LossReport {
    const layers: LayerLoss[] = this.basis.ranges.map((_, j) => {
      const overall = conditionalEntropy(pairMaps[j], pairKeyParts);
      const partitions = this.projections.map((_, p) => conditionalEntropy(partMaps[p][j], decodeProjPair));
      return {
        transition: j,
        fromRelative: -this.basis.depth + j,
        toRelative: -this.basis.depth + j + 1,
        overall,
        partitions,
        partitionCells: this.projections.map(projection => projection.cells.length),
        overallMax: this.basis.size * this.basis.size,
        chainCount: represented,
        evidence: level === 'exact' ? 'exact' : level === 'sample' ? 'sample' : 'partial',
      };
    });
    let whereLost = 0;
    for (let j = 1; j < layers.length; j++) if (layers[j].overall > layers[whereLost].overall) whereLost = j;
    return { layers, whereLost, represented, evidenceLevel: level, generatedAt: nowIso() };
  }

  /** 扫描通道的损耗报告（精确或已扫描前缀的经验熵）。 */
  scanReport(): LossReport {
    return this.reportFromMaps(
      this.pairMaps,
      this.partPairMaps,
      this.scanDone ? 'exact' : this.legalCount > 0 ? 'partial' : 'partial',
      this.legalCount,
    );
  }

  /** 抽样命中链上的经验损耗报告（抽样分布近似合法初态等概率）。 */
  sampleReport(): LossReport | null {
    if (this.sampleHits === 0) return null;
    return this.reportFromMaps(this.samplePairMaps, this.samplePartPairMaps, 'sample', this.sampleHits);
  }

  /** 当前最佳报告：优先精确/扫描证据；扫描尚无链时退回抽样报告。 */
  bestReport(): { report: LossReport; channel: 'scan' | 'sample' } {
    const scan = this.scanReport();
    if (scan.represented > 0) return { report: scan, channel: 'scan' };
    const sample = this.sampleReport();
    if (sample) return { report: sample, channel: 'sample' };
    return { report: scan, channel: 'scan' };
  }

  /** 收集全部证据（供 UI 与录制快照）。 */
  collectEvidence(axis: SeamAxis): CountEvidence[] {
    const list: CountEvidence[] = [this.globalEvidence()];
    const sample = this.sampleEvidence();
    if (sample) list.push(sample);
    list.push(...this.seamEvidence(axis));
    const association = this.associationEvidence(axis);
    if (association) list.push(association);
    return list;
  }
}
