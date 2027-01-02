// Runs route finding off the main server thread, so searches and map tiles stay responsive.
import { parentPort, workerData } from 'node:worker_threads';
import { loadGraph, Router } from './router.mjs';
import { reach } from './reach.mjs';
import { sheet } from './sheet.mjs';
import { locate } from './locate.mjs';
import { MapTiles } from './map-tiles.mjs';
import { ResourceIndex } from './resource-index.mjs';

let router = null, resources = null, tiles = null;
const index = () => (resources ??= ResourceIndex.open(workerData.resourcesDb));
try {
  const t = Date.now();
  router = new Router(loadGraph(workerData.dir));
  parentPort.postMessage({ ready: true, ms: Date.now() - t });
} catch (err) {
  parentPort.postMessage({ ready: false, error: err.message });
}

const tasks = {
  route: ({ points, mode }) => router.route(points, mode),
  reach: (args) => reach(router, index(), args),
  locate: (args) => locate(tiles ??= new MapTiles(workerData.mapFile), args),
  sheet: (args) => sheet(router, index(), args),
};

parentPort.on('message', async ({ id, task, args }) => {
  try {
    parentPort.postMessage({ id, result: await tasks[task](args) });
  } catch (err) {
    parentPort.postMessage({ id, error: err.message, status: err.status || 500 });
  }
});
