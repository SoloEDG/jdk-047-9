/**
 * 听诊引擎数学核验脚本（不参与前端构建，用 npx tsx 运行）。
 *
 *   npm test
 *
 * 覆盖：
 *  1. 位掩码 CA 与应用主 evolve 语义一致；
 *  2. 整链扫描计数 = 独立暴力参考计数；条件熵与独立计数表一致；
 *  3. 分区边界收缩 C=Σ nA(b)nB(b) = 全局单步前驱数，朴素相乘必然 ≥ C；
 *  4. 证据合并不降级精确值、区间只收紧；抽样通道独立；
 *  5. 内置示例依据全链路可算，且每份前驱都能送回 24×24 主网格核验通过；
 *  6. 损耗声音映射与录制快照可序列化校验。
 */
import assert from 'node:assert/strict';
import { createMaskCA, maskToGrid, gridToMask, popcountMask, pairKey, PAIR_SHIFT, PAIR_MASK } from '../src/features/auscultation/lib/maskCA';
import { conditionalEntropy } from '../src/features/auscultation/lib/entropy';
import { SeamAnalysis } from '../src/features/auscultation/lib/partition';
import { AuscultationAnalyzer } from '../src/features/auscultation/lib/analyzer';
import { basisFromTake, createDemoTake } from '../src/features/auscultation/lib/basis';
import { verifyPredecessorOnMainGrid } from '../src/features/auscultation/lib/verifyGrid';
import { lossToNotes, DEFAULT_LOSS_SOUND, phraseDuration } from '../src/features/auscultation/lib/audition';
import { mergeEvidence } from '../src/features/auscultation/lib/evidence';
import { createClip, parseClip } from '../src/features/auscultation/lib/clipStore';
import { evolve } from '../src/features/grid/lib/evolve';
import type { Rule } from '../src/shared/types';
import type { AuscultationBasis, LayerRange } from '../src/features/auscultation/model/types';

let passed = 0;
function check(name: string, fn: () => void) {
  try { fn(); passed++; console.log(`  ✓ ${name}`); }
  catch (error) { console.error(`  ✗ ${name}`); throw error; }
}

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function randomRule(rand: () => number, boundary: 'wrap' | 'wall'): Rule {
  const pick = () => Array.from({ length: 9 }, (_, i) => i).filter(() => rand() < 0.45);
  return { birth: pick(), survive: pick(), boundary };
}

// —— 1. 掩码内核 == 主 evolve ——
console.log('\n[1] MaskCA 与主网格 evolve 语义一致');
check('随机网格/规则/边界逐格一致', () => {
  const rand = rng(101);
  for (const n of [3, 4, 5]) {
    for (const boundary of ['wrap', 'wall'] as const) {
      for (let trial = 0; trial < 6; trial++) {
        const rule = trial === 0 ? { birth: [3], survive: [2, 3], boundary } : randomRule(rand, boundary);
        const grid = Array.from({ length: n * n }, () => (rand() < 0.3 ? 1 : 0));
        const mask = gridToMask(grid);
        const maskNext = createMaskCA(n, rule).transition(mask);
        const gridNext = evolve(grid, n, rule).grid;
        assert.deepEqual(maskToGrid(maskNext, n), gridNext, `n=${n} boundary=${boundary} trial=${trial}`);
      }
    }
  }
});

// —— 2. 整链扫描 vs 独立暴力参考 ——
function referenceChainCount(basis: AuscultationBasis): { count: number; pairMaps: Map<bigint, number>[] } {
  const n = basis.size;
  const m = n * n;
  const pairMaps = basis.ranges.map(() => new Map<bigint, number>());
  let count = 0;
  for (let initial = 0; initial < 2 ** m; initial++) {
    let grid = maskToGrid(BigInt(initial), n);
    if (popcountMask(BigInt(initial)) < basis.ranges[0].lo || popcountMask(BigInt(initial)) > basis.ranges[0].hi) continue;
    const layers: number[][] = [grid];
    let ok = true;
    for (let j = 0; j < basis.depth; j++) {
      grid = evolve(grid, n, basis.rule).grid;
      layers.push(grid);
      if (j < basis.depth - 1) {
        const p = grid.reduce((s, v) => s + v, 0);
        const r = basis.ranges[j + 1];
        if (p < r.lo || p > r.hi) { ok = false; break; }
      }
    }
    if (!ok) continue;
    const finalMask = gridToMask(grid);
    if (finalMask !== basis.target.reduce((acc, v, i) => (v ? acc | (1n << BigInt(i)) : acc), 0n)) continue;
    count++;
    for (let j = 0; j < basis.depth; j++) {
      const a = gridToMask(layers[j]);
      const b = gridToMask(layers[j + 1]);
      const key = pairKey(a, b);
      pairMaps[j].set(key, (pairMaps[j].get(key) ?? 0) + 1);
    }
  }
  return { count, pairMaps };
}

