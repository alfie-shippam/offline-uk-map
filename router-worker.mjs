// Runs route finding off the main server thread, so searches and map tiles stay responsive.
import { parentPort, workerData } from 'node:worker_threads';
import { loadGraph, Router } from './router.mjs';

let router = null;
try {
  const t = Date.now();
  router = new Router(loadGraph(workerData.dir));
  parentPort.postMessage({ ready: true, ms: Date.now() - t });
} catch (err) {
  parentPort.postMessage({ ready: false, error: err.message });
}

parentPort.on('message', ({ id, points, mode }) => {
  try {
    parentPort.postMessage({ id, result: router.route(points, mode) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message, status: err.status || 500 });
  }
});
