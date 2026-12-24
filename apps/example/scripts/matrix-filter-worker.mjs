import { parentPort, workerData } from 'node:worker_threads';

const expression = new RegExp(workerData.pattern);
parentPort.postMessage(workerData.actions.map((action) => expression.test(action)));
