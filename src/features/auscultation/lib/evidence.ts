import type { CountEvidence, EvidenceLogEntry } from '../model/types';
import { formatCount } from './entropy';

let logSeq = 0;
export function makeLogEntry(scope: string, message: string, tone: EvidenceLogEntry['tone']): EvidenceLogEntry {
  logSeq += 1;
  return { id: `ev-${Date.now().toString(36)}-${logSeq}`, at: new Date().toLocaleTimeString('zh-CN', { hour12: false }), scope, message, tone };
}

export interface MergeResult {
  map: Record<string, CountEvidence>;
  entries: EvidenceLogEntry[];
}

/**
 * 把新一轮证据合并进既有证据图。
 *
 * 关键规则：
 *  - exact 永远不被 bounds/estimate 降级；
 *  - 两条保证区间取交（都 bracket 真值，交集仍合法），端点只向中间收紧；
 *  - 抽样估计走独立 scope，绝不覆盖精确/区间计数，也不据此宣布“不存在”；
 *  - 只有真正变强的 scope 才产生日志（“只更新有新证据的范围”）。
 */
export function mergeEvidence(previous: Record<string, CountEvidence>, incoming: CountEvidence[]): MergeResult {
  const map = { ...previous };
  const entries: EvidenceLogEntry[] = [];
  for (const next of incoming) {
    const prev = map[next.scope];
    const merged = strengthen(prev, next);
    map[next.scope] = merged.evidence;
    if (merged.message) entries.push(makeLogEntry(next.scope, merged.message, merged.tone));
  }
  return { map, entries };
}

function summarize(next: CountEvidence): string {
  if (next.kind === 'exact') return `精算确数 ${formatCount(next.value)}`;
  if (next.kind === 'estimate') {
    return `抽样估计 ${formatCount(next.value)}（${next.samples ?? 0} 样本 / ${next.hits ?? 0} 命中，非精确计数）`;
  }
  return `保证区间 [${formatCount(next.low)}, ${formatCount(next.high)}]`;
}

export function strengthenEvidence(prev: CountEvidence | undefined, next: CountEvidence): { evidence: CountEvidence; message: string | null; tone: EvidenceLogEntry['tone'] } {
  return strengthen(prev, next);
}

function strengthen(prev: CountEvidence | undefined, next: CountEvidence): { evidence: CountEvidence; message: string | null; tone: EvidenceLogEntry['tone'] } {
  if (!prev) {
    return { evidence: next, message: `建立「${next.label}」证据：${summarize(next)}`, tone: next.kind === 'estimate' ? 'sample' : next.kind };
  }
  if (next.kind === 'exact') {
    if (prev.kind === 'exact' && prev.value === next.value) return { evidence: { ...next, updatedAt: prev.updatedAt }, message: null, tone: 'exact' };
    return { evidence: next, message: `「${next.label}」精算完成：${formatCount(next.value)}`, tone: 'exact' };
  }
  if (next.kind === 'estimate') {
    const changed = prev.kind !== 'estimate' || prev.samples !== next.samples || prev.hits !== next.hits;
    return {
      evidence: next,
      message: changed ? `抽样证据更新：${next.samples} 样本 / ${next.hits} 命中 → 估计 ${formatCount(next.value)}（抽样，未搜到不等于不存在）` : null,
      tone: 'sample',
    };
  }
  // next.kind === 'bounds'
  if (prev.kind === 'exact') return { evidence: prev, message: null, tone: 'bounds' };
  const low = Math.max(prev.low ?? 0, next.low ?? 0);
  const high = Math.min(prev.high ?? Number.POSITIVE_INFINITY, next.high ?? Number.POSITIVE_INFINITY);
  const searched = next.searched ?? prev.searched;
  const total = next.total ?? prev.total;
  const changed = prev.kind !== 'bounds' || (prev.low ?? 0) !== low || (prev.high ?? Infinity) !== high || prev.complete !== next.complete;
  const evidence: CountEvidence = {
    ...next,
    kind: 'bounds',
    low,
    high,
    searched,
    total,
    updatedAt: next.updatedAt,
  };
  if (!changed) return { evidence, message: null, tone: 'bounds' };
  return {
    evidence,
    message: `「${next.label}」范围收紧：[${formatCount(prev.low)}, ${formatCount(prev.high)}] → [${formatCount(low)}, ${formatCount(high)}]${searched !== undefined && total ? `（已评估 ${formatCount(searched)}/${formatCount(total)}）` : ''}`,
    tone: 'bounds',
  };
}

/** 区间不确定度（归一化宽度），用于挑选“最不确定的分区”。 */
export function uncertainty(evidence: Pick<CountEvidence, 'kind'> & Partial<Pick<CountEvidence, 'low' | 'high' | 'value'>> | undefined): number {
  if (!evidence) return 1;
  if (evidence.kind === 'exact') return 0;
  if (evidence.kind === 'estimate') {
    if (evidence.low !== undefined && evidence.high !== undefined && evidence.value) {
      return Math.min(1, (evidence.high - evidence.low) / Math.max(1, evidence.value));
    }
    return 0.5;
  }
  const low = evidence.low ?? 0;
  const high = evidence.high ?? 0;
  return high <= low ? 0 : Math.min(1, (high - low) / Math.max(1, high));
}
