#!/usr/bin/env node
import { kotlinSourceSha256 as digest } from '../../../scripts/kotlin-source.mjs';
import { readdirSync, readFileSync, mkdirSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const appRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const repoRoot = resolve(appRoot, '../..');
const legacyRoot = join(repoRoot, 'examples/android');
const parityDir = join(appRoot, 'parity');
const actionPath = join(parityDir, 'actions.json');
const testPath = join(parityDir, 'protocol-tests.json');
const counts = { actions: 154, tests: 84 };

function args() {
  const values = new Map();
  for (const arg of process.argv.slice(3)) {
    const match = /^--([^=]+)(?:=(\d+))?$/.exec(arg);
    if (match) values.set(match[1], match[2] ?? true);
  }
  return values;
}

function files(root, suffix) {
  const output = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(suffix)) output.push(path);
    }
  }
  walk(root);
  return output.sort();
}

function kebab(value) {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1-$2')
    .toLowerCase();
}

function lineAt(source, index) {
  return source.slice(0, index).split('\n').length;
}

function captureActions() {
  const byMethod = new Map();
  const uiRoot = join(legacyRoot, 'app/src/main/java/com/even/kotlin/ui');
  for (const file of files(uiRoot, '.kt')) {
    const source = readFileSync(file, 'utf8');
    const tab = relative(uiRoot, file).split('/').at(-1).replace(/Screen\.kt$/, '').toLowerCase();
    for (const match of source.matchAll(/controller\.([A-Za-z_][A-Za-z0-9_]*)\s*\(/g)) {
      const method = match[1];
      if (!byMethod.has(method)) byMethod.set(method, { method, tab, callers: [] });
      byMethod.get(method).callers.push({
        file: relative(repoRoot, file),
        line: lineAt(source, match.index),
      });
    }
  }
  return [...byMethod.values()]
    .sort((a, b) => a.tab.localeCompare(b.tab) || a.method.localeCompare(b.method))
    .map(({ method, tab, callers }) => ({
      id: `action.${tab}.${kebab(method)}`,
      testID: `action-${tab}-${kebab(method)}`,
      tab,
      legacyHandler: method,
      callers,
    }));
}

function captureTests() {
  const tests = [];
  const testRoot = join(legacyRoot, 'app/src/test/java');
  for (const file of files(testRoot, 'Test.kt')) {
    const source = readFileSync(file, 'utf8');
    const suite = file.split('/').at(-1).replace(/\.kt$/, '');
    for (const match of source.matchAll(/@Test\s+fun\s+(?:`([^`]+)`|([A-Za-z_][A-Za-z0-9_]*))\s*\(/g)) {
      const legacyTest = match[1] ?? match[2];
      tests.push({
        id: `protocol.${kebab(suite)}.${kebab(legacyTest).replace(/\s+/g, '-')}`,
        suite,
        legacyTest,
        file: relative(repoRoot, file),
        line: lineAt(source, match.index),
      });
    }
  }
  return tests.sort((a, b) => a.id.localeCompare(b.id));
}

function capture() {
  if (!existsSync(legacyRoot)) throw new Error('Legacy source is absent; capture is only valid before cutover.');
  const kotlinSourceSha256 = digest(repoRoot);
  const actions = captureActions();
  const tests = captureTests();
  mkdirSync(parityDir, { recursive: true });
  writeFileSync(actionPath, `${JSON.stringify({ kotlinSourceSha256, actions }, null, 2)}\n`);
  writeFileSync(testPath, `${JSON.stringify({ kotlinSourceSha256, tests }, null, 2)}\n`);
  console.log(`captured ${actions.length} actions and ${tests.length} tests at ${kotlinSourceSha256}`);
}

function unique(values, label) {
  const seen = new Set();
  for (const value of values) {
    if (seen.has(value)) throw new Error(`duplicate ${label}: ${value}`);
    seen.add(value);
  }
}

function check() {
  const options = args();
  const expectedActions = Number(options.get('expected-actions') ?? counts.actions);
  const expectedTests = Number(options.get('expected-tests') ?? counts.tests);
  const actions = JSON.parse(readFileSync(actionPath, 'utf8')).actions;
  const tests = JSON.parse(readFileSync(testPath, 'utf8')).tests;
  if (actions.length !== expectedActions) throw new Error(`action count ${actions.length} != ${expectedActions}`);
  if (tests.length !== expectedTests) throw new Error(`test count ${tests.length} != ${expectedTests}`);
  unique(actions.map((action) => action.id), 'action id');
  unique(actions.map((action) => action.testID), 'testID');
  unique(actions.map((action) => action.legacyHandler), 'legacy handler');
  unique(tests.map((test) => test.id), 'protocol test id');
  unique(tests.map((test) => `${test.file}#${test.legacyTest}`), 'legacy test');
  for (const action of actions) {
    if (!action.callers.length) throw new Error(`${action.id} has no legacy caller`);
  }
  const suites = new Set(tests.map((test) => test.file));
  if (suites.size !== 19) throw new Error(`test suite count ${suites.size} != 19`);
  console.log(`PASS: ${actions.length} actions, ${tests.length} tests, ${suites.size} suites mapped`);
}

const command = process.argv[2];
if (command === 'capture') capture();
else if (command === 'check') check();
else throw new Error('usage: node apps/example-react-native/scripts/parity.mjs capture|check [--expected-actions=N] [--expected-tests=N]');
