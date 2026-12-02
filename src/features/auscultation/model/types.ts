import type { Instrument, Note, Rule, Voice } from '../../../shared/types';

/** 听诊窗内使用的边界语义：wall=窗外按空，wrap=窗内环绕。 */
export type WindowBoundary = 'wall' | 'wrap';

/** 某一祖先代（相对末态的第 j 个先前代，j=0 为最远初态）允许的活格数区间。 */
export interface LayerRange {
  lo: number;
  hi: number;
}

/**
 * 一次听诊的“原依据”。录制试听时整体冻结，旧试听永远按此依据重演。
 * target 是从真实演出末态裁出的 N×N 听诊窗（按行展开的 0/1）。
 */
export interface AuscultationBasis {
  id: string;
  sourceKind: 'take' | 'live' | 'demo';
  sourceName: string;
  takeId?: string;
  /** 选中的演出帧下标（该帧输出即末态）。 */
  frameIndex?: number;
  /** 末态所在的演化代标签（frame.generation + 1）。 */
  terminalGeneration: number;
  /** 听诊窗边长 N（N×N）。 */
  size: number;
  anchorX: number;
  anchorY: number;
  target: number[];
  targetWindowHash: string;
  /** 录制帧自带的 outputHash（24×24 全网格），用于真实性校验。 */
  sourceOutputHash?: string;
  /** 重算帧输出后与 sourceOutputHash 是否一致。 */
  hashVerified: boolean;
  /** 实际用于计数的规则（B/S 取自真实演出，边界为听诊窗边界）。 */
  rule: Rule;
  /** 真实演出帧里的原始规则（保留原依据）。 */
  sourceRule: Rule;
  windowBoundary: WindowBoundary;
  /** 向前倒推的代数 D。 */
  depth: number;
  /** 长度 D，对应最远初态 … 紧邻前驱各代的活格数允许区间。 */
  ranges: LayerRange[];
  /** 真实演出链在同一窗口各祖先代的活格数（用于给范围做参考）。 */
  referencePopulations: number[];
  /** 来源演出的 BPM，决定损耗声音的拍速。 */
  bpm: number;
  /** 来源演出的四个声部配置，损耗声音沿用其音色。 */
  voices: Voice[];
  createdAt: string;
}

export type EvidenceKind = 'exact' | 'bounds' | 'estimate';

/** 某个计数范围的证据；不同 scope 分别累积，合并时只增强、不覆盖更强证据。 */
export interface CountEvidence {
  scope: string;
  label: string;
  kind: EvidenceKind;
  /** exact 的确数，或 estimate 的点估计。 */
  value?: number;
  /** bounds 的保证区间 [low, high]。 */
  low?: number;
  high?: number;
  /** 抽样证据的原始信息（与精确计数严格区分）。 */
  samples?: number;
  hits?: number;
  seed?: number;
  /** 扫描类证据已评估的候选数 / 候选总数。 */
  searched?: number;
  total?: number;
  complete: boolean;
  updatedAt: string;
  note: string;
}

export interface EvidenceLogEntry {
  id: string;
  at: string;
  scope: string;
  message: string;
  tone: 'exact' | 'bounds' | 'sample' | 'info';
}

/** 相邻两代的条件熵损耗（bits），以及四个象限分区的边际条件熵。 */
export interface LayerLoss {
  transition: number;
  /** 本对中较早一代的相对代编号：-depth+j。 */
  fromRelative: number;
  toRelative: number;
  /** H(X_j | X_{j+1})，合法初态等概率诱导的分布。 */
  overall: number;
  /** 四个象限各自的 H(分区早代 | 分区晚代)。 */
  partitions: number[];
  /** 各分区单元格数（熵的理论上界归一用）。 */
  partitionCells: number[];
  overallMax: number;
  /** 该层统计基于多少条已证链（精确模式下等于合流初态总数）。 */
  chainCount: number;
  evidence: 'exact' | 'partial' | 'sample';
}

export interface LossReport {
  layers: LayerLoss[];
  /** 损耗最大的相邻代下标（信息主要消失处）。 */
  whereLost: number;
  /** 当前报告所依据的合流初态数（精确值或已证链数）。 */
  represented: number;
  evidenceLevel: 'exact' | 'partial' | 'sample';
  generatedAt: string;
}

export interface BoundaryHistogramRow {
  /** 边界配置的紧凑键（二进制串）。 */
  key: string;
  sideA: number;
  sideB: number;
  contracted: number;
}

/** 两个分区共享边界的关联与朴素相乘 inflated 分析。 */
export interface BoundaryAssociation {
  seam: 'vertical' | 'horizontal';
  cut: number;
  boundaryCellCount: number;
  boundaryConfigCount: number;
  sideNames: [string, string];
  sideTotals: [number, number];
  sideComplete: [boolean, boolean];
  sideSearched: [number, number];
  sideTotal: [number, number];
  /** 两个分区局部前驱合计之积（错误地把边界当独立）。 */
  naiveProduct: number;
  /** 按共享边界相容收缩后的全局单步前驱数。 */
  contracted: number | null;
  /** 朴素相乘凭空多出的初态数。 */
  invented: number | null;
  /** naive / contracted。 */
  inflation: number | null;
  /** invented / naive。 */
  incompatFraction: number | null;
  /** log2(inflation)：强制边界相容带来的关联信息量（bits）。 */
  associationBits: number | null;
  histogram: BoundaryHistogramRow[];
  complete: boolean;
}

export type ExampleProvenance = 'scan' | 'sample';

/** 一份具体前驱（永远只是“之一”，不是唯一过去）。 */
export interface PredecessorExample {
  id: string;
  initialGrid: number[];
  /** 各代窗口网格 [初态, …, 末态]，用于面板内小链核验。 */
  chainGrids: number[][];
  provenance: ExampleProvenance;
  /** 是否已送回 24×24 主网格核验通过。 */
  verified: boolean;
  verifyDetail?: string;
}

export type LossSoundMode = 'pitch' | 'dynamics' | 'texture';

/** 选中的“损耗声音”映射参数，随试听录制一起冻结。 */
export interface LossSoundChoice {
  mode: LossSoundMode;
  bpm: number;
  /** 整体损耗主音的乐器。 */
  overallInstrument: Instrument;
  /** true：四个分区沿用来源演出声部的 death 乐器；false：统一用 partitionInstrument。 */
  useVoiceTimbre: boolean;
  partitionInstrument: Instrument;
  gainScale: number;
  /** 显式静音的分区（其余还受来源 voice.muted 影响）。 */
  mutedPartitions: boolean[];
}

/** 一次可重演的听诊录制：原依据 + 冻结证据快照 + 选中声音 + 解析好的音符。 */
export interface AuscultationClip {
  version: 1;
  id: string;
  name: string;
  created: string;
  basis: AuscultationBasis;
  sound: LossSoundChoice;
  report: LossReport;
  association: BoundaryAssociation | null;
  evidence: CountEvidence[];
  notes: Note[];
  exampleCount: number;
}

/** 送回主网格核验的请求。 */
export interface VerifyPredecessorRequest {
  basis: AuscultationBasis;
  example: PredecessorExample;
}

export interface VerifyPredecessorResult {
  ok: boolean;
  /** 24×24 主网格重放后听诊窗与末态是否一致。 */
  mainMatch: boolean;
  detail: string;
}

export interface RunProgress {
  task: 'chain' | 'seamA' | 'seamB' | 'sampling' | 'idle';
  unitsUsed: number;
  budget: number;
  cursor: number;
  total: number;
  legal: number;
  done: boolean;
  message: string;
}
