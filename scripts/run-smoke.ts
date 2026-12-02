import { JSDOM } from 'jsdom';
import { createServer } from 'vite';

const dom = new JSDOM('<!doctype html><html><body><div id="root"></div></body></html>', {
  url: 'http://localhost:8047/',
  pretendToBeVisual: true,
});
const { window } = dom;
window.addEventListener('error', event => console.error('WINDOW_ERROR', event.message));
window.addEventListener('unhandledrejection', event => console.error('UNHANDLED_REJECTION', String(event.reason)));
const setGlobal = (name: string, value: unknown) => {
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
};
setGlobal('window', window);
setGlobal('document', window.document);
setGlobal('navigator', window.navigator);
setGlobal('HTMLElement', window.HTMLElement);
setGlobal('Element', window.Element);
setGlobal('Node', window.Node);
setGlobal('Event', window.Event);
setGlobal('MouseEvent', window.MouseEvent);
setGlobal('localStorage', window.localStorage);
setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0));
setGlobal('cancelAnimationFrame', (id: number) => clearTimeout(id));

// 最小 WebAudio 桩：只保证播放调度链路不抛错。
class FakeOscillator {
  type = 'sine';
  frequency = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  onended: (() => void) | null = null;
  connect() { return this; }
  start() {}
  stop() {}
}
class FakeGain {
  gain = { setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
  connect() { return this; }
}
class FakePanner {
  pan = { value: 0 };
  connect() { return this; }
}
(globalThis as unknown as { AudioContext: unknown }).AudioContext = class {
  state = 'running';
  currentTime = 0;
  destination = {};
  resume() { return Promise.resolve(); }
  createOscillator() { return new FakeOscillator(); }
  createGain() { return new FakeGain(); }
  createStereoPanner() { return new FakePanner(); }
};

const server = await createServer({ server: { middlewareMode: true }, logLevel: 'error' });
try {
  const module = await server.ssrLoadModule('/scripts/smoke-ui.tsx');
  await module.run(window);
  console.log('SMOKE_RUNNER_OK');
} catch (error) {
  console.error('SMOKE_RUNNER_FAIL', error);
  process.exitCode = 1;
} finally {
  await server.close();
  process.exit(process.exitCode ?? 0);
}
