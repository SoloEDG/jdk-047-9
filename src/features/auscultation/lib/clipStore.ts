import type { AuscultationClip, AuscultationBasis, LossReport, BoundaryAssociation, CountEvidence, LossSoundChoice } from '../model/types';

const STORAGE_KEY = 'cellular-band-auscultation-clips-v1';
const MAX_CLIPS = 12;
const MAX_FILE_BYTES = 4_000_000;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isInteger(value) && value >= low && value <= high;
const isFiniteNumber = (value: unknown, low: number, high: number): value is number =>
  typeof value === 'number' && Number.isFinite(value) && value >= low && value <= high;

function validateBasis(value: unknown): asserts value is AuscultationBasis {
  if (!isObject(value)) throw new Error('听诊录制缺少原依据');
  if (typeof value.id !== 'string' || typeof value.sourceName !== 'string' || typeof value.createdAt !== 'string') throw new Error('听诊依据字段损坏');
  if (!isInt(value.size, 2, 12) || !Array.isArray(value.target) || value.target.length !== value.size * value.size) throw new Error('听诊窗尺寸不受支持');
  if (!value.target.every(cell => cell === 0 || cell === 1)) throw new Error('听诊末态网格损坏');
  if (!Array.isArray(value.ranges) || value.ranges.length < 1 || value.ranges.length > 8) throw new Error('计数范围缺失');
  for (const range of value.ranges) {
    if (!isObject(range) || !isInt(range.lo, 0, value.size * value.size) || !isInt(range.hi, 0, value.size * value.size) || range.lo > range.hi) {
      throw new Error('计数范围非法');
    }
  }
  const rule = value.rule;
  if (!isObject(rule) || !Array.isArray(rule.birth) || !Array.isArray(rule.survive) || !['wrap', 'wall'].includes(String(rule.boundary))) {
    throw new Error('听诊依据中的规则非法');
  }
  if (!Array.isArray(value.voices) || value.voices.length !== 4) throw new Error('听诊依据缺少四个声部');
  if (typeof value.bpm !== 'number' || !Number.isFinite(value.bpm)) throw new Error('听诊依据缺少速度');
}

function validateReport(value: unknown): asserts value is LossReport {
  if (!isObject(value) || !Array.isArray(value.layers)) throw new Error('损耗快照损坏');
  for (const layer of value.layers) {
    if (!isObject(layer) || typeof layer.overall !== 'number' || !Array.isArray(layer.partitions)) throw new Error('损耗层数据损坏');
  }
}

function validateSound(value: unknown): asserts value is LossSoundChoice {
  if (!isObject(value) || !['pitch', 'dynamics', 'texture'].includes(String(value.mode))) throw new Error('损耗声音选择损坏');
  if (!Array.isArray(value.mutedPartitions) || value.mutedPartitions.length !== 4) throw new Error('声部静音设置损坏');
}

export function validateClip(value: unknown): asserts value is AuscultationClip {
  if (!isObject(value) || value.version !== 1 || typeof value.id !== 'string' || typeof value.name !== 'string') {
    throw new Error('不是有效的听诊录制文件');
  }
  validateBasis(value.basis);
  validateSound(value.sound);
  validateReport(value.report);
  if (!Array.isArray(value.notes)) throw new Error('听诊声音音符缺失');
  if (value.association !== null && value.association !== undefined && !isObject(value.association)) throw new Error('分区关联快照损坏');
  if (!Array.isArray(value.evidence)) throw new Error('证据范围快照缺失');
}

export function loadClips(): { clips: AuscultationClip[]; error: string } {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { clips: [], error: '' };
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length > MAX_CLIPS) throw new Error('听诊档案无效');
    const clips: AuscultationClip[] = [];
    for (const item of parsed) {
      validateClip(item);
      clips.push(item);
    }
    return { clips, error: '' };
  } catch {
    return { clips: [], error: '本地听诊录制无法读取，可重新导入下载的听诊文件。' };
  }
}

export function persistClips(clips: AuscultationClip[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(clips.slice(0, MAX_CLIPS)));
}

export function parseClip(text: string): AuscultationClip {
  if (text.length > MAX_FILE_BYTES) throw new Error('听诊文件超过 4 MB');
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error('无法读取听诊录制文件'); }
  validateClip(value);
  return value;
}

export function exportClip(clip: AuscultationClip): void {
  const blob = new Blob([JSON.stringify(clip, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = `cellular-loss-${clip.id}.json`;
  anchor.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function createClip(params: {
  name: string;
  basis: AuscultationBasis;
  sound: LossSoundChoice;
  report: LossReport;
  association: BoundaryAssociation | null;
  evidence: CountEvidence[];
  notes: AuscultationClip['notes'];
  exampleCount: number;
}): AuscultationClip {
  return {
    version: 1,
    id: `loss-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
    name: params.name || `听诊 ${new Date().toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })}`,
    created: new Date().toISOString(),
    basis: structuredClone(params.basis),
    sound: structuredClone(params.sound),
    report: structuredClone(params.report),
    association: params.association ? structuredClone(params.association) : null,
    evidence: structuredClone(params.evidence),
    notes: structuredClone(params.notes),
    exampleCount: params.exampleCount,
  };
}

export { isFiniteNumber };