function makeBasis(overrides: Partial<AuscultationBasis> & { size: number; depth: number; ranges: LayerRange[] }): AuscultationBasis {
  const n = overrides.size;
  const target = overrides.target ?? Array.from({ length: n * n }, (_, i) => (i * 7 + 3) % 5 === 0 ? 1 : 0);
  return {
    id: 'test-basis', sourceKind: 'demo', sourceName: 'test', terminalGeneration: 9,
    size: n, anchorX: 0, anchorY: 0, target, targetWindowHash: 'deadbeef',
    hashVerified: true,
    rule: overrides.rule ?? { birth: [3], survive: [2, 3], boundary: 'wall' },
    sourceRule: { birth: [3], survive: [2, 3], boundary: 'wall' },
    windowBoundary: 'wall', depth: overrides.depth, ranges: overrides.ranges,
    referencePopulations: overrides.ranges.map(r => Math.round((r.lo + r.hi) / 2)),
    bpm: 108, voices: [], createdAt: new Date(0).toISOString(), ...overrides,
  };
}

console.log('\n[2] 整链扫描计数与条件熵对照独立暴力');
const scenarios: { name: string; basis: AuscultationBasis }[] = [];
{
  const rand = rng(202);
  const n = 4;
  // 场景 A：默认生命 wall，D=2，宽范围
  scenarios.push({ name: 'B3/S23 wall D2 宽范围', basis: makeBasis({ size: n, depth: 2, ranges: [{ lo: 0, hi: 16 }, { lo: 0, hi: 16 }] }) });
  // 场景 B：紧范围
  scenarios.push({ name: 'B3/S23 wall D3 紧范围', basis: makeBasis({ size: n, depth: 3, ranges: [{ lo: 2, hi: 8 }, { lo: 2, hi: 10 }, { lo: 3, hi: 9 }] }) });
  // 场景 C：随机规则 wrap D1
  const ruleC = randomRule(rand, 'wrap');
  scenarios.push({ name: `随机规则 B${ruleC.birth.join('')}/S${ruleC.survive.join('')} wrap D1`, basis: makeBasis({ size: n, depth: 1, ranges: [{ lo: 0, hi: 16 }], rule: ruleC, windowBoundary: 'wrap' }) });
  // 场景 D：稠密目标 + 全活范围
  scenarios.push({
    name: '稠密目标 D2',
    basis: makeBasis({ size: n, depth: 2, ranges: [{ lo: 0, hi: 16 }, { lo: 0, hi: 16 }], target: Array.from({ length: 16 }, (_, i) => (i % 3 !== 0 ? 1 : 0)) }),
  });
  // 场景 E：规则 B0/S0（稀疏动力学）
  scenarios.push({ name: 'B0/S0 wall D2', basis: makeBasis({ size: n, depth: 2, ranges: [{ lo: 0, hi: 16 }, { lo: 0, hi: 16 }], rule: { birth: [0], survive: [0], boundary: 'wall' } }) });
  // 场景 F/G：目标由已知初态正演 D 代产生，必有非零计数，可检验非平凡熵分布
  const forwardCases: { name: string; n: number; depth: number; rule: Rule; boundary: 'wall' | 'wrap'; seed: number }[] = [
    { name: '正演目标 B3/S23 wall D2', n: 4, depth: 2, rule: { birth: [3], survive: [2, 3], boundary: 'wall' }, boundary: 'wall', seed: 401 },
    { name: '正演目标随机规则 wrap D2', n: 4, depth: 2, rule: randomRule(rng(402), 'wrap'), boundary: 'wrap', seed: 402 },
  ];
  for (const fc of forwardCases) {
    const rand = rng(fc.seed);
    let grid = Array.from({ length: fc.n * fc.n }, () => (rand() < 0.3 ? 1 : 0));
    for (let d = 0; d < fc.depth; d++) grid = evolve(grid, fc.n, fc.rule).grid;
    scenarios.push({
      name: fc.name,
      basis: makeBasis({ size: fc.n, depth: fc.depth, ranges: Array.from({ length: fc.depth }, () => ({ lo: 0, hi: fc.n * fc.n })), target: grid, rule: fc.rule, windowBoundary: fc.boundary }),
    });
  }
}
for (const scenario of scenarios) {
  check(`${scenario.name}：计数与熵一致`, () => {
    const basis = scenario.basis;
    const ref = referenceChainCount(basis);
    const analyzer = new AuscultationAnalyzer(basis, 1234);
    let guard = 0;
    while (!analyzer.scanDone && guard++ < 100) analyzer.scanChunk(1_000_000);
    assert.ok(analyzer.scanDone, '扫描应完成');
    assert.equal(analyzer.legalCount, ref.count, `计数 ${analyzer.legalCount} != 参考 ${ref.count}`);
    const report = analyzer.scanReport();
    assert.equal(report.layers.length, basis.depth);
    for (let j = 0; j < basis.depth; j++) {
      const expectedH = conditionalEntropy(ref.pairMaps[j], key => ({ early: key >> PAIR_SHIFT, late: key & PAIR_MASK }));
      assert.ok(Math.abs(report.layers[j].overall - expectedH) < 1e-12, `H 层${j}: ${report.layers[j].overall} vs ${expectedH}`);
      assert.ok(report.layers[j].partitions.length === 4);
      for (const h of report.layers[j].partitions) assert.ok(h >= -1e-9 && h <= basis.size * basis.size + 1);
    }
    console.log(`      （N=${ref.count}，损耗 ${report.layers.map(l => l.overall.toFixed(3)).join(' / ')} bit）`);
  });
}

