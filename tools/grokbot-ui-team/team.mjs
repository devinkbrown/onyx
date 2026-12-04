import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import team from './team.json' with { type: 'json' };
import { validateManifest } from './control_plane.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const mode = process.argv[2] ?? 'check';
if (!['check', 'plan'].includes(mode)) throw new Error('Use check or plan. Remote Grok Bot dispatch is intentionally not implemented here.');

const summary = validateManifest(team);
if (mode === 'check') {
  console.log(JSON.stringify({ status: 'ui-team-manifest-verified', ...summary }, null, 2));
} else {
  const writerOrder = team.bots.filter(bot => bot.mode === 'write').map(bot => ({ key: bot.key, name: bot.name, ownedPaths: bot.ownedPaths }));
  const reviewers = team.bots.filter(bot => bot.mode !== 'write').map(bot => bot.key);
  console.log(JSON.stringify({ status: 'ui-team-plan', team: summary.teamId, provider: summary.grokbot,
    writerOrder, reviewers, qaTesters: summary.qaTesters, codexScope: team.codexPolicy.scope,
    handoff: 'serverBridge -> Codex onyx-server integrator', source: path.join(here, 'team.json') }, null, 2));
}
