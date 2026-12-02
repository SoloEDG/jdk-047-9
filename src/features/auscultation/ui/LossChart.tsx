import type { LossReport } from '../model/types';
import { normalizeEntropy } from '../lib/entropy';

const REGION_COLORS = ['#367e89', '#d77b60', '#7472a3', '#af8d4e'];
const OVERALL_COLOR = '#314b66';

interface Props { report: LossReport | null }

/** 相邻代条件熵损耗图：深蓝柱=整体 H(早|晚)，四色柱=四象限分区损耗（均按自身状态位数归一）。 */
export function LossChart({ report }: Props) {
  const width = 560;
  const height = 210;
  const padLeft = 34;
  const padRight = 12;
  const padTop = 18;
  const padBottom = 34;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  if (!report || report.layers.length === 0) {
    return <div className="loss-chart-empty">建立依据并运行计算后，这里会画出各代的信息损耗曲线。</div>;
  }
  const groups = report.layers.length;
  const groupW = plotW / groups;
  const barW = Math.min(15, groupW / 6);
  const y = (norm: number) => padTop + plotH * (1 - Math.min(1, Math.max(0, norm)));
  return <svg className="loss-chart" viewBox={`0 0 ${width} ${height}`} role="img" aria-label="各代条件熵损耗柱状图">
    {[0, 0.25, 0.5, 0.75, 1].map(tick => (
      <g key={tick}>
        <line x1={padLeft} x2={width - padRight} y1={y(tick)} y2={y(tick)} stroke="#dfe4e9" strokeDasharray={tick === 0 ? '' : '3 5'} />
        <text x={padLeft - 6} y={y(tick) + 3} textAnchor="end" className="chart-axis">{tick === 0 ? '0' : tick.toFixed(2)}</text>
      </g>
    ))}
    {report.layers.map((layer, j) => {
      const gx = padLeft + groupW * j;
      const overallNorm = normalizeEntropy(layer.overall, layer.overallMax);
      const isWhere = j === report.whereLost;
      const bars: { norm: number; raw: number; color: string; key: string; x: number }[] = [
        { norm: overallNorm, raw: layer.overall, color: OVERALL_COLOR, key: 'overall', x: gx + groupW / 2 - barW * 2.6 },
        ...layer.partitions.map((value, p) => ({
          norm: normalizeEntropy(value, layer.partitionCells[p] ?? 1),
          raw: value,
          color: REGION_COLORS[p],
          key: `p${p}`,
          x: gx + groupW / 2 - barW * 1.6 + p * barW * 1.15,
        })),
      ];
      return <g key={layer.transition}>
        {isWhere && <rect x={gx + 2} y={padTop - 6} width={groupW - 4} height={plotH + 12} rx={6} fill="#d77b60" opacity={0.08} stroke="#d77b60" strokeDasharray="4 4" />}
        {bars.map(bar => <rect key={bar.key} x={bar.x} y={y(bar.norm)} width={barW} height={padTop + plotH - y(bar.norm)} rx={2} fill={bar.color}>
          <title>{`${bar.key === 'overall' ? '整体' : `分区${bar.key[1]}`} · ${layer.fromRelative}→${layer.toRelative} 代 · ${bar.raw.toFixed(3)} bit（归一 ${bar.norm.toFixed(2)}）`}</title>
        </rect>)}
        <text x={gx + groupW / 2} y={height - 14} textAnchor="middle" className={`chart-label ${isWhere ? 'chart-where' : ''}`}>{`${layer.fromRelative}→${layer.toRelative}`}</text>
        {isWhere && <text x={gx + groupW / 2} y={padTop - 9} textAnchor="middle" className="chart-where-tag">损耗最大</text>}
      </g>;
    })}
    <text x={padLeft} y={12} className="chart-title">条件熵 H(较早代 | 较晚代) · 归一化</text>
  </svg>;
}
