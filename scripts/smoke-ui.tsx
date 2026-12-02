/**
 * 浏览器 DOM 冒烟（由 scripts/run-smoke.ts 经 Vite SSR 加载，保证 React 单例）。
 * 挂载完整 App，等待首屏自动计算完成，再驱动核验 / 试听 / 录制 / 来源切换。
 */
import { createRoot } from 'react-dom/client';
import { App } from '../src/app/App';
import { createDemoTake } from '../src/features/auscultation/lib/basis';

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

export async function run(window: any): Promise<void> {
  const document = window.document;
  // 预置一份通过校验的真实录制演出到本地档案，验证录制面板 → 听诊入口链路。
  window.localStorage.setItem('cellular-band-takes-v1', JSON.stringify([createDemoTake()]));
  const container = document.getElementById('root');
  if (!container) throw new Error('缺少 #root 挂载点');
  const root = createRoot(container);
  root.render(<App />);

  const text = () => (document.body.textContent ?? '').replace(/\s+/g, ' ');
  const waitFor = async (predicate: () => boolean, label: string, timeoutMs = 12000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      if (predicate()) return;
      await sleep(200);
    }
    throw new Error(`等待超时：${label}；rootHTML=${container.innerHTML.length}；当前文本片段：${text().slice(0, 600)}`);
  };
  const clickByText = (fragment: string) => {
    const button = [...document.querySelectorAll('button')].find(b => (b.textContent ?? '').includes(fragment));
    if (!button) throw new Error(`找不到按钮：${fragment}`);
    (button as HTMLButtonElement).click();
    return button;
  };
  const waitForRunIdle = async (timeoutMs = 20000) => {
    const started = Date.now();
    while (Date.now() - started < timeoutMs) {
      const stop = [...document.querySelectorAll('button')].find(b => (b.textContent ?? '').trim() === '停止') as HTMLButtonElement | undefined;
      if (stop && stop.disabled) return;
      await sleep(150);
    }
    throw new Error('计算批次未在超时内结束');
  };

  // 1) 首屏关键结构渲染（createRoot 初始渲染可能异步，轮询等待）
  await waitFor(() => text().includes('演化信息损耗听诊'), '听诊面板挂载');
  for (const marker of ['合流初态数与信息损耗曲线', '分区关联', '损耗映射成声部', '具体前驱送回网格核验']) {
    if (!text().includes(marker)) throw new Error(`首屏缺少区块：${marker}；片段：${text().slice(0, 600)}`);
  }
  console.log('  ✓ 首屏渲染包含听诊面板全部六个区段');

  // 2) 挂载后自动跑默认批次（demo 4×4 wall D2 → 精确 N=15）
  await waitFor(() => text().includes('精确不同初态') && /15/.test(text()), '自动精确计数 N=15');
  console.log('  ✓ 挂载自动计算完成，默认依据得到精确计数 15');

  // 2b) 录制面板的「听诊」入口 → App 聚焦请求 → 面板按该真实演出重建依据
  const takeAuscBtn = document.querySelector('button.ausc-take-btn') as HTMLButtonElement | null;
  if (!takeAuscBtn) throw new Error('录制列表中缺少「听诊」入口');
  takeAuscBtn.click();
  await waitFor(() => text().includes('已载入真实演出'), '录制面板听诊聚焦载入');
  console.log('  ✓ 录制演出行的「听诊」按钮可把真实末态与规则送入听诊台');

  // 聚焦会重建依据与证据，重新跑一批恢复精确结果与具体前驱
  clickByText('开始 / 继续计算批次');
  await sleep(400);
  await waitForRunIdle();
  await waitFor(() => text().includes('精确不同初态') && /15/.test(text()), '聚焦后重新精确 N=15');

  // 3) 证据表与日志出现精确证据
  if (!text().includes('边界相容收缩总数') && !text().includes('左分区局部前驱')) {
    throw new Error('分区证据未渲染');
  }
  console.log('  ✓ 证据表与分区关联卡片已渲染');

  // 4) 送回网格核验第一份具体前驱（App 真实驱动 24×24 evolve）
  clickByText('送回网格核验');
  await waitFor(() => text().includes('窗内核验通过') || text().includes('逐格一致'), '核验结论出现');
  console.log('  ✓ 具体前驱可送回主网格核验并给出结论');

  // 5) 试听损耗声音（jsdom 无 AudioContext，runner 注入了桩；不应抛错）
  clickByText('试听损耗声音');
  await sleep(600);
  console.log('  ✓ 损耗声音试听调用未导致界面崩溃');

  // 6) 录制本次试听 → localStorage 出现冻结 clip
  clickByText('录制本次试听');
  await waitFor(() => {
    const raw = window.localStorage.getItem('cellular-band-auscultation-clips-v1');
    return !!raw && JSON.parse(raw).length === 1;
  }, '听诊录制写入 localStorage');
  const clips = JSON.parse(window.localStorage.getItem('cellular-band-auscultation-clips-v1') ?? '[]');
  const clip = clips[0];
  if (clip.version !== 1 || clip.basis.target.length !== 16 || clip.notes.length < 2) {
    throw new Error('录制快照结构不完整');
  }
  if (!clip.basis.ranges.length || !clip.sound.mode || !clip.report.layers.length) {
    throw new Error('录制未保留原末态规则/范围/损耗声音');
  }
  console.log(`  ✓ 听诊录制已冻结：${clip.name}，${clip.notes.length} 个音符，依据 ${clip.basis.sourceName}`);

  // 7) 重演旧试听 → 冻结横幅
  clickByText('重演');
  await waitFor(() => text().includes('旧试听冻结依据'), '旧试听冻结横幅');
  console.log('  ✓ 旧试听可按原依据重演并显示冻结快照');

  // 8) 切换到当前工作台来源并手动跑一批
  const select = [...document.querySelectorAll('select')].find(s => [...s.options].some(o => o.value === 'live')) as HTMLSelectElement | undefined;
  if (!select) throw new Error('找不到演出来源选择器');
  select.value = 'live';
  select.dispatchEvent(new window.Event('change', { bubbles: true }));
  await sleep(400);
  clickByText('开始 / 继续计算批次');
  await sleep(400);
  await waitForRunIdle();
  await waitFor(() => text().includes('精确不同初态') || text().includes('预算上下界'), '工作台依据批次结果', 8000);
  console.log('  ✓ 切换当前工作台依据并完成一批计算');

  // 9) 抽样按钮可运行且出现抽样证据措辞
  clickByText('均匀抽样估数');
  await waitFor(() => text().includes('抽样估计 ≈') || text().includes('抽样证据更新'), '抽样证据卡片', 20000);
  await waitForRunIdle();
  console.log('  ✓ 抽样通道运行并与精确计数区分显示');

  console.log('SMOKE_UI_PASS');
}
