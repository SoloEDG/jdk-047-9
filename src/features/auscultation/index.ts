export { AuscultationPanel } from './ui/AuscultationPanel';
export { LossChart } from './ui/LossChart';
export { MiniGrid } from './ui/MiniGrid';
export { AuscultationAnalyzer } from './lib/analyzer';
export { SeamAnalysis, StripEnumeration } from './lib/partition';
export { mergeEvidence, strengthenEvidence, uncertainty } from './lib/evidence';
export { lossToNotes, DEFAULT_LOSS_SOUND, phraseDuration } from './lib/audition';
export {
  basisFromTake,
  basisFromLive,
  createDemoTake,
  cropWindow,
  bestAnchor,
  BUDGET_OPTIONS,
  WINDOW_SIZE_OPTIONS,
  DEPTH_OPTIONS,
} from './lib/basis';
export { verifyPredecessorOnMainGrid, buildVerificationGrid } from './lib/verifyGrid';
export { createClip, loadClips, persistClips, exportClip, parseClip } from './lib/clipStore';
export { conditionalEntropy, partitionCells } from './lib/entropy';
export { createMaskCA, maskToGrid, gridToMask, popcountMask } from './lib/maskCA';
export type {
  AuscultationBasis,
  AuscultationClip,
  CountEvidence,
  LossReport,
  LayerLoss,
  BoundaryAssociation,
  PredecessorExample,
  LossSoundChoice,
  LayerRange,
  VerifyPredecessorRequest,
  VerifyPredecessorResult,
  WindowBoundary,
} from './model/types';
