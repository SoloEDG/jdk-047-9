import { useEffect, useRef, useState } from 'react';
import type { Grid, Note, Performance, Rule, Voice } from '../../../shared/types';
import { createAudioEngine } from '../../mapping/lib/audioEngine';
import {
  AuscultationAnalyzer,
} from '../lib/analyzer';
import { mergeEvidence, uncertainty } from '../lib/evidence';
import {
  BUDGET_OPTIONS,
  DEPTH_OPTIONS,
  SAMPLE_COUNT_OPTIONS,
  WINDOW_SIZE_OPTIONS,
  basisFromLive,
  basisFromTake,
  createDemoTake,
} from '../lib/basis';
import { lossToNotes, phraseDuration, DEFAULT_LOSS_SOUND } from '../lib/audition';
import {
  createClip,
  exportClip,
  loadClips,
  parseClip,
  persistClips,
} from '../lib/clipStore';
import { formatBits, formatCount } from '../lib/entropy';
import type { SeamAxis } from '../lib/partition';
import type {
  AuscultationBasis,
  AuscultationClip,
  CountEvidence,
  EvidenceLogEntry,
  LayerRange,
  LossSoundChoice,
  PredecessorExample,
  VerifyPredecessorRequest,
  VerifyPredecessorResult,
  WindowBoundary,
} from '../model/types';
import { LossChart } from './LossChart';
import { MiniGrid } from './MiniGrid';
import './auscultation.css';

interface LiveBasisProps {
  grid: Grid;
  rule: Rule;
  generation: number;
  voices: Voice[];
  bpm: number;
}
interface FocusRequest { takeId: string; nonce: number }
interface Props {
  takes: Performance[];
  liveBasis: LiveBasisProps;
  focusRequest: FocusRequest | null;
  onVerify: (request: VerifyPredecessorRequest) => VerifyPredecessorResult;
}

interface RunUiState {
  running: boolean;
  sampling: boolean;
  task: string;
  used: number;
  budgetLabel: string;
  cursor: number;
  total: number;
  legal: number;
  message: string;
}

const MICRO = 4096;

function initialBasis(takes: Performance[]): { choice: string; frame: number; basis: AuscultationBasis } {
  const demo = createDemoTake();
  if (takes.length > 0) {
    const take = takes[0];
    const frame = take.frames.length - 1;
    return { choice: `take:${take.id}`, frame, basis: basisFromTake(take, frame, { size: 4, depth: 2 }) };
  }
  return { choice: 'demo', frame: demo.frames.length - 1, basis: basisFromTake(demo, demo.frames.length - 1, { size: 4, depth: 2 }) };
}

