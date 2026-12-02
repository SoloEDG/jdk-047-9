import type { Note } from '../../../shared/types';
export interface AudioEngine {
  unlock: () => Promise<void>;
  play: (notes: Note[]) => void;
  stop: () => void;
  dispose: () => void;
}
export function createAudioEngine(): AudioEngine {
  let context: AudioContext | null = null;
  const sources = new Set<OscillatorNode>();
  function stop() {
    for (const source of sources) {
      try { source.stop(); } catch { /* 已结束的音源无需再次停止。 */ }
      source.disconnect();
    }
    sources.clear();
  }
  return {
    async unlock() {
      context ??= new AudioContext();
      if (context.state !== 'running') await context.resume();
    },
    play(notes) {
      if (!context || context.state !== 'running') return;
      const origin = context.currentTime + 0.008;
      for (const note of notes) {
        const source = context.createOscillator();
        const gain = context.createGain();
        const pan = context.createStereoPanner();
        const hz = 440 * 2 ** ((note.midi - 69) / 12);
        source.type = note.instrument === 'bell' ? 'sine' : note.instrument === 'pluck' ? 'triangle' : note.instrument === 'bass' ? 'sawtooth' : 'square';
        source.frequency.setValueAtTime(note.instrument === 'drum' ? 150 : hz, origin + (note.offset ?? 0));
        if (note.instrument === 'drum') source.frequency.exponentialRampToValueAtTime(45, origin + (note.offset ?? 0) + note.duration);
        gain.gain.setValueAtTime(0, origin + (note.offset ?? 0));
        gain.gain.linearRampToValueAtTime(note.gain * 0.055, origin + (note.offset ?? 0) + 0.006);
        gain.gain.exponentialRampToValueAtTime(0.0001, origin + (note.offset ?? 0) + note.duration);
        pan.pan.value = note.pan;
        source.connect(gain).connect(pan).connect(context.destination);
        sources.add(source);
        source.onended = () => { sources.delete(source); source.disconnect(); gain.disconnect(); pan.disconnect(); };
        const startAt = origin + (note.offset ?? 0);
        source.start(startAt);
        source.stop(startAt + note.duration + 0.025);
      }
    },
    stop,
    dispose() { stop(); void context?.close(); context = null; },
  };
}
