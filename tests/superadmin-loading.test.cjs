const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const publicDir = path.join(__dirname, '../public');
const html = fs.readFileSync(path.join(publicDir, 'superadmin.html'), 'utf8');
const source = fs.readFileSync(path.join(publicDir, 'assets/js/superadmin.js'), 'utf8');

test('superadmin bypasses the cached synchronization-enabled entry point', () => {
  const entry = html.match(/<script type="module" src="([^"]*superadmin\.js[^\"]*)"/)[1];
  assert.notEqual(entry, 'assets/js/superadmin.js?v=6');
  assert.ok(fs.existsSync(path.join(publicDir, entry.split('?')[0])));
  assert.doesNotMatch(source, /orca-sync|setupOrcaSync|orcaSync/);
  for (const match of source.matchAll(/from\s+"(\.\/[^"]+)"/g)) {
    assert.ok(fs.existsSync(path.resolve(publicDir, 'assets/js', match[1])), `Missing module: ${match[1]}`);
  }
});

async function runPage(logs, failure) {
  const elements = new Map();
  const makeElement = () => ({
    value: 'all', innerHTML: '', textContent: '', children: [],
    firstElementChild: { outerHTML: '<option value="all">All</option>' },
    addEventListener() {}, appendChild() {}, querySelectorAll() { return []; },
  });
  for (const match of html.matchAll(/\bid="([^"]+)"/g)) elements.set(match[1], makeElement());
  let sessionReads = 0;
  let accountReads = 0;
  const forbidWrite = () => { throw new Error('Firebase writes are prohibited in this test'); };
  const context = {
    document: {
      getElementById: (id) => elements.get(id) || null,
      createElement: makeElement, addEventListener() {}, activeElement: null,
    },
    sessionStorage: { getItem: () => JSON.stringify({ role: 'superadmin', username: 'test' }) },
    window: { location: {} }, console,
    getAllSessionLogs: async () => { sessionReads++; if (failure) throw new Error(failure); return logs; },
    getAllUsers: async () => { accountReads++; return []; },
    createUser: forbidWrite, deleteUser: forbidWrite, deleteSessionLog: forbidWrite, saveStudioCount: forbidWrite,
    subscribeToBranchConfig() {}, populateBranchSelect() {}, populateOrgSelect() {},
    BRANCHES: [], getBranch() {}, applyBranchCounts() {}, lucide: { createIcons() {} },
  };
  // Imports are replaced with local doubles; no Firebase SDK or network is executed.
  vm.runInNewContext(source.replace(/^import .*;\r?\n/gm, ''), context);
  await new Promise((resolve) => setImmediate(resolve));
  return { elements, sessionReads, accountReads };
}

test('page initialization reads and renders session logs without synchronization or writes', async () => {
  const page = await runPage([{ id: 'fixture', branch: 'Bandung', organization: 'ORCA', studio_id: 'Studio 1', brand: 'Test brand', platform: 'Shopee', host_name: 'Test host', facing_camera_pct: 80, speaking_pct: 60 }]);
  assert.equal(page.sessionReads, 1);
  assert.equal(page.accountReads, 1);
  assert.match(page.elements.get('logs-tbody').innerHTML, /Test host/);
  assert.equal(page.elements.get('match-count').textContent, 1);
});

test('an empty result or read failure replaces the loading state', async () => {
  const empty = await runPage([]);
  assert.match(empty.elements.get('logs-tbody').innerHTML, /No sessions match/);
  const failed = await runPage([], 'Test read failure');
  assert.match(failed.elements.get('logs-tbody').innerHTML, /Error loading logs: Test read failure/);
});