export function AuscultationPanel({ takes, liveBasis, focusRequest, onVerify }: Props) {
  const [initial] = useState(() => initialBasis(takes));
  const [sourceChoice, setSourceChoice] = useState(initial.choice);
  const [frameIndex, setFrameIndex] = useState(initial.frame);
  const [basis, setBasis] = useState<AuscultationBasis>(initial.basis);
  const analyzerRef = useRef<AuscultationAnalyzer | null>(null);
  analyzerRef.current ??= new AuscultationAnalyzer(basis);
  const demoTakeRef = useRef<Performance | null>(null);
  demoTakeRef.current ??= createDemoTake();

  const [winSize, setWinSize] = useState(basis.size);
  const [depth, setDepth] = useState(basis.depth);
  const [boundary, setBoundary] = useState<WindowBoundary>(basis.windowBoundary);
  const [margin, setMargin] = useState(3);
  const [anchorDraft, setAnchorDraft] = useState({ x: basis.anchorX, y: basis.anchorY });
  const [rangeEdits, setRangeEdits] = useState<LayerRange[]>(basis.ranges.map(r => ({ ...r })));

  const [, setVersion] = useState(0);
  const bump = () => setVersion(value => value + 1);
  const [evidence, setEvidence] = useState<Record<string, CountEvidence>>({});
  const evidenceRef = useRef<Record<string, CountEvidence>>({});
  const [log, setLog] = useState<EvidenceLogEntry[]>([]);
  const [assocAxis, setAssocAxis] = useState<SeamAxis>('vertical');
  const [budgetUnits, setBudgetUnits] = useState<number>(BUDGET_OPTIONS[1].units);
  const [sampleCount, setSampleCount] = useState(SAMPLE_COUNT_OPTIONS[1]);
  const [runUi, setRunUi] = useState<RunUiState>({ running: false, sampling: false, task: '空闲', used: 0, budgetLabel: BUDGET_OPTIONS[1].label, cursor: 0, total: 1, legal: 0, message: '设置依据与预算后开始。默认 4×4 窗可在一次预算内完整穷举。' });
  const cancelRef = useRef(false);

  const [sound, setSound] = useState<LossSoundChoice>({ ...DEFAULT_LOSS_SOUND, bpm: basis.bpm });
  const audioRef = useRef<ReturnType<typeof createAudioEngine> | null>(null);
  audioRef.current ??= createAudioEngine();
  const playTimer = useRef<number | null>(null);
  const [playing, setPlaying] = useState(false);

  const [clipState] = useState(loadClips);
  const [clips, setClips] = useState<AuscultationClip[]>(clipState.clips);
  const [clipName, setClipName] = useState('');
  const [frozenClip, setFrozenClip] = useState<AuscultationClip | null>(null);
  const [verifyMap, setVerifyMap] = useState<Record<string, VerifyPredecessorResult>>({});
  const [status, setStatus] = useState(clipState.error || '从真实演出载入末态，先给各代活格范围，再在预算内计数。');
  const importInput = useRef<HTMLInputElement>(null);
  const focusNonceHandled = useRef(0);
  const autoStarted = useRef(false);

  useEffect(() => () => {
    audioRef.current?.dispose();
    if (playTimer.current) window.clearTimeout(playTimer.current);
  }, []);

  function mergeInto(incoming: CountEvidence[]) {
    const result = mergeEvidence(evidenceRef.current, incoming);
    evidenceRef.current = result.map;
    setEvidence(result.map);
    if (result.entries.length) setLog(prev => [...prev, ...result.entries].slice(-80));
  }

  function applyBasis(next: AuscultationBasis) {
    setBasis(next);
    analyzerRef.current = new AuscultationAnalyzer(next);
    evidenceRef.current = {};
    setEvidence({});
    setLog([]);
    setVerifyMap({});
    setFrozenClip(null);
    setRangeEdits(next.ranges.map(r => ({ ...r })));
    setAnchorDraft({ x: next.anchorX, y: next.anchorY });
    setDepth(next.depth);
    setWinSize(next.size);
    setBoundary(next.windowBoundary);
    setSound(prev => ({ ...prev, bpm: next.bpm }));
    setRunUi(prev => ({ ...prev, running: false, sampling: false, task: '空闲', used: 0, cursor: 0, total: 2 ** (next.size * next.size), legal: 0, message: '依据已建立，证据已重置。' }));
    bump();
  }

  function rebuildCurrent(options: { autoAnchor?: boolean; ranges?: LayerRange[]; choice?: string; frame?: number } = {}) {
    const choice = options.choice ?? sourceChoice;
    const frame = options.frame ?? frameIndex;
    const base = { size: winSize, depth, windowBoundary: boundary, margin, ranges: options.ranges };
    const anchor = options.autoAnchor ? {} : { anchorX: anchorDraft.x, anchorY: anchorDraft.y };
    let next: AuscultationBasis | null = null;
    if (choice === 'demo') {
      const demo = demoTakeRef.current ?? createDemoTake();
      demoTakeRef.current = demo;
      next = basisFromTake(demo, demo.frames.length - 1, { ...base, ...anchor });
    } else if (choice === 'live') {
      next = basisFromLive(liveBasis.grid, liveBasis.rule, liveBasis.generation, liveBasis.voices, liveBasis.bpm, { ...base, ...anchor });
    } else if (choice.startsWith('take:')) {
      const take = takes.find(item => item.id === choice.slice(5));
      if (!take) { setStatus('找不到该演出档案，可能已被删除。'); return; }
      next = basisFromTake(take, frame, { ...base, ...anchor });
    }
    if (!next) return;
    setFrameIndex(next.frameIndex ?? frame);
    applyBasis(next);
    setStatus(`依据已应用：${next.sourceName} · ${next.size}×${next.size} 窗 · 倒推 ${next.depth} 代 · 边界 ${next.windowBoundary}。`);
  }

  function chooseSource(value: string) {
    setSourceChoice(value);
    if (value.startsWith('take:')) {
      const take = takes.find(item => item.id === value.slice(5));
      const fi = take ? take.frames.length - 1 : 0;
      setFrameIndex(fi);
      rebuildCurrent({ choice: value, frame: fi, autoAnchor: true });
    } else {
      rebuildCurrent({ choice: value, autoAnchor: true });
    }
  }

  function chooseFrame(value: number) {
    setFrameIndex(value);
    rebuildCurrent({ frame: value, autoAnchor: true });
  }

  // 来自录制面板「听诊」按钮的聚焦请求。
  useEffect(() => {
    const request = focusRequest;
    if (!request || request.nonce === focusNonceHandled.current) return;
    focusNonceHandled.current = request.nonce;
    const take = takes.find(item => item.id === request.takeId);
    if (!take) { setStatus('要听诊的演出不在本地档案中。'); return; }
    const fi = take.frames.length - 1;
    setSourceChoice(`take:${take.id}`);
    setFrameIndex(fi);
    const next = basisFromTake(take, fi, { size: winSize, depth, windowBoundary: boundary, margin });
    applyBasis(next);
    setStatus(`已载入真实演出《${take.name}》末态（哈希${next.hashVerified ? '核验通过' : '不符，已按规则重算'}），设置计数范围后开始听诊。`);
  // 仅在新请求到来时触发。
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRequest?.nonce]);

  const analyzer = analyzerRef.current ?? new AuscultationAnalyzer(basis);
  analyzerRef.current = analyzer;
  const best = analyzer.bestReport();
  const liveReport = best.report;
  const liveAssociation = analyzer.association(assocAxis);
  const viewReport = frozenClip ? frozenClip.report : liveReport;
  const viewAssociation = frozenClip?.association ? frozenClip.association : liveAssociation;
  const liveEvidence = analyzer.collectEvidence(assocAxis);
  const evidenceList: CountEvidence[] = frozenClip ? frozenClip.evidence : liveEvidence;
  const globalEvidence = evidence['global'] ?? analyzer.globalEvidence();
  const sampleEvidence = evidence['sample:global'] ?? analyzer.sampleEvidence();
  const pendingNotes = lossToNotes(viewReport, { ...sound, bpm: basis.bpm }, basis.voices);
  const examples = analyzer.examples;

  function yieldToUi(): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, 0));
  }

  function pickChunk(target: 'auto' | 'chain' | 'seamA' | 'seamB' | 'partition', micro: number): { units: number; task: string } {
    const seam = analyzer.seam[assocAxis];
    if (target === 'chain') {
      return { units: analyzer.scanChunk(micro, () => cancelRef.current), task: '整链初态扫描' };
    }
    if (target === 'seamA') return { units: seam.sideA.chunk(micro, () => cancelRef.current), task: `${seam.buildAssociation().sideNames[0]}分区枚举` };
    if (target === 'seamB') return { units: seam.sideB.chunk(micro, () => cancelRef.current), task: `${seam.buildAssociation().sideNames[1]}分区枚举` };
    if (target === 'partition') {
      const ua = uncertainty({ kind: 'bounds', ...seam.sideA.bounds() });
      const ub = uncertainty({ kind: 'bounds', ...seam.sideB.bounds() });
      if (!seam.sideA.done && (seam.sideB.done || ua >= ub)) {
        return { units: seam.sideA.chunk(micro, () => cancelRef.current), task: `精算最不确定分区：${seam.buildAssociation().sideNames[0]}` };
      }
      if (!seam.sideB.done) {
        return { units: seam.sideB.chunk(micro, () => cancelRef.current), task: `精算最不确定分区：${seam.buildAssociation().sideNames[1]}` };
      }
      if (!analyzer.scanDone) return { units: analyzer.scanChunk(micro, () => cancelRef.current), task: '分区已精确，继续整链扫描' };
      return { units: 0, task: '全部范围已精算' };
    }
    if (!analyzer.scanDone) return { units: analyzer.scanChunk(micro, () => cancelRef.current), task: '整链初态扫描（上下界证据）' };
    if (!seam.sideA.done) return { units: seam.sideA.chunk(micro, () => cancelRef.current), task: `${seam.buildAssociation().sideNames[0]}分区枚举` };
    if (!seam.sideB.done) return { units: seam.sideB.chunk(micro, () => cancelRef.current), task: `${seam.buildAssociation().sideNames[1]}分区枚举` };
    return { units: 0, task: '全部任务完成' };
  }

  async function runBatch(target: 'auto' | 'chain' | 'seamA' | 'seamB' | 'partition' = 'auto') {
    if (runUi.running || runUi.sampling) return;
    cancelRef.current = false;
    const budgetLabel = BUDGET_OPTIONS.find(option => option.units === budgetUnits)?.label ?? `${budgetUnits} 候选`;
    setRunUi(prev => ({ ...prev, running: true, task: '启动', used: 0, budgetLabel, message: '正在按预算分块计算…' }));
    let used = 0;
    try {
      while (used < budgetUnits && !cancelRef.current) {
        const micro = Math.min(MICRO, budgetUnits - used);
        const chunk = pickChunk(target, micro);
        used += chunk.units;
        mergeInto(analyzer.collectEvidence(assocAxis));
        const progressTask = chunk.task;
        setRunUi(prev => ({
          ...prev,
          task: progressTask,
          used,
          cursor: analyzer.cursor,
          total: analyzer.totalCandidates,
          legal: analyzer.legalCount,
          message: chunk.units === 0 ? chunk.task : `${chunk.task}：本块 ${chunk.units.toLocaleString('zh-CN')} 个单位`,
        }));
        bump();
        await yieldToUi();
        if (chunk.units === 0) break;
      }
      mergeInto(analyzer.collectEvidence(assocAxis));
      const finishedAll = analyzer.scanDone && analyzer.seam[assocAxis].complete;
      setRunUi(prev => ({
        ...prev,
        running: false,
        task: cancelRef.current ? '已停止' : finishedAll ? '全部精算完成' : '本预算批次完成',
        message: cancelRef.current
          ? '已停止；已有证据与区间保留，可继续计算或精算指定分区。'
          : finishedAll
            ? '整链计数、条件熵与分区边界收缩均已精确完成。'
            : '批次预算用尽：已更新有新证据的范围；可继续计算或只精算最不确定分区。',
      }));
      setStatus('计算批次结束，证据范围已合并更新。');
    } finally {
      setRunUi(prev => ({ ...prev, running: false }));
      bump();
    }
  }

  async function runSampling() {
    if (runUi.running || runUi.sampling) return;
    cancelRef.current = false;
    setRunUi(prev => ({ ...prev, sampling: true, task: '均匀抽样', message: `正在抽取 ${sampleCount.toLocaleString('zh-CN')} 个等概率初态…` }));
    let done = 0;
    try {
      while (done < sampleCount && !cancelRef.current) {
        const n = Math.min(1000, sampleCount - done);
        analyzer.sampleChunk(n);
        done += n;
        mergeInto(analyzer.collectEvidence(assocAxis));
        setRunUi(prev => ({ ...prev, used: done, budgetLabel: `${sampleCount.toLocaleString('zh-CN')} 样本`, legal: analyzer.sampleHits, message: `抽样 ${done}/${sampleCount}，命中 ${analyzer.sampleHits}` }));
        bump();
        await yieldToUi();
      }
      mergeInto(analyzer.collectEvidence(assocAxis));
      setStatus(`抽样完成：${analyzer.sampleDraws} 样本 / ${analyzer.sampleHits} 命中。抽样估计与精确计数分开显示，未搜到的前驱不代表不存在。`);
    } finally {
      setRunUi(prev => ({ ...prev, sampling: false }));
      bump();
    }
  }

  // 首次挂载自动跑一次默认预算：默认 4×4 窗可在一批内完整穷举，结果立即可见。
  useEffect(() => {
    if (autoStarted.current) return;
    autoStarted.current = true;
    void runBatch('auto');
    // 仅在挂载时触发一次；runBatch 读取的都是首帧稳定引用。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function stopRun() {
    cancelRef.current = true;
    audioRef.current?.stop();
    setPlaying(false);
    if (playTimer.current) window.clearTimeout(playTimer.current);
  }

  async function playLoss(notes?: Note[], report?: typeof liveReport) {
    const phrase = notes ?? lossToNotes(report ?? liveReport, { ...sound, bpm: basis.bpm }, basis.voices);
    try { await audioRef.current?.unlock(); } catch { setStatus('浏览器未能启动声音，可继续查看损耗图。'); return; }
    audioRef.current?.play(phrase);
    setPlaying(true);
    if (playTimer.current) window.clearTimeout(playTimer.current);
    playTimer.current = window.setTimeout(() => setPlaying(false), (phraseDuration(phrase) + 0.25) * 1000);
  }

  function saveClip() {
    const report = analyzer.bestReport().report;
    const association = analyzer.association(assocAxis);
    const choice: LossSoundChoice = { ...sound, bpm: basis.bpm };
    const notes = lossToNotes(report, choice, basis.voices);
    const clip = createClip({
      name: clipName.trim(),
      basis,
      sound: choice,
      report,
      association: association.complete ? association : null,
      evidence: Object.keys(evidenceRef.current).length ? Object.values(evidenceRef.current) : analyzer.collectEvidence(assocAxis),
      notes,
      exampleCount: analyzer.examples.length,
    });
    const next = [clip, ...clips].slice(0, 12);
    setClips(next);
    try { persistClips(next); setStatus(`已录制听诊「${clip.name}」：原末态、规则、计数范围与选中损耗声音已冻结，旧试听可按原依据重演。`); }
    catch { setStatus('本地存储不可用，听诊录制仍保留在本页，可用下载按钮保存文件。'); }
    setClipName('');
  }

  function replayClip(clip: AuscultationClip) {
    setFrozenClip(clip);
    void playLoss(clip.notes, clip.report);
    document.getElementById('auscultation')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
  }

  function loadClipBasis(clip: AuscultationClip) {
    const restored = structuredClone(clip.basis);
    setSourceChoice(restored.sourceKind === 'take' ? `take:${restored.takeId ?? ''}` : restored.sourceKind);
    setFrameIndex(restored.frameIndex ?? 0);
    setAssocAxis(clip.association?.seam ?? 'vertical');
    setSound(structuredClone(clip.sound));
    applyBasis(restored);
    setStatus(`已按旧试听「${clip.name}」的原依据重建工作台；该录制的冻结快照与声音仍可随时重演。`);
  }

  function deleteClip(id: string) {
    const next = clips.filter(clip => clip.id !== id);
    setClips(next);
    try { persistClips(next); } catch { /* 存储失败时仅更新本页 */ }
    if (frozenClip?.id === id) setFrozenClip(null);
  }

  async function importClipFile(file: File) {
    try {
      const clip = parseClip(await file.text());
      const next = [clip, ...clips.filter(item => item.id !== clip.id)].slice(0, 12);
      setClips(next);
      persistClips(next);
      setStatus(`已导入听诊录制「${clip.name}」。`);
    } catch (error) {
      setStatus(error instanceof Error ? error.message : '导入失败');
    }
  }

  function verifyExample(example: PredecessorExample) {
    const result = onVerify({ basis, example });
    example.verified = result.ok;
    example.verifyDetail = result.detail;
    setVerifyMap(prev => ({ ...prev, [example.id]: result }));
    bump();
  }

  function updateRange(index: number, field: 'lo' | 'hi', raw: number) {
    const cap = basis.size * basis.size;
    const value = Math.min(cap, Math.max(0, Number.isFinite(raw) ? Math.round(raw) : 0));
    setRangeEdits(prev => prev.map((range, i) => {
      if (i !== index) return range;
      const nextRange = { ...range, [field]: value };
      if (nextRange.lo > nextRange.hi) {
        if (field === 'lo') nextRange.hi = value; else nextRange.lo = value;
      }
      return nextRange;
    }));
  }

  const running = runUi.running || runUi.sampling;
  const globalScale = analyzer.popRangeUniverse || 1;
  const globalBar = globalEvidence?.kind === 'exact'
    ? { left: 0, width: Math.max(0.4, (globalEvidence.value ?? 0) / globalScale * 100), exact: true }
    : globalEvidence
      ? { left: (globalEvidence.low ?? 0) / globalScale * 100, width: Math.max(0.6, ((globalEvidence.high ?? 0) - (globalEvidence.low ?? 0)) / globalScale * 100), exact: false }
      : null;
  const assoc = viewAssociation;
  const assocMaxHist = Math.max(1, ...(assoc?.histogram.map(row => row.contracted) ?? [1]));
  const sourceOptions: { value: string; label: string }[] = [
    { value: 'demo', label: '内置花园示例演出' },
    { value: 'live', label: `当前工作台网格（GEN ${basis.terminalGeneration}）` },
    ...takes.map(take => ({ value: `take:${take.id}`, label: `录制《${take.name}》` })),
  ];

  return <section className="panel ausc-panel" id="auscultation" aria-label="演化信息损耗听诊">
    <div className="section-heading ausc-heading">
      <div>
        <span className="eyebrow">INFORMATION-LOSS AUSCULTATION</span>
        <h2>演化信息损耗听诊</h2>
        <p className="hint">选一段真实演出的末态与规则，为先前若干代设定活格范围；数清有多少不同初态合流到该末态，定位信息在各代何处消失，再把整体与分区的条件熵损耗映射成声部。</p>
      </div>
      <span className={`ausc-hash-badge ${basis.hashVerified ? 'ok' : 'warn'}`}>{basis.sourceKind === 'take' ? (basis.hashVerified ? '录制哈希核验通过' : '录制哈希不符·按规则重算') : basis.sourceKind === 'demo' ? '内置示例·实跑生成' : '工作台当前网格'}</span>
    </div>

    {frozenClip && <div className="ausc-frozen-banner" role="status">
      <strong>旧试听冻结依据：{frozenClip.name}</strong>
      <span>{frozenClip.basis.sourceName} · {frozenClip.basis.size}×{frozenClip.basis.size} · 倒推 {frozenClip.basis.depth} 代 · 范围 {frozenClip.basis.ranges.map(r => `[${r.lo},${r.hi}]`).join(' ')} · 声音 {frozenClip.sound.mode}</span>
      <div className="ausc-frozen-actions">
        <button onClick={() => void playLoss(frozenClip.notes, frozenClip.report)}>重演原声音</button>
        <button onClick={() => loadClipBasis(frozenClip)}>按原依据重建</button>
        <button onClick={() => setFrozenClip(null)}>关闭快照</button>
      </div>
    </div>}

    <div className="ausc-layout">
      <div className="ausc-column">
        <fieldset className="ausc-card">
          <legend><span className="ausc-step">1</span>原依据：真实末态、规则与计数范围</legend>
          <label className="ausc-field">演出来源
            <select aria-label="听诊演出来源" value={sourceChoice} onChange={event => chooseSource(event.target.value)}>
              {sourceOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          {sourceChoice.startsWith('take:') && <label className="ausc-field">末态取哪一帧（该帧输出即末态）
            <select aria-label="选择末态帧" value={frameIndex} onChange={event => chooseFrame(Number(event.target.value))}>
              {takes.find(take => `take:${take.id}` === sourceChoice)?.frames.map((frame, index) =>
                <option key={index} value={index}>第 {frame.generation + 1} 代末态（帧 {index + 1} / {takes.find(take => `take:${take.id}` === sourceChoice)?.frames.length}）{index === (takes.find(take => `take:${take.id}` === sourceChoice)?.frames.length ?? 1) - 1 ? ' · 演出终态' : ''}</option>)}
            </select>
          </label>}
          <div className="ausc-field-row">
            <span className="ausc-field">听诊窗
              <span className="ausc-segmented">{WINDOW_SIZE_OPTIONS.map(n => <button key={n} type="button" className={winSize === n ? 'active' : ''} disabled={running} onClick={() => setWinSize(n)}>{n}×{n}</button>)}</span>
            </span>
            <span className="ausc-field">倒推代数
              <span className="ausc-segmented">{DEPTH_OPTIONS.map(d => <button key={d} type="button" className={depth === d ? 'active' : ''} disabled={running || d > (basis.frameIndex !== undefined ? Math.min(4, basis.frameIndex + 1) : 4)} onClick={() => setDepth(d)}>{d} 代</button>)}</span>
            </span>
          </div>
          <div className="ausc-field-row">
            <label className="ausc-field">窗边界
              <select aria-label="听诊窗边界" value={boundary} disabled={running} onChange={event => setBoundary(event.target.value as WindowBoundary)}>
                <option value="wall">边缘外为空（可送回主网格核验）</option>
                <option value="wrap">窗内环绕</option>
              </select>
            </label>
            <label className="ausc-field">范围参考 ±{margin} 格
              <input aria-label="活格范围参考余量" type="range" min={0} max={6} step={1} value={margin} disabled={running} onChange={event => setMargin(Number(event.target.value))} />
            </label>
          </div>
          <div className="ausc-field-row ausc-anchor-row">
            <label className="ausc-field">窗锚点 X<input aria-label="听诊窗锚点X" type="number" min={0} max={24 - winSize} value={anchorDraft.x} disabled={running} onChange={event => setAnchorDraft(prev => ({ ...prev, x: Number(event.target.value) }))} /></label>
            <label className="ausc-field">窗锚点 Y<input aria-label="听诊窗锚点Y" type="number" min={0} max={24 - winSize} value={anchorDraft.y} disabled={running} onChange={event => setAnchorDraft(prev => ({ ...prev, y: Number(event.target.value) }))} /></label>
            <button type="button" className="ausc-mini-button" disabled={running} onClick={() => rebuildCurrent({ autoAnchor: true })}>自动选最密窗</button>
          </div>

          <div className="ausc-ranges">
            <div className="ausc-ranges-head"><span>先前各代允许的活格数范围（合法初态等概率）</span><span className="mono">窗内 {basis.size * basis.size} 格</span></div>
            {rangeEdits.map((range, j) => {
              const gen = basis.terminalGeneration - basis.depth + j;
              const ref = basis.referencePopulations[j];
              return <div className="ausc-range-row" key={j}>
                <span className="ausc-range-label">第 {gen} 代{j === 0 ? '·初态' : j === basis.depth - 1 ? '·紧邻末态' : ''}</span>
                <input aria-label={`第${gen}代活格下限`} type="number" min={0} max={basis.size * basis.size} value={range.lo} disabled={running} onChange={event => updateRange(j, 'lo', Number(event.target.value))} />
                <span>–</span>
                <input aria-label={`第${gen}代活格上限`} type="number" min={0} max={basis.size * basis.size} value={range.hi} disabled={running} onChange={event => updateRange(j, 'hi', Number(event.target.value))} />
                <span className="ausc-range-ref">真实链参考 {ref ?? '—'} 格</span>
              </div>;
            })}
          </div>
          <div className="ausc-button-row">
            <button type="button" className="ausc-primary" disabled={running} onClick={() => rebuildCurrent({ autoAnchor: false, ranges: rangeEdits })}>应用依据与范围（重置证据）</button>
          </div>
          <p className="hint">规则 B/S 取自所选真实演出；边界按听诊窗模型处理。范围是对每一代状态的硬约束，计数只统计整条 D 代链始终满足范围且合流到末态的初态。</p>
        </fieldset>

        <fieldset className="ausc-card">
          <legend><span className="ausc-step">2</span>计算预算：先上下界，再精算最不确定分区</legend>
          <div className="ausc-budget-row">
            <span>每批预算</span>
            <span className="ausc-segmented wrap">{BUDGET_OPTIONS.map(option => <button key={option.label} type="button" className={budgetUnits === option.units ? 'active' : ''} disabled={running} onClick={() => setBudgetUnits(option.units)}>{option.label}</button>)}</span>
          </div>
          <div className="ausc-button-row">
            <button type="button" className="ausc-primary" disabled={running} onClick={() => void runBatch('auto')}>{runUi.running ? '计算中…' : '开始 / 继续计算批次'}</button>
            <button type="button" disabled={!running} onClick={stopRun}>停止</button>
            <button type="button" disabled={running} onClick={() => void runBatch('partition')}>精算最不确定分区</button>
          </div>
          <div className="ausc-button-row">
            <span className="ausc-sample-label">抽样</span>
            <span className="ausc-segmented">{SAMPLE_COUNT_OPTIONS.map(count => <button key={count} type="button" className={sampleCount === count ? 'active' : ''} disabled={running} onClick={() => setSampleCount(count)}>{count.toLocaleString('zh-CN')}</button>)}</span>
            <button type="button" disabled={running} onClick={() => void runSampling()}>{runUi.sampling ? '抽样中…' : '均匀抽样估数'}</button>
          </div>
          <div className="ausc-progress" aria-live="polite">
            <div className="ausc-progress-track"><div className={runUi.running || runUi.sampling ? 'ausc-progress-fill anim' : 'ausc-progress-fill'} style={{ width: runUi.total > 1 ? `${Math.min(100, (runUi.cursor / runUi.total) * 100)}%` : '0%' }} /></div>
            <div className="ausc-progress-text"><span>{runUi.task}</span><span className="mono">{runUi.message}</span></div>
          </div>
          {sampleEvidence && <div className={`ausc-evidence-chip ${sampleEvidence.kind}`}>
            <strong>抽样估计 ≈ {formatCount(sampleEvidence.value)}</strong>
            <span>95% 近似区间 [{formatCount(sampleEvidence.low)}, {formatCount(sampleEvidence.high)}] · {sampleEvidence.samples} 样本 / {sampleEvidence.hits} 命中 · 种子 {sampleEvidence.seed}</span>
            <em>抽样证据，不是精确计数；没搜索到的前驱不代表不存在。</em>
          </div>}
          <div className="ausc-evidence-table">
            <table>
              <thead><tr><th>范围</th><th>证据</th><th>状态</th></tr></thead>
              <tbody>
                {evidenceList.length === 0 ? <tr><td colSpan={3} className="hint">运行后这里列出全局与各分区的计数证据。</td></tr>
                  : evidenceList.map(item => <tr key={item.scope} className={`ev-${item.kind}`}>
                    <td>{item.label}</td>
                    <td className="mono">
                      {item.kind === 'exact' && <strong>{formatCount(item.value)}</strong>}
                      {item.kind === 'bounds' && <span>[{formatCount(item.low)}, {formatCount(item.high)}]</span>}
                      {item.kind === 'estimate' && <span>≈ {formatCount(item.value)}</span>}
                    </td>
                    <td><span className={`ausc-badge mini ${item.kind}`}>{item.kind === 'exact' ? '精确' : item.kind === 'bounds' ? (item.complete ? '区间' : '上下界') : '抽样'}</span>{item.searched !== undefined && item.total ? <small className="mono"> {formatCount(item.searched)}/{formatCount(item.total)}</small> : null}</td>
                  </tr>)}
              </tbody>
            </table>
          </div>
          <div className="ausc-log">
            <div className="ausc-log-title">证据更新日志（只更新有新证据的范围）</div>
            {log.length === 0 ? <p className="hint">尚无更新。每完成一个预算微块，仅当某范围证据变强时在此记录。</p>
              : <ul>{[...log].reverse().map(entry => <li key={entry.id} className={`log-${entry.tone}`}><time>{entry.at}</time><span>{entry.message}</span></li>)}</ul>}
          </div>
        </fieldset>
      </div>

      <div className="ausc-column">
        <fieldset className="ausc-card ausc-count-card">
          <legend><span className="ausc-step">3</span>合流初态数与信息损耗曲线</legend>
          <div className="ausc-count-hero">
            <div className="ausc-count-number">
              {globalEvidence?.kind === 'exact'
                ? formatCount(globalEvidence.value)
                : globalEvidence
                  ? <span className="ausc-interval">[{formatCount(globalEvidence.low)}<i>–</i>{formatCount(globalEvidence.high)}]</span>
                  : '—'}
              <span className={`ausc-badge ${globalEvidence?.kind === 'exact' ? 'exact' : 'bounds'}`}>{globalEvidence?.kind === 'exact' ? '精确不同初态' : '预算上下界'}</span>
            </div>
            <div className="ausc-range-bar" title="全局计数证据在初代活格范围宇宙中的位置">
              <div className="ausc-range-bar-track" />
              {globalBar && <div className={`ausc-range-bar-fill ${globalBar.exact ? 'exact' : ''}`} style={{ left: `${globalBar.left}%`, width: `${globalBar.width}%` }} />}
            </div>
            <p className="hint">{globalEvidence?.note}</p>
          </div>
          <LossChart report={viewReport} />
          <p className="ausc-where">信息主要消失在 <strong>第 {viewReport?.layers[viewReport.whereLost]?.fromRelative}→{viewReport?.layers[viewReport.whereLost]?.toRelative ?? '?'} 代</strong>（H={formatBits(viewReport?.layers[viewReport.whereLost]?.overall ?? 0)}）；柱高为按状态位数归一的条件熵。{frozenClip ? '（当前为旧试听冻结快照）' : best.channel === 'sample' ? '（当前曲线来自抽样命中链，属抽样证据）' : analyzer.scanDone ? '（精确分布：合法初态等概率）' : '（曲线来自已扫描确认链，完整精算后转为精确值）'}</p>
        </fieldset>

        <fieldset className="ausc-card">
          <legend><span className="ausc-step">4</span>分区关联：共享边界不能直接相乘</legend>
          <div className="ausc-segmented ausc-seam-toggle">
            <button type="button" className={assocAxis === 'vertical' ? 'active' : ''} onClick={() => setAssocAxis('vertical')}>左右分区（纵缝）</button>
            <button type="button" className={assocAxis === 'horizontal' ? 'active' : ''} onClick={() => setAssocAxis('horizontal')}>上下分区（横缝）</button>
          </div>
          <div className="ausc-assoc-metrics">
            <div><span>共有边界格</span><strong>{assoc?.boundaryCellCount ?? analyzer.seam[assocAxis].boundaryGlobal.length}</strong><small>{assoc ? `${formatCount(assoc.boundaryConfigCount)} 种边界赋值` : ''}</small></div>
            <div><span>{assoc?.sideNames[0] ?? 'A 分区'}局部前驱</span><strong>{formatCount(assoc?.sideTotals[0] ?? 0)}</strong><small>{assoc?.sideComplete[0] ? '已精确' : `枚举 ${formatCount(assoc?.sideSearched[0] ?? 0)}/${formatCount(assoc?.sideTotal[0] ?? 0)}`}</small></div>
            <div><span>{assoc?.sideNames[1] ?? 'B 分区'}局部前驱</span><strong>{formatCount(assoc?.sideTotals[1] ?? 0)}</strong><small>{assoc?.sideComplete[1] ? '已精确' : `枚举 ${formatCount(assoc?.sideSearched[1] ?? 0)}/${formatCount(assoc?.sideTotal[1] ?? 0)}`}</small></div>
            <div className="warn"><span>朴素相乘（错误）</span><strong>{formatCount(assoc?.naiveProduct ?? 0)}</strong><small>边界被当成各自独立</small></div>
            <div className="ok"><span>边界相容收缩（正确）</span><strong>{assoc?.contracted !== null && assoc?.contracted !== undefined ? formatCount(assoc.contracted) : '待精算'}</strong><small>Σ_b nA(b)·nB(b)</small></div>
            <div className="warn"><span>凭空多出的初态</span><strong>{assoc?.invented !== null && assoc?.invented !== undefined ? formatCount(assoc.invented) : '—'}</strong><small>{assoc?.incompatFraction !== null && assoc?.incompatFraction !== undefined ? `不相容比例 ${(assoc.incompatFraction * 100).toFixed(1)}%` : '需两侧枚举完成'}</small></div>
            <div><span>分区关联信息</span><strong>{assoc?.associationBits !== null && assoc?.associationBits !== undefined ? `${assoc.associationBits.toFixed(2)} bit` : '—'}</strong><small>log2(朴素/收缩)</small></div>
          </div>
          {assoc?.complete && assoc.histogram.length > 0 && <div className="ausc-hist">
            <div className="ausc-hist-title">相容边界配置 top（键为边界细胞位模式）</div>
            {assoc.histogram.map(row => <div className="ausc-hist-row" key={row.key} title={`边界 ${row.key}：A=${row.sideA}，B=${row.sideB}，相容组合=${row.contracted}`}>
              <span className="mono ausc-hist-key">{row.key.length > 12 ? `${row.key.slice(0, 6)}…${row.key.slice(-4)}` : row.key}</span>
              <div className="ausc-hist-track"><div className="ausc-hist-fill" style={{ width: `${Math.max(2, row.contracted / assocMaxHist * 100)}%` }} /></div>
              <span className="mono">{formatCount(row.contracted)}</span>
            </div>)}
          </div>}
          <p className="hint">两个分区共用缝上的边界细胞：若把各自局部前驱数直接相乘，会把“左分区采用边界 b₁、右分区采用边界 b₂”的不相容配对也算成初态。收缩式只保留同一 b 的配对，整段 D 代链仍由全局扫描保持相容。</p>
        </fieldset>

        <fieldset className="ausc-card">
          <legend><span className="ausc-step">5</span>损耗映射成声部与听诊录制</legend>
          <div className="ausc-sound-controls">
            <span className="ausc-field">映射方式
              <span className="ausc-segmented">{([['pitch', '损耗→音高'], ['dynamics', '损耗→力度'], ['texture', '损耗→织体']] as [LossSoundChoice['mode'], string][]).map(([mode, label]) =>
                <button key={mode} type="button" className={sound.mode === mode ? 'active' : ''} onClick={() => setSound(prev => ({ ...prev, mode }))}>{label}</button>)}</span>
            </span>
            <div className="ausc-field-row">
              <label className="ausc-field">整体主音乐器
                <select aria-label="整体损耗主音乐器" value={sound.overallInstrument} onChange={event => setSound(prev => ({ ...prev, overallInstrument: event.target.value as LossSoundChoice['overallInstrument'] }))}>
                  <option value="bell">钟琴</option><option value="pluck">拨弦</option><option value="bass">低音</option><option value="drum">打击</option>
                </select>
              </label>
              <label className="ausc-field">分区音色
                <select aria-label="分区损耗音色来源" value={sound.useVoiceTimbre ? 'voice' : 'fixed'} onChange={event => setSound(prev => ({ ...prev, useVoiceTimbre: event.target.value === 'voice' }))}>
                  <option value="voice">沿用演出四声部（消亡乐器）</option>
                  <option value="fixed">统一用指定乐器</option>
                </select>
              </label>
              {!sound.useVoiceTimbre && <label className="ausc-field">统一乐器
                <select aria-label="统一分区乐器" value={sound.partitionInstrument} onChange={event => setSound(prev => ({ ...prev, partitionInstrument: event.target.value as LossSoundChoice['partitionInstrument'] }))}>
                  <option value="bell">钟琴</option><option value="pluck">拨弦</option><option value="bass">低音</option><option value="drum">打击</option>
                </select>
              </label>}
            </div>
            <label className="ausc-gain">损耗音量系数<input aria-label="损耗声音音量系数" type="range" min={0.2} max={1.4} step={0.05} value={sound.gainScale} onChange={event => setSound(prev => ({ ...prev, gainScale: Number(event.target.value) }))} /><span>{sound.gainScale.toFixed(2)}</span></label>
            <div className="ausc-mute-row">{basis.voices.map((voice, p) => <label key={p} className={`ausc-mute-chip region-${p}`}><input type="checkbox" checked={!sound.mutedPartitions[p]} onChange={event => setSound(prev => ({ ...prev, mutedPartitions: prev.mutedPartitions.map((muted, i) => i === p ? !event.target.checked : muted) }))} /><i className="voice-dot" style={{ background: ['#367e89', '#d77b60', '#7472a3', '#af8d4e'][p] }} />{voice.name}</label>)}</div>
          </div>
          <div className="ausc-button-row">
            <button type="button" className="ausc-primary" onClick={() => void playLoss()} disabled={playing}>{playing ? '试听中…' : `▶ 试听损耗声音（${pendingNotes.length} 音）`}</button>
            <button type="button" onClick={stopRun}>停止声音</button>
          </div>
          <div className="ausc-clip-record">
            <input aria-label="听诊录制名称" placeholder="给这次听诊起个名字（可选）" value={clipName} maxLength={60} onChange={event => setClipName(event.target.value)} />
            <button type="button" className="ausc-record-btn" onClick={saveClip}>● 录制本次试听（冻结依据与声音）</button>
          </div>
          <div className="ausc-clip-list">
            {clips.length === 0 ? <p className="hint">还没有听诊录制。计算并试听后录制，会保留原末态、规则、计数范围与选中的损耗声音；之后继续计算只更新证据范围，旧试听仍按原依据重演。</p>
              : clips.map(clip => <div className={`ausc-clip-row ${frozenClip?.id === clip.id ? 'frozen' : ''}`} key={clip.id}>
                <span className="ausc-clip-symbol">♫</span>
                <div className="ausc-clip-meta"><strong>{clip.name}</strong><small>{new Date(clip.created).toLocaleString('zh-CN')} · {clip.basis.sourceName} · {clip.notes.length} 音 · {clip.report.layers.length} 代损耗</small></div>
                <button type="button" onClick={() => replayClip(clip)}>重演</button>
                <button type="button" onClick={() => setFrozenClip(clip)}>快照</button>
                <button type="button" onClick={() => loadClipBasis(clip)}>续算</button>
                <button type="button" aria-label={`下载听诊录制${clip.name}`} onClick={() => exportClip(clip)}>下载</button>
                <button type="button" aria-label={`删除听诊录制${clip.name}`} onClick={() => deleteClip(clip.id)}>×</button>
              </div>)}
          </div>
          <div className="recording-footer">
            <button type="button" onClick={() => importInput.current?.click()}>导入听诊录制</button>
            <span role="status">{status}</span>
          </div>
          <input ref={importInput} type="file" hidden accept=".json,application/json" onChange={async event => {
            const file = event.target.files?.[0];
            if (file) await importClipFile(file);
            event.target.value = '';
          }} />
        </fieldset>

        <fieldset className="ausc-card">
          <legend><span className="ausc-step">6</span>具体前驱送回网格核验</legend>
          <p className="hint">下列每一份都是与同一末态相容的具体初态，可送回 24×24 主网格按所选规则重放核验；但任何一份都只是众多合流过去之一，不能当成唯一过去。</p>
          {examples.length === 0 ? <p className="empty-takes">尚未获得具体前驱：运行计算（或抽样）后，命中的初态会列在这里。</p>
            : <div className="ausc-example-list">{examples.slice(0, 8).map(example => {
              const result = verifyMap[example.id];
              return <div className="ausc-example-row" key={example.id}>
                <div className="ausc-example-grids">
                  <MiniGrid grid={example.initialGrid} size={basis.size} cell={basis.size <= 4 ? 10 : 7} />
                  <span className="ausc-chain-arrow">→</span>
                  <div className="ausc-chain-strip">{example.chainGrids.map((grid, j) => <MiniGrid key={j} grid={grid} size={basis.size} cell={4} />)}</div>
                </div>
                <div className="ausc-example-info">
                  <span className={`ausc-badge mini ${example.provenance === 'sample' ? 'estimate' : 'exact'}`}>{example.provenance === 'sample' ? '抽样命中' : analyzer.scanDone ? '精确枚举' : '扫描确认'}</span>
                  <button type="button" className="ausc-mini-button" onClick={() => verifyExample(example)}>送回网格核验</button>
                  {result && <p className={`ausc-verify-result ${result.ok ? 'ok' : 'warn'}`}>{result.detail}</p>}
                </div>
              </div>;
            })}</div>}
          {examples.length > 8 && <p className="hint">仅展示前 8 份具体前驱；计数卡给出全部合流初态的数量或区间。</p>}
        </fieldset>
      </div>
    </div>
  </section>;
}
