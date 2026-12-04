import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import team from './team.json' with { type: 'json' };
import queue from './WORK_QUEUE.json' with { type: 'json' };
import { validateManifest, validateWorkQueue } from './control_plane.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] ?? 'check';
if (!['check', 'plan'].includes(mode)) throw new Error('Use check or plan. Queue is offline and does not dispatch Grokbot.');

const teamSummary = validateManifest(team);
const queueSummary = validateWorkQueue(queue, team);
const next = queue.items.filter(item => item.status === 'queued').slice(0, 6);
if (mode === 'check') {
  console.log(JSON.stringify({ status: 'grokbot-ui-queue-verified', team: teamSummary, queue: queueSummary }, null, 2));
} else {
  console.log(JSON.stringify({ status: 'grokbot-ui-queue-plan', owner: queue.owner,
    active: queue.items.filter(item => item.status === 'active'),
    next, excludedBots: queue.excludedBots,
    usagePolicy: queue.usagePolicy,
    source: path.join(here, 'WORK_QUEUE.json') }, null, 2));
}