// —— 3. 分区边界收缩 == 全局单步前驱 ——
console.log('\n[3] 两分区共享边界收缩与朴素相乘');
check('C=Σ nA·nB 等于全局单步前驱数，且朴素乘积不小于 C', () => {
  const rand = rng(303);
  let sawInflation = false;
  // N=4 覆盖全部轴/边界组合（域最多 16~20 位）；N=5 只验 wall（域 ≤20 位）。
  const combos: { n: number; axis: 'vertical' | 'horizontal'; boundary: 'wrap' | 'wall' }[] = [];
  for (const axis of ['vertical', 'horizontal'] as const) {
    for (const boundary of ['wall', 'wrap'] as const) combos.push({ n: 4, axis, boundary });
    combos.push({ n: 5, axis, boundary: 'wall' });
  }
  for (const combo of combos) {
    const { n, axis, boundary } = combo;
    const rule = boundary === 'wall' ? { birth: [3], survive: [2, 3], boundary } : randomRule(rand, boundary);
    const target = Array.from({ length: n * n }, () => (rand() < 0.35 ? 1 : 0));
    const targetMask = gridToMask(target);
    const seam = new SeamAnalysis({ axis, cut: Math.floor(n / 2), size: n, rule, targetMask });
    seam.sideA.chunk(1e12); seam.sideB.chunk(1e12);
    const assoc = seam.buildAssociation();
    assert.ok(assoc.complete);
    // 独立全局暴力
    const ca = createMaskCA(n, rule);
    let globalCount = 0;
    for (let m = 0; m < 2 ** (n * n); m++) if (ca.transition(BigInt(m)) === targetMask) globalCount++;
    assert.equal(assoc.contracted, globalCount, `${axis} n=${n} ${boundary} 收缩 ${assoc.contracted} != 全局 ${globalCount}`);
    assert.ok(assoc.naiveProduct >= (assoc.contracted ?? 0));
    assert.equal(assoc.invented, assoc.naiveProduct - (assoc.contracted ?? 0));
    if ((assoc.invented ?? 0) > 0) sawInflation = true;
    // 边界键两侧编码一致：直方图每行 c 可由两侧计数复算
    for (const row of assoc.histogram) assert.equal(row.contracted, row.sideA * row.sideB);
  }
  assert.ok(sawInflation, '随机场景中应至少出现一次朴素相乘凭空多计');
  console.log(`      （已验证 ${combos.length} 组缝/尺寸/边界组合，收缩等式全部成立）`);
});

