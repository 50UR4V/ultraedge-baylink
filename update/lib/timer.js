// sleep(ms) that keeps its pace when the page's tab is in the background. The flash write waits a few ms after every
// block; with page timers Chrome stretched one write from 92 s to 309 s (bench, TX16S, 2026-12-12 and 2026-12-17).
// `makeWorker` returns a Worker running timer-worker.js. No worker, or one that fails: page timers, slower but correct.
export function steadySleep(makeWorker, pageTimer = (fn, ms) => setTimeout(fn, ms)) {
  let worker = null, next = 1;
  const waiting = new Map();   // id -> { resolve, ms }
  const page = (ms, resolve) => pageTimer(resolve, ms);
  const fallBack = () => {     // whoever still waits gets a page timer; nobody is left hanging
    worker = null;
    for (const w of waiting.values()) page(w.ms, w.resolve);
    waiting.clear();
  };
  try {
    worker = makeWorker();
    worker.onmessage = (e) => { const w = waiting.get(e.data); if (w) { waiting.delete(e.data); w.resolve(); } };
    worker.onerror = fallBack;
  } catch { worker = null; }
  return (ms) => new Promise((resolve) => {
    if (!worker) { page(ms, resolve); return; }
    const id = next++;
    waiting.set(id, { resolve, ms });
    worker.postMessage({ id, ms });
  });
}
