import type { Performance } from '../../../shared/types';
import { evolve } from '../../grid/lib/evolve';
import { gridHash } from '../../../shared/grid';
import { makePattern } from '../../grid/model/patterns';
import { defaultRule } from '../../rules/model/presets';
import { defaultVoices } from '../../mapping/model/voices';
import { defaultRhythm } from '../../rhythm/model/defaults';
import type { AuscultationBasis, LayerRange, WindowBoundary } from '../model/types';

export const MAIN_GRID_SIZE = 24;
export const WINDOW_SIZE_OPTIONS = [4, 5, 6] as const;
export const DEPTH_OPTIONS = [1, 2, 3, 4] as const;
export const BUDGET_OPTIONS: { label: string; units: number }[] = [
  { label: '2 万候选', units: 20_000 },
  { label: '10 万候选', units: 100_000 },
  { label: '50 万候选', units: 500_000 },
  { label: '200 万候选', units: 2_000_000 },
  { label: '完整穷举', units: Number.POSITIVE_INFINITY },
];
export const SAMPLE_COUNT_OPTIONS = [1_000, 4_000, 12_000];

let basisSeq = 0;
export function newBasisId(): string {
  basisSeq += 1;
  return `basis-${Date.now().toString(36)}-${basisSeq}`;
}

/** 从 24×24 全网格裁出 N×N 听诊窗（按行展开）。 */
export function cropWindow(full: ArrayLike<number>, fullSize: number, n: number, ax: number, ay: number): number[] {
  const out: number[] = new Array<number>(n * n).fill(0);
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      out[y * n + x] = full[(ay + y) * fullSize + (ax + x)] ?? 0;
    }
  }
  return out;
}

export function windowPopulation(window: ArrayLike<number>): number {
  let sum = 0;
  for (let i = 0; i < window.length; i++) sum += window[i];
  return sum;
}

/** 选择活格最多的 N×N 窗作为默认听诊位置（并列时取靠前者）。 */
export function bestAnchor(full: ArrayLike<number>, fullSize: number, n: number): { ax: number; ay: number } {
  let best = { ax: 0, ay: 0, score: -1 };
  for (let ay = 0; ay <= fullSize - n; ay++) {
    for (let ax = 0; ax <= fullSize - n; ax++) {
      const score = windowPopulation(cropWindow(full, fullSize, n, ax, ay));
      if (score > best.score) best = { ax, ay, score };
    }
  }
  return { ax: best.ax, ay: best.ay };
}

export function clampAnchor(value: number, n: number): number {
  return Math.min(MAIN_GRID_SIZE - n, Math.max(0, Math.round(Number.isFinite(value) ? value : 0)));
}

export interface BasisBuildOptions {
  size: number;
  anchorX?: number;
  anchorY?: number;
  depth: number;
  windowBoundary?: WindowBoundary;
  /** 围绕真实链各代窗口活格数的 ±δ 范围。 */
  margin?: number;
  /** 显式范围（优先于参考预设）。 */
  ranges?: LayerRange[];
}

function defaultRanges(references: number[], n: number, margin: number): LayerRange[] {
  const cap = n * n;
  return references.map(ref => ({ lo: Math.max(0, ref - margin), hi: Math.min(cap, ref + margin) }));
}

/**
 * 从一段真实录制演出的某一帧建立听诊原依据：
 * 末态 = 该帧 input 按帧内规则重算的输出（并与 outputHash 核验），
 * 规则 B/S 原样保留，先前 D 代取录制中相邻帧的 input。
 */