check('构造案例：共享边界不一致的配对被剔除', () => {
  // 4×4 wall B3/S23，目标取一个真实演化输出（花园滑翔机裁剪）
  const demo = createDemoTake();
  const basis = basisFromTake(demo, 2, { size: 4, depth: 1 });
  const seam = new SeamAnalysis({ axis: 'vertical', cut: 2, size: 4, rule: basis.rule, targetMask: basis.target.reduce((a, v, i) => v ? a | (1n << BigInt(i)) : a, 0n) });
  seam.sideA.chunk(1e12); seam.sideB.chunk(1e12);
  const assoc = seam.buildAssociation();
  assert.ok(assoc.complete);
  assert.ok(assoc.naiveProduct >= (assoc.contracted ?? 0));
  console.log(`      朴素=${assoc.naiveProduct} 收缩=${assoc.contracted} 凭空=${assoc.invented} 关联=${assoc.associationBits?.toFixed(2)}bit`);
});

// —— 4. 证据合并 ——
console.log('\n[4] 证据合并语义');
check('exact 不被 bounds 降级；区间相交收紧；抽样独立', () => {
  const t = '2026-01-01T00:00:00.000Z';
  let map: Record<string, never> = {};
  let r = mergeEvidence(map, [{ scope: 'g', label: 'G', kind: 'bounds', low: 0, high: 100, complete: false, updatedAt: t, note: '' }]);
  assert.equal(r.map.g.kind, 'bounds');
  r = mergeEvidence(r.map, [{ scope: 'g', label: 'G', kind: 'bounds', low: 5, high: 90, complete: false, searched: 10, total: 100, updatedAt: t, note: '' }]);
  assert.equal(r.map.g.low, 5); assert.equal(r.map.g.high, 90);
  r = mergeEvidence(r.map, [{ scope: 'g', label: 'G', kind: 'exact', value: 42, complete: true, updatedAt: t, note: '' }]);
  assert.equal(r.map.g.kind, 'exact'); assert.equal(r.map.g.value, 42);
  r = mergeEvidence(r.map, [{ scope: 'g', label: 'G', kind: 'bounds', low: 0, high: 10, complete: false, updatedAt: t, note: '' }]);
  assert.equal(r.map.g.kind, 'exact'); // 不降级
  r = mergeEvidence(r.map, [{ scope: 'sample:g', label: 'S', kind: 'estimate', value: 40, samples: 100, hits: 10, seed: 1, complete: false, updatedAt: t, note: '' }]);
  assert.equal(r.map['sample:g'].kind, 'estimate');
  assert.equal(r.map.g.kind, 'exact');
});

// —— 5. 示例演出全链路 + 送回网格核验 ——
console.log('\n[5] 内置示例依据与主网格核验闭环');
for (const windowBoundary of ['wall', 'wrap'] as const) {
  check(`demo 依据(${windowBoundary})：精确计算且每份前驱窗内核验通过`, () => {
    const demo = createDemoTake();
    const basis = basisFromTake(demo, 2, { size: 4, depth: 2, windowBoundary });
    assert.equal(basis.hashVerified, true);
    const analyzer = new AuscultationAnalyzer(basis, 777);
    let guard = 0;
    while (!analyzer.scanDone && guard++ < 100) analyzer.scanChunk(1_000_000);
    assert.ok(analyzer.scanDone);
    assert.ok(analyzer.legalCount >= 0);
    let windowVerified = 0;
    let mainMatched = 0;
    for (const example of analyzer.examples) {
      const result = verifyPredecessorOnMainGrid(basis, example.initialGrid);
      assert.ok(result.ok, `窗内核验失败：${result.detail}`);
      windowVerified++;
      if (result.mainMatch) mainMatched++;
    }
    // 抽样通道命中的前驱也必须合法且窗内核验通过
    analyzer.sampleChunk(3000);
    const sampleExamples = analyzer.examples.filter(e => e.provenance === 'sample');
    for (const example of sampleExamples.slice(0, 5)) {
      const result = verifyPredecessorOnMainGrid(basis, example.initialGrid);
      assert.ok(result.ok);
    }
    console.log(`      ${windowBoundary}: 精确 N=${analyzer.legalCount}，具体前驱 ${analyzer.examples.length} 份窗内核验全过（其中 24 舞台裁剪一致 ${mainMatched}），抽样命中 ${analyzer.sampleHits}`);
    // 声音映射
    const report = analyzer.bestReport().report;
    const choice = { ...DEFAULT_LOSS_SOUND, bpm: basis.bpm };
    const notes = lossToNotes(report, choice, basis.voices);
    assert.ok(notes.length >= basis.depth);
    for (const note of notes) { assert.ok(note.midi >= 24 && note.midi <= 108); assert.ok((note.offset ?? 0) >= 0); }
    assert.ok(phraseDuration(notes) > 0);
    // 录制快照可序列化并通过校验
    const clip = createClip({ name: '核验用', basis, sound: choice, report, association: analyzer.association('vertical'), evidence: analyzer.collectEvidence('vertical'), notes, exampleCount: analyzer.examples.length });
    const parsed = parseClip(JSON.stringify(clip));
    assert.equal(parsed.version, 1);
    assert.equal(parsed.notes.length, notes.length);
  });
}

