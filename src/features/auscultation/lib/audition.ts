import type { Note, Voice } from '../../../shared/types';
import type { LossReport, LossSoundChoice } from '../model/types';
import { clamp01 } from './entropy';

/** 五声音阶（与主映射一致）。 */
const SCALE = [0, 2, 4, 7, 9];
/** 四个象限在立体声场中的声像：左半偏左、右半偏右。 */
export const PARTITION_PAN = [-0.55, 0.55, -0.55, 0.55];
export const DEFAULT_LOSS_SOUND: LossSoundChoice = {
  mode: 'pitch',
  bpm: 108,
  overallInstrument: 'bell',
  useVoiceTimbre: true,
  partitionInstrument: 'pluck',
  gainScale: 1,
  mutedPartitions: [false, false, false, false],
};

function scaleMidi(root: number, normalized: number, octaveLift = false): number {
  const degree = Math.min(SCALE.length - 1, Math.floor(clamp01(normalized) * SCALE.length));
  const octave = octaveLift || normalized > 0.82 ? 12 : 0;
  return Math.min(108, Math.max(24, root + SCALE[degree] + octave));
}

export function phraseDuration(notes: Note[]): number {
  return notes.reduce((max, note) => Math.max(max, (note.offset ?? 0) + note.duration), 0);
}

/**
 * 把各相邻代的条件熵损耗映射成声部：
 *  - 一条“整体损耗主音”（overallInstrument，居中），音高/力度随 H整体；
 *  - 四个分区各一声部，沿用来源演出四声部的根音与消亡乐器（信息消失=消亡），
 *    音高、力度、时值按分区条件熵与所选映射模式变化。
 * 所有时间偏移以秒计，交给 AudioEngine 的 offset 调度。
 */
export function lossToNotes(report: LossReport, choice: LossSoundChoice, voices: Voice[]): Note[] {
  const notes: Note[] = [];
  const eighth = 60 / Math.max(40, Math.min(200, choice.bpm)) / 2;
  for (const layer of report.layers) {
    const t = layer.transition * eighth;
    const overallNorm = layer.overallMax > 0 ? clamp01(layer.overall / layer.overallMax) : 0;
    // 整体损耗主音
    notes.push({
      index: 1000 + layer.transition,
      region: -1, // 整体损耗主音不属于四象限声部
      kind: 'death',
      instrument: choice.overallInstrument,
      midi: scaleMidi(57, overallNorm),
      pan: 0,
      gain: 0.5 * choice.gainScale * (0.28 + 0.72 * overallNorm),
      duration: 0.22 + 0.55 * overallNorm,
      offset: t,
    });
    for (let p = 0; p < 4; p++) {
      const voice = voices[p] ?? voices[0];
      if (choice.mutedPartitions[p] || voice?.muted) continue;
      const maxBits = layer.partitionCells[p] ?? 1;
      const norm = maxBits > 0 ? clamp01(layer.partitions[p] / maxBits) : 0;
      const instrument = choice.useVoiceTimbre ? voice?.death ?? choice.partitionInstrument : choice.partitionInstrument;
      const baseRoot = voice?.root ?? 60;
      let midi = baseRoot + SCALE[layer.transition % SCALE.length];
      let gain = (voice?.gain ?? 0.5) * choice.gainScale * 0.5;
      let duration = 0.16 + 0.2 * norm;
      if (choice.mode === 'pitch') {
        midi = scaleMidi(baseRoot, norm);
        gain = (voice?.gain ?? 0.5) * choice.gainScale * (0.32 + 0.68 * norm);
        duration = 0.18 + 0.42 * norm;
      } else if (choice.mode === 'dynamics') {
        midi = baseRoot + SCALE[(layer.transition + p) % SCALE.length];
        gain = (voice?.gain ?? 0.5) * choice.gainScale * (0.22 + 0.78 * norm);
        duration = 0.14 + 0.16 * norm;
      } else {
        // texture：低损耗短而轻，高损耗延长并叠加八度
        midi = baseRoot + SCALE[layer.transition % SCALE.length];
        gain = (voice?.gain ?? 0.5) * choice.gainScale * (0.3 + 0.7 * norm);
        duration = 0.12 + 0.5 * norm;
        if (norm > 0.55) {
          notes.push({
            index: layer.transition * 10 + p * 2 + 1,
            region: p,
            kind: 'death',
            instrument,
            midi: Math.min(108, midi + 12),
            pan: PARTITION_PAN[p] * 0.6,
            gain: gain * 0.5,
            duration: duration * 0.8,
            offset: t + p * 0.018,
          });
        }
      }
      notes.push({
        index: layer.transition * 10 + p,
        region: p,
        kind: 'death',
        instrument,
        midi,
        pan: PARTITION_PAN[p],
        gain: Math.min(1, gain),
        duration,
        offset: t + p * 0.018,
      });
    }
  }
  return notes.sort((a, b) => (a.offset ?? 0) - (b.offset ?? 0));
}
