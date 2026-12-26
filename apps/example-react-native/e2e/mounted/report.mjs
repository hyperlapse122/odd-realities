import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { entries } from '../action-matrix.mjs';

const [destination, ...runs] = process.argv.slice(2);
if (!destination || !runs.length) throw Error('Usage: node report.mjs OUTPUT RUN... (oldest first)');
const history = new Map(entries.map(e => [e.action, {rn: [], lynx: []}]));
function collect(root) {
  const path = join(root, 'report.json');
  if (!existsSync(path)) {
    for (const item of readdirSync(root, {withFileTypes: true})) {
      if (item.isDirectory()) collect(join(root, item.name));
    }
    return;
  }
  const report = JSON.parse(readFileSync(path));
  const framework = /Native action matrix \((rn|lynx)\)/.exec(report.scenario.name)?.[1];
  if (!framework) throw Error('Not a mounted Android report: ' + path);
  const log = join(root, 'interactions.jsonl');
  if (!existsSync(log)) return;
  const taps = new Set();
  const touches = new Map();
  let current;
  for (const line of readFileSync(log, 'utf8').trim().split('\n').filter(Boolean)) {
    const event = JSON.parse(line);
    if (event.action) current = event.action;
    if (event.op === 'touch' && current === event.target && event.ok && event.receipt === current) touches.set(current, event);
    if (event.op === 'tap' && current === event.target && event.ok) taps.add(current);
  }
  for (const step of report.steps) {
    if (step.outcome === 'not_run') continue;
    const evidence = report.matrix.entries[step.id];
    const interaction = step.op === 'expect' ? 'expect' : touches.has(step.id) ? 'touch' : taps.has(step.id) ? 'tap' : 'blocked';
    if (step.outcome === 'passed' && interaction === 'blocked') throw Error('Missing tap: ' + step.id);
    history.get(step.id)[framework].push({
      interaction, touch: touches.get(step.id),
      before: touches.has(step.id) ? join(root, 'device', 'before-' + step.id + '.png') : undefined,
      outcome: step.outcome, plan: evidence.plan, detail: step.detail,
      report: path, screenshot: evidence.attachment && join(root, evidence.attachment),
      evidence: evidence.evidence,
    });
  }
}
for (const run of runs) collect(resolve(run));
const rows = [...history].map(([id, attempts]) => ({id, ...attempts}));
mkdirSync(destination, {recursive:true});
writeFileSync(join(destination,'actions.json'), JSON.stringify(rows, null, 2) + '\n');
const fields = ['interaction','outcome','plan','detail','before','screenshot','report'];
const platforms = ['rn','lynx'];
const table = [['action', ...platforms.flatMap(p => fields.map(f => p + '_' + f))]];
for (const row of rows) table.push([row.id, ...platforms.flatMap(p => fields.map(f => row[p].at(-1)?.[f] ?? ''))]);
writeFileSync(join(destination, 'actions.tsv'), table.map(row => row.map(value => value.replace(/[\t\n\r]/g,' ')).join('\t')).join('\n') + '\n');
for (const p of platforms) {
  const latest = rows.map(row => row[p].at(-1)).filter(Boolean);
  const count = key => Object.fromEntries([...new Set(latest.map(x => x[key]))].map(v => [v,latest.filter(x => x[key] === v).length]));
  console.log(p, latest.length, count('interaction'), count('outcome'), count('plan'));
  if (process.env.MATRIX_TOUCH === '1' && latest.some(x => x.interaction === 'tap')) process.exitCode = 1;
  if (latest.length !== entries.length || latest.some(x => x.outcome !== 'passed')) process.exitCode = 1;
}
for (const row of rows) {
  const [rn, lynx] = platforms.map(p => row[p].at(-1));
  if (rn && lynx && (rn.plan !== lynx.plan || rn.interaction !== lynx.interaction)) {
    console.error('Different Android checks for', row.id);
    process.exitCode = 1;
  }
  for (const result of [rn, lynx]) {
    if (result?.interaction === 'touch' && !existsSync(result.before)) {
      console.error('Missing pre-touch screenshot for', row.id);
      process.exitCode = 1;
    }
    if (result?.outcome === 'passed' && !existsSync(result.screenshot ?? '')) {
      console.error('Missing Android screenshot for', row.id);
      process.exitCode = 1;
    }
  }
}