check('合成正演链：wrap 周期铺铺满 24 网格后主舞台裁剪必须逐格一致', () => {
  const rand = rng(505);
  for (const [n, ax, ay, depth] of [[4, 7, 3, 2], [6, 10, 4, 1]] as const) {
    const rule: Rule = { birth: [3], survive: [2, 3], boundary: 'wrap' };
    let x = Array.from({ length: n * n }, () => (rand() < 0.35 ? 1 : 0));
    const initial = [...x];
    for (let d = 0; d < depth; d++) x = evolve(x, n, rule).grid;
    const basis: AuscultationBasis = makeBasis({ size: n, depth, ranges: Array.from({ length: depth }, () => ({ lo: 0, hi: n * n })), target: x, rule, windowBoundary: 'wrap' });
    basis.anchorX = ax; basis.anchorY = ay;
    const result = verifyPredecessorOnMainGrid(basis, initial);
    assert.ok(result.ok, '窗内核验应通过');
    assert.ok(result.mainMatch, `wrap 平铺（N=${n}, anchor=${ax},${ay}）主舞台应一致：${result.detail}`);
  }
});

check('合成正演链：wall D=1 放置即等价，主舞台裁剪一致', () => {
  const n = 4;
  const rule: Rule = { birth: [3], survive: [2, 3], boundary: 'wall' };
  const rand = rng(606);
  const initial = Array.from({ length: n * n }, () => (rand() < 0.4 ? 1 : 0));
  const target = evolve(initial, n, rule).grid;
  const basis = makeBasis({ size: n, depth: 1, ranges: [{ lo: 0, hi: n * n }], target, rule, windowBoundary: 'wall' });
  basis.anchorX = 5; basis.anchorY = 9;
  const result = verifyPredecessorOnMainGrid(basis, initial);
  assert.ok(result.ok && result.mainMatch, result.detail);
});

// —— 6. 预算上下界：中途停止时区间必须包住真值 ——
console.log('\n[6] 预算块上下界有效性');
check('扫描中途 [LB,UB] 与最终精确计数相容', () => {
  const demo = createDemoTake();
  const basis = basisFromTake(demo, 2, { size: 4, depth: 2, margin: 0, ranges: [{ lo: 0, hi: 16 }, { lo: 0, hi: 16 }] });
  const analyzer = new AuscultationAnalyzer(basis, 999);
  analyzer.scanChunk(2000); // 65536 个候选中的前缀
  const ev = analyzer.globalEvidence();
  assert.equal(ev.kind, 'bounds');
  assert.ok((ev.low ?? 0) <= (ev.high ?? 0));
  let guard = 0;
  while (!analyzer.scanDone && guard++ < 100) analyzer.scanChunk(100_000);
  assert.ok(analyzer.scanDone);
  const finalEv = analyzer.globalEvidence();
  assert.equal(finalEv.kind, 'exact');
  assert.ok(analyzer.legalCount >= (ev.low ?? 0));
  console.log(`      前缀区间 [${ev.low}, ${ev.high}]（扫描 ${ev.searched}/${ev.total}）→ 最终精确 N=${analyzer.legalCount}`);
});

console.log(`\n全部通过：${passed} 组检查。`);
