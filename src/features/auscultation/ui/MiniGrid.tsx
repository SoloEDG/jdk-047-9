interface MiniGridProps {
  grid: number[];
  size: number;
  cell?: number;
  className?: string;
  /** 高亮的目标格（可选，用于核验对比）。 */
  highlight?: number[];
}

/** 听诊面板里的小型 N×N 网格（前驱 / 各代链缩略图）。 */
export function MiniGrid({ grid, size, cell = 9, className, highlight = [] }: MiniGridProps) {
  const highlightSet = new Set(highlight);
  return <div className={`mini-grid ${className ?? ''}`} style={{ gridTemplateColumns: `repeat(${size}, ${cell}px)`, gap: 1 }} aria-label={`${size}乘${size}网格`}>
    {grid.map((value, index) => (
      <span key={index} className={[
        'mini-cell',
        value ? 'alive' : '',
        highlightSet.has(index) ? 'highlight' : '',
      ].join(' ')} style={{ width: cell, height: cell }} />
    ))}
  </div>;
}