export function basisFromTake(take: Performance, frameIndex: number, options: BasisBuildOptions): AuscultationBasis {
  const frameCount = take.frames.length;
  const fi = Math.min(frameCount - 1, Math.max(0, frameIndex));
  const frame = take.frames[fi];
  const size = options.size;
  const maxDepth = Math.min(DEPTH_OPTIONS[DEPTH_OPTIONS.length - 1], fi + 1);
  const depth = Math.min(options.depth, maxDepth);
  const windowBoundary: WindowBoundary = options.windowBoundary ?? 'wall';
  const margin = options.margin ?? 3;

  const verified = evolve(frame.input, take.size, frame.rule);
  const hashVerified = gridHash(verified.grid) === frame.outputHash;
  const terminalFull = verified.grid;

  const anchor = options.anchorX !== undefined && options.anchorY !== undefined
    ? { ax: clampAnchor(options.anchorX, size), ay: clampAnchor(options.anchorY, size) }
    : bestAnchor(terminalFull, take.size, size);

  const ancestorFrames = take.frames.slice(fi - depth + 1, fi + 1);
  const referencePopulations = ancestorFrames.map(ancestor =>
    windowPopulation(cropWindow(ancestor.input, take.size, size, anchor.ax, anchor.ay)),
  );
  const ranges = options.ranges && options.ranges.length === depth
    ? options.ranges.map(r => ({ ...r }))
    : defaultRanges(referencePopulations, size, margin);
  const target = cropWindow(terminalFull, take.size, size, anchor.ax, anchor.ay);

  return {
    id: newBasisId(),
    sourceKind: 'take',
    sourceName: `录制《${take.name}》· 第 ${frame.generation + 1} 代末态`,
    takeId: take.id,
    frameIndex: fi,
    terminalGeneration: frame.generation + 1,
    size,
    anchorX: anchor.ax,
    anchorY: anchor.ay,
    target,
    targetWindowHash: gridHash(target),
    sourceOutputHash: frame.outputHash,
    hashVerified,
    rule: { birth: [...frame.rule.birth], survive: [...frame.rule.survive], boundary: windowBoundary },
    sourceRule: { birth: [...frame.rule.birth], survive: [...frame.rule.survive], boundary: frame.rule.boundary },
    windowBoundary,
    depth,
    ranges,
    referencePopulations,
    bpm: frame.rhythm?.bpm ?? 108,
    voices: structuredClone(frame.voices ?? defaultVoices),
    createdAt: new Date().toISOString(),
  };
}

/** 以当前工作台 24×24 网格为末态建立依据（非录制来源，UI 会如实标注）。 */
export function basisFromLive(
  grid: number[],
  rule: AuscultationBasis['sourceRule'],
  generation: number,
  voices: AuscultationBasis['voices'],
  bpm: number,
  options: BasisBuildOptions,
): AuscultationBasis {
  const size = options.size;
  const depth = options.depth;
  const windowBoundary: WindowBoundary = options.windowBoundary ?? 'wall';
  const margin = options.margin ?? 3;
  const anchor = options.anchorX !== undefined && options.anchorY !== undefined
    ? { ax: clampAnchor(options.anchorX, size), ay: clampAnchor(options.anchorY, size) }
    : bestAnchor(grid, MAIN_GRID_SIZE, size);
  const target = cropWindow(grid, MAIN_GRID_SIZE, size, anchor.ax, anchor.ay);
  const refPop = windowPopulation(target);
  const references = Array.from({ length: depth }, () => refPop);
  const ranges = options.ranges && options.ranges.length === depth
    ? options.ranges.map(r => ({ ...r }))
    : defaultRanges(references, size, margin);
  return {
    id: newBasisId(),
    sourceKind: 'live',
    sourceName: `当前工作台 · GEN ${String(generation).padStart(4, '0')} 网格`,
    terminalGeneration: generation,
    size,
    anchorX: anchor.ax,
    anchorY: anchor.ay,
    target,
    targetWindowHash: gridHash(target),
    hashVerified: true,
    rule: { birth: [...rule.birth], survive: [...rule.survive], boundary: windowBoundary },
    sourceRule: { birth: [...rule.birth], survive: [...rule.survive], boundary: rule.boundary },
    windowBoundary,
    depth,
    ranges,
    referencePopulations: references,
    bpm,
    voices: structuredClone(voices),
    createdAt: new Date().toISOString(),
  };
}

/**
 * 内置示例“真实演出”：用应用自带的花园图案与默认生命规则在 24×24 上
 * 实跑三代并组装成合法 Performance，供无存档时立即体验完整链路。
 */
export function createDemoTake(): Performance {
  const size = MAIN_GRID_SIZE;
  const seed = makePattern('garden', size, 47);
  const rule = structuredClone(defaultRule);
  const voices = structuredClone(defaultVoices);
  const rhythm = defaultRhythm();
  const frames: Performance['frames'] = [];
  let grid = [...seed];
  for (let generation = 0; generation < 3; generation++) {
    const output = evolve(grid, size, rule);
    frames.push({
      generation,
      input: [...grid],
      rule: structuredClone(rule),
      voices: structuredClone(voices),
      rhythm: structuredClone(rhythm),
      outputHash: gridHash(output.grid),
    });
    grid = output.grid;
  }
  return {
    version: 1,
    id: 'demo-garden-47',
    name: '内置花园示例演出',
    created: new Date(0).toISOString(),
    size,
    frames,
  };
}

export function rangeSummary(ranges: LayerRange[]): string {
  return ranges.map((r, j) => `L${j + 1}:[${r.lo},${r.hi}]`).join(' ');
}
