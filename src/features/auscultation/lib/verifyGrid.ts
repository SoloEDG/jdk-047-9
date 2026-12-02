import type { CellEvent, Grid } from '../../../shared/types';
import { evolve } from '../../grid/lib/evolve';
import type { AuscultationBasis, VerifyPredecessorResult } from '../model/types';
import { MAIN_GRID_SIZE, cropWindow } from './basis';

export interface MainGridVerification extends VerifyPredecessorResult {
  /** 送回 24×24 主网格重放后的最终网格（用于装载到工作台）。 */
  finalGrid: Grid;
  lastEvents: CellEvent[];
  /** 听诊窗内核（与主网格同一 evolve 实现，尺寸为 N）前向重放结果。 */
  windowFinalGrid: Grid;
}

/**
 * 把一份听诊前驱放回 24×24 主网格：
 *  - wall 窗：把 N×N 前驱放在锚点，其余细胞为空。注意 D>1 时窗外的零细胞
 *    本身也会演化并可能回灌边界，因此主网格裁剪结果与“孤立窗 wall 模型”
 *    可能不同——这正是裁剪模型的边界语境差异，结果中如实区分。
 *  - wrap 窗且 N 整除 24：按锚点相位把前驱周期铺满 24×24，
 *    环绕演化保持 N 周期，裁出的窗与窗内环绕模型逐代一致。
 */
export function buildVerificationGrid(basis: AuscultationBasis, initialGrid: number[]): Grid {
  const main = MAIN_GRID_SIZE;
  const n = basis.size;
  const grid: Grid = new Array<number>(main * main).fill(0);
  if (basis.windowBoundary === 'wrap' && main % n === 0) {
    for (let y = 0; y < main; y++) {
      for (let x = 0; x < main; x++) {
        const lx = (((x - basis.anchorX) % n) + n) % n;
        const ly = (((y - basis.anchorY) % n) + n) % n;
        grid[y * main + x] = initialGrid[ly * n + lx] ?? 0;
      }
    }
  } else {
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        grid[(basis.anchorY + y) * main + (basis.anchorX + x)] = initialGrid[y * n + x] ?? 0;
      }
    }
  }
  return grid;
}

function gridsEqual(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

/**
 * 核验一份具体前驱：
 *  1. 权威核验——用应用同一个 evolve 实现，在 N×N 听诊窗上按所选规则重放 D 代，
 *     与冻结末态逐格比对（计数引擎找到的候选必须通过，这是独立前向复核）；
 *  2. 舞台核验——把前驱送回 24×24 主网格重放 D 代并裁剪比对，
 *     结果受裁剪边界语境影响，mainMatch 单独如实报告。
 */
export function verifyPredecessorOnMainGrid(basis: AuscultationBasis, initialGrid: number[]): MainGridVerification {
  // 1) 听诊窗内的独立前向核验
  let windowGrid: Grid = [...initialGrid];
  for (let step = 0; step < basis.depth; step++) {
    windowGrid = evolve(windowGrid, basis.size, basis.rule).grid;
  }
  const windowMatch = gridsEqual(windowGrid, basis.target);

  // 2) 送回 24×24 主网格的重放（同时把最终网格交给 App 装载到舞台）
  let grid = buildVerificationGrid(basis, initialGrid);
  let lastEvents: CellEvent[] = [];
  for (let step = 0; step < basis.depth; step++) {
    const output = evolve(grid, MAIN_GRID_SIZE, basis.rule);
    grid = output.grid;
    lastEvents = output.events;
  }
  const crop = cropWindow(grid, MAIN_GRID_SIZE, basis.size, basis.anchorX, basis.anchorY);
  const mainMatch = gridsEqual(crop, basis.target);

  let detail: string;
  if (windowMatch && mainMatch) {
    detail = `核验通过：已送回 24×24 主网格按 ${basis.rule.birth.join('')}/${basis.rule.survive.join('')}·${basis.rule.boundary} 重放 ${basis.depth} 代，听诊窗与原末态 ${basis.targetWindowHash} 逐格一致。该前驱是合法过去之一，而非唯一过去。`;
  } else if (windowMatch) {
    detail = `窗内核验通过：用主网格同一演化引擎在 ${basis.size}×${basis.size} 听诊窗重放 ${basis.depth} 代，确能合流到末态 ${basis.targetWindowHash}。已把该前驱与 D 代重放送回 24×24 舞台；主网格裁剪比对${mainMatch ? '一致' : '不一致'}——${basis.windowBoundary === 'wall' && basis.depth > 1 ? '孤立窗的墙边界把窗外视为恒空，而 24 网格窗外细胞会演化并回灌边界，属裁剪语境差异' : '窗边界与 24 网格接缝不同'}。它仍是众多合法初态之一。`;
  } else {
    detail = `窗内复核未通过：该前驱重放 ${basis.depth} 代后与末态 ${basis.targetWindowHash} 不一致，不应作为证据。`;
  }
  return { ok: windowMatch, mainMatch, detail, finalGrid: grid, lastEvents, windowFinalGrid: windowGrid };
}
