const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const { patchChunk, CHUNKS, MARK, patchApp, APP_CHUNK, APP_MARK, CHUNK_LAYERS, APP_LAYERS, RACE_MARK, patchTrend, TREND_CHUNK, TREND_LAYERS, AUTH_MARK, KICK_MARK,
  patchLogin, LOGIN_CHUNK, LOGIN_LAYERS, ONBOARD_MARK,
  KICK2_MARK, KICK3_MARK, SESSION_MARK, POINTS_MARK, POINTS_EMPTY_MSG, LOW_POINTS_MSG, PROFILE_MARK, INDEX_LOCATOR,
  patchShop, SHOP_CHUNKS, SHOP_MARK, SHOP_BLOCKED_MSG, patchMisc, MISC_CHUNKS, CODE_MARK, NOCODE_MARK, NOCODE_MENU_M,
  NOMISS_MARK, NOMISS_MENU, NOMISS_AI_CHUNK, SITE_MARK, SITE_URL, SITE_AI_CHUNKS, NOSITE_MARK, CONTACT_MARK, CONTACT_KEYS, CONTACT_DEFAULTS, TEXTS_MARK, STATEMENT_KEY, STATEMENT_DEFAULT, RULES_MARK, RULES_PAGES, rulesDefault } = require('../scripts/patch-ds-client.js');
const { render: renderRules } = require('../scripts/extract-rules-texts.js');
const dsSources = require('../client/ds-sources.js');

const DIR = path.join(__dirname, '..', 'client', 'js');

// 在 vm 里执行 chunk，截获每个模块交给 eval 的源码（不真正执行页面逻辑）
function evalSources(raw) {
  const captured = [];
  const window = { webpackJsonp: [] };
  const ctx = vm.createContext({ window, eval: (s) => { captured.push(s); } });
  new vm.Script(raw).runInContext(ctx);
  const req = Object.assign(() => ({}), { r() {}, d() {}, n: () => () => ({}) });
  for (const fn of Object.values(window.webpackJsonp[0][1])) {
    try { fn.call({}, { exports: {} }, {}, req); } catch (e) { /* 只关心 eval 源码 */ }
  }
  return captured;
}

// 把页面模块源码当作 webpack 模块执行，拿到组件选项（methods 可直接 call 到假的 this 上）。
// 未关心的依赖一律给一个「什么都能点、什么都能调」的桩；window 是模块函数的形参，可以注入假的 dsSources
function anyStub() {
  const f = function () { return anyStub(); };
  return new Proxy(f, {
    get(t, k) {
      if (k === Symbol.toPrimitive) return () => '';
      if (k === 'then') return undefined;
      return anyStub();
    },
    apply() { return anyStub(); },
    construct() { return anyStub(); },
  });
}
function loadComponent(src, { modules = {}, window = {}, globals = {} } = {}) {
  const fn = new vm.Script('(function(module, __webpack_exports__, __webpack_require__, window){' + src + '\n})')
    .runInNewContext(Object.assign({ console }, globals));
  const exp = {};
  const all = Object.assign({ '2877': { a: (o) => ({ exports: o, options: o }) } }, modules); // componentNormalizer
  const req = Object.assign((id) => (id in all ? all[id] : anyStub()), {
    r() {}, d(e, n, g) { Object.defineProperty(e, n, { get: g, enumerable: true }); },
    n: (m) => { const g = () => m; g.a = m; return g; },
  });
  fn({ exports: exp }, exp, req, Object.assign({ electron: { ipcRenderer: { send() {}, on() {} } } }, window));
  return exp.default;
}
const pageSource = (name) => evalSources(fs.readFileSync(path.join(DIR, name), 'utf8')).find((s) => s.includes('switchCode(index) {'));
const tick = () => new Promise((r) => setImmediate(r));
// vm 里创建的对象/数组原型属于另一个 realm，比较前转成本 realm 的普通 JSON 值
const plain = (x) => JSON.parse(JSON.stringify(x));
const API_URL = 'https://lottery.jh8.ai/api';
const SRV = (key) => `${API_URL}/ds/${key}/draw-result`;

const NEEDLES = [
  'dsLoad(first) {',
  'dsInit() {',
  'this.dsInit();',
  'window.dsSources.optKey(this.options[index]) != window.dsSources.optKey({ value: this.codeId, requestUrl: this.requestUrl })',
  "this.requestUrl = this.options[index].requestUrl;\n        this.num = '';",
  'JSON.stringify(window.dsSources.persistable(this.options))',
  "return [!scope.row.server && scope.row.value != '11001'",
  'window.dsSources.dotColor(item)',
  'clearInterval(this.dsTimer);',
];

for (const name of CHUNKS) {
  const file = path.join(DIR, name);

  test(`${name}: 已打补丁且再次运行不变（幂等）`, () => {
    const raw = fs.readFileSync(file, 'utf8');
    for (const l of CHUNK_LAYERS) {
      if (l.only && !l.only.includes(name)) assert.ok(!raw.includes(l.mark), `不应有补丁层 ${l.mark}`);
      else assert.ok(raw.includes(l.mark), `缺少补丁层 ${l.mark}`);
    }
    assert.strictEqual(patchChunk(raw, name), raw);
  });

  test(`${name}: 全部模块源码语法有效，页面模块含补丁逻辑`, () => {
    const srcs = evalSources(fs.readFileSync(file, 'utf8'));
    assert.ok(srcs.length > 10);
    for (const s of srcs) new vm.Script(s);          // 编码出错会在这里抛 SyntaxError
    const page = srcs.find((s) => s.includes('switchCode(index) {'));
    for (const n of NEEDLES) assert.ok(page.includes(n), `缺少: ${n}`);
    assert.strictEqual(page.split('JSON.stringify(window.dsSources.persistable(this.options))').length - 1, 2);
  });
}

test('锚点不匹配时报错，而不是静默跳过', () => {
  assert.throws(() => patchChunk("eval('switchCode(index) {')", CHUNKS[0]), /命中 0 次/);
  // v1 已打、后续层锚点缺失：同样报错而不是跳过
  assert.throws(() => patchChunk("eval('switchCode(index) {/* ds-patch v1 */')", CHUNKS[0]), /命中 0 次/);
  // race 层锚点缩进按文件名确定，未知 chunk 直接报错
  const preRace = CHUNK_LAYERS.slice(0, CHUNK_LAYERS.findIndex((l) => l.mark === RACE_MARK)).map((l) => l.mark).join('');
  assert.throws(() => patchChunk(`eval('switchCode(index) {${preRace}')`, 'chunk-unknown.js'), /未知 chunk/);
  assert.throws(() => patchChunk(`eval('switchCode(index) {${preRace}')`, CHUNKS[1]), /命中 0 次/);
});

// ---- keep v1：服务端列表拉取失败（null）时保留现有下拉项与选中项 ----
function dsLoadHarness(name, fetchResult) {
  const sent = [];
  const h = { result: fetchResult };
  const comp = loadComponent(pageSource(name), {
    modules: { f121: { apiURL: API_URL } },
    window: {
      dsSources: Object.assign({}, dsSources, { fetchServer: async () => h.result }),
      electron: { ipcRenderer: { send: (...a) => sent.push(a), on() {} } },
    },
    globals: { localStorage: { getItem: () => 'TOK' }, setInterval: () => 0, clearInterval() {} },
  });
  const local = { value: '9', label: '我的源', requestUrl: 'https://x.example/api' };
  const server = dsSources.toOption({ source: 'qqtj', sourceName: '全球统计', code: '6001', name: '哈希分分彩', status: 'ok' }, API_URL);
  const vmThis = {
    options: [server, local], codeId: server.value, codeName: server.label, requestUrl: server.requestUrl, catId: 'hash',
    typeId: 'TYPE', pageId: 'PAGE', num: { expect: '1' }, opened: 0,
    showOpenNum() { this.opened++; },
  };
  return Object.assign(h, { comp, vmThis, server, local, sent });
}
// 关闭子窗口（走势/遗漏/K线）时用的 id：运动会按 pageId，其余按 typeId（与各自 switchCode 一致）
const CHILD_ID = { 'chunk-b7e0f68a.59391aa2.js': 'TYPE', 'chunk-50732e0a.702f76ce.js': 'TYPE', 'chunk-60235acf.b3ce76aa.js': 'PAGE' };
const closes = (sent) => sent.filter((a) => a[0] === 'closeChildWindow').map((a) => plain(a[1]));

for (const name of CHUNKS) {
  test(`${name}: dsLoad 在 fetchServer 失败（null）时保留下拉项与选中项`, async () => {
    for (const first of [true, false]) {
      const { comp, vmThis, server, local } = dsLoadHarness(name, null);
      await comp.methods.dsLoad.call(vmThis, first);
      assert.deepStrictEqual(vmThis.options, [server, local]);
      assert.strictEqual(vmThis.codeId, server.value);
      assert.strictEqual(vmThis.requestUrl, server.requestUrl);
      assert.strictEqual(vmThis.opened, 0);
    }
  });

  test(`${name}: dsLoad 成功拿到空列表时照常合并（去掉旧服务端项）`, async () => {
    const { comp, vmThis, local } = dsLoadHarness(name, []);
    vmThis.codeId = local.value; vmThis.requestUrl = local.requestUrl;
    await comp.methods.dsLoad.call(vmThis, false);
    assert.deepStrictEqual(vmThis.options, [local]);
  });
}

// ---- reselect v1：选中的服务端源被后台停用/删除后，刷新时切到 options[0] ----
const ITEM2 = { source: 'qkltj', sourceName: '区块链统计', code: '6001', name: '哈希分分彩', status: 'ok' };
for (const name of CHUNKS) {
  test(`${name}: dsLoad(false) 发现选中的服务端源已消失 → 切到 options[0] 并刷新开奖`, async () => {
    const { comp, vmThis } = dsLoadHarness(name, [ITEM2]);
    await comp.methods.dsLoad.call(vmThis, false);
    const first = dsSources.toOption(ITEM2, API_URL);
    assert.deepStrictEqual(vmThis.options[0], first);
    assert.strictEqual(vmThis.codeId, first.value);
    assert.strictEqual(vmThis.codeName, first.label);
    assert.strictEqual(vmThis.requestUrl, first.requestUrl);
    assert.strictEqual(vmThis.num, '');
    assert.strictEqual(vmThis.opened, 1);
  });

  test(`${name}: dsLoad(false) 服务端列表清空但有本地源 → 切到本地源；全空 → 保持不动`, async () => {
    let h = dsLoadHarness(name, []);
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, h.local.requestUrl);
    assert.strictEqual(h.vmThis.opened, 1);
    h = dsLoadHarness(name, []);
    h.vmThis.options = [h.server];
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.deepStrictEqual(h.vmThis.options, []);
    assert.strictEqual(h.vmThis.requestUrl, h.server.requestUrl);
    assert.strictEqual(h.vmThis.opened, 0);
  });

  test(`${name}: dsLoad(false) 选中项仍在 / 选中的是本地源 → 不切换`, async () => {
    let h = dsLoadHarness(name, [{ ...ITEM2 }, { source: 'qqtj', sourceName: '全球统计', code: '6001', name: '哈希分分彩', status: 'error' }]);
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, h.server.requestUrl);
    assert.strictEqual(h.vmThis.opened, 0);
    h = dsLoadHarness(name, [ITEM2]);
    Object.assign(h.vmThis, { codeId: h.local.value, codeName: h.local.label, requestUrl: h.local.requestUrl });
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, h.local.requestUrl);
    assert.strictEqual(h.vmThis.opened, 0);
  });
}

// ---- close v1：reselect 切走时关闭绑定旧源的子窗口（首次自动选择不关）----
for (const name of CHUNKS) {
  test(`${name}: reselect 切走时发送 closeChildWindow（id 与 switchCode 一致）`, async () => {
    const h = dsLoadHarness(name, [ITEM2]);
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, dsSources.toOption(ITEM2, API_URL).requestUrl);
    assert.deepStrictEqual(closes(h.sent), [{ id: CHILD_ID[name] }]);
  });

  test(`${name}: 首次加载自动选择 / 无需切换时不发送 closeChildWindow`, async () => {
    let h = dsLoadHarness(name, [ITEM2]);
    Object.assign(h.vmThis, { options: [], codeId: null, codeName: '', requestUrl: null });
    await h.comp.methods.dsLoad.call(h.vmThis, true);
    assert.strictEqual(h.vmThis.requestUrl, dsSources.toOption(ITEM2, API_URL).requestUrl);
    assert.strictEqual(h.vmThis.opened, 1);
    assert.deepStrictEqual(closes(h.sent), []);
    h = dsLoadHarness(name, [ITEM2, { ...ITEM2, source: 'qqtj', sourceName: '全球统计' }]);
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.opened, 0);
    assert.deepStrictEqual(closes(h.sent), []);
  });
}

// ---- autopick v1：首次自动选择改由组件标记控制，首次拉取失败后后续成功的刷新仍会补做 ----
function emptyHarness(name, result) {
  const h = dsLoadHarness(name, result);
  Object.assign(h.vmThis, { options: [], codeId: null, codeName: '请选择', requestUrl: null });
  return h;
}
for (const name of CHUNKS) {
  test(`${name}: 首次拉取失败 → 之后 dsLoad(false) 成功时补做首次自动选择，且只做一次`, async () => {
    const h = emptyHarness(name, null);
    await h.comp.methods.dsLoad.call(h.vmThis, true);
    assert.strictEqual(h.vmThis.requestUrl, null);
    h.result = [ITEM2];
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    const first = dsSources.toOption(ITEM2, API_URL);
    assert.strictEqual(h.vmThis.codeId, first.value);
    assert.strictEqual(h.vmThis.requestUrl, first.requestUrl);
    assert.strictEqual(h.vmThis.opened, 1);
    assert.deepStrictEqual(closes(h.sent), []);                // 自动选择不关子窗口
    h.result = [{ ...ITEM2, source: 'qqtj', sourceName: '全球统计' }, ITEM2];
    await h.comp.methods.dsLoad.call(h.vmThis, false);         // 已自动选过、选中项仍在 → 不再动
    assert.strictEqual(h.vmThis.requestUrl, first.requestUrl);
    assert.strictEqual(h.vmThis.opened, 1);
  });

  test(`${name}: 首次加载成功照常自动选择；之后用户回到「未选择」也不会再自动选`, async () => {
    const h = emptyHarness(name, [ITEM2]);
    await h.comp.methods.dsLoad.call(h.vmThis, true);
    assert.strictEqual(h.vmThis.opened, 1);
    Object.assign(h.vmThis, { codeId: null, requestUrl: null });
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, null);
    assert.strictEqual(h.vmThis.opened, 1);
  });

  test(`${name}: 有本地源或已有选中项时 dsLoad(false) 不做首次自动选择`, async () => {
    let h = emptyHarness(name, [ITEM2]);
    h.vmThis.options = [h.local];
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, null);
    assert.strictEqual(h.vmThis.opened, 0);
    h = emptyHarness(name, [ITEM2]);
    h.vmThis.requestUrl = 'https://other.example/api';         // 已选了某个（非服务端）源
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, 'https://other.example/api');
    assert.strictEqual(h.vmThis.opened, 0);
  });
}

// ---- autopick-once v1：首次成功拉取（无论是否选中）即用掉自动选择机会；失败（null）不算 ----
for (const name of CHUNKS) {
  test(`${name}: 首次成功拉取为空列表 → 之后有了服务端源也不自动选`, async () => {
    const h = emptyHarness(name, []);
    await h.comp.methods.dsLoad.call(h.vmThis, true);
    h.result = [ITEM2];
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, null);
    assert.strictEqual(h.vmThis.opened, 0);
    assert.deepStrictEqual(closes(h.sent), []);
  });

  test(`${name}: 首次成功拉取时有本地源 → 之后本地源没了、停在内置源上也不自动选`, async () => {
    const h = emptyHarness(name, [ITEM2]);
    h.vmThis.options = [h.local];
    await h.comp.methods.dsLoad.call(h.vmThis, true);
    assert.strictEqual(h.vmThis.opened, 0);
    h.vmThis.options = h.vmThis.options.filter((o) => o.server);   // 用户删掉了全部本地源
    Object.assign(h.vmThis, { codeId: '6003', requestUrl: null });
    await h.comp.methods.dsLoad.call(h.vmThis, false);
    assert.strictEqual(h.vmThis.requestUrl, null);
    assert.strictEqual(h.vmThis.opened, 0);
  });
}

// ---- race v1：showOpenNum 的响应回来时若已切换数据源，丢弃旧响应 ----
function openNumHarness(name) {
  const pending = [];
  const call = (api) => (params) => new Promise((resolve) => pending.push({ api, params, resolve }));
  const softNum = { t: call('topRows'), j: call('mantissaTopRows') };
  const comp = loadComponent(pageSource(name), { modules: { b456: softNum, f121: { apiURL: API_URL } } });
  const vmThis = {
    codeId: '6001', requestUrl: SRV('qqtj'), qitwId: null, num: {}, numList: [], numArr: [],
    drawer: false, titleId: 0, saveConditionUtils: [], typeId: 'hash5', pageId: 'p',
  };
  const DRAW = { code: 0, data: [{ expect: '202610050001', opennumber: '1,2,3,4,5', lottoId: '6001' }] };
  return { comp, vmThis, pending, DRAW };
}

for (const name of CHUNKS) {
  test(`${name}: showOpenNum 请求期间切换了数据源 → 丢弃旧响应`, async () => {
    for (const change of [{ codeId: '6002' }, { requestUrl: SRV('qkltj') }]) {
      const { comp, vmThis, pending, DRAW } = openNumHarness(name);
      comp.methods.showOpenNum.call(vmThis);
      assert.strictEqual(pending.length, 1);
      assert.strictEqual(pending[0].params.rows, 2);
      Object.assign(vmThis, change);
      pending[0].resolve(DRAW);
      await tick();
      assert.deepStrictEqual(vmThis.num, {}, `切换 ${JSON.stringify(change)} 后不应写入旧响应`);
      assert.deepStrictEqual(vmThis.numList, []);
    }
  });

  test(`${name}: showOpenNum 期间未切换 → 照常写入开奖号`, async () => {
    const { comp, vmThis, pending, DRAW } = openNumHarness(name);
    comp.methods.showOpenNum.call(vmThis);
    pending[0].resolve(DRAW);
    await tick();
    assert.strictEqual(vmThis.num, DRAW.data[0]);
    assert.strictEqual(vmThis.numArr.join(','), '1,2,3,4,5');   // numArr 由 vm 内的 split 产生，跨 realm 不能 deepStrictEqual
  });
}

// ---- race mantissa v1：运动会按尾数取开奖（qitwId 非空）同样丢弃切换后的旧响应 ----
const SPORTS = 'chunk-60235acf.b3ce76aa.js';
test(`${SPORTS}: 尾数分支 mantissaTopRows 请求期间切换了彩种 → 丢弃旧响应；未切换照常写入`, async () => {
  let h = openNumHarness(SPORTS);
  h.vmThis.qitwId = 3;
  h.comp.methods.showOpenNum.call(h.vmThis);
  assert.strictEqual(h.pending.length, 1);
  assert.strictEqual(h.pending[0].api, 'mantissaTopRows');
  h.vmThis.codeId = '6002';
  h.pending[0].resolve(h.DRAW);
  await tick();
  assert.deepStrictEqual(h.vmThis.num, {});
  assert.deepStrictEqual(h.vmThis.numList, []);
  h = openNumHarness(SPORTS);
  h.vmThis.qitwId = 3;
  h.comp.methods.showOpenNum.call(h.vmThis);
  h.pending[0].resolve(h.DRAW);
  await tick();
  assert.strictEqual(h.vmThis.num, h.DRAW.data[0]);
});

// ---- trend v1：走势图带上当前数据源（工作台 openTrend 传 requestUrl，走势页 topRows 按它取数）----
for (const name of CHUNKS) {
  test(`${name}: openTrend 打开的走势页参数带 requestUrl`, () => {
    const comp = loadComponent(pageSource(name), { modules: { f121: { apiURL: API_URL } } });
    for (const [id, type] of [['zs1', undefined], ['zs1', 'dm1'], ['dmzs', 'dm2']]) {
      const routes = [];
      const vmThis = {
        typeId: 'hash5', pageId: 'p', qitwId: null, codeId: 'trxbhffc', catId: 'hash', requestUrl: SRV('qqtj'),
        $router: { resolve: (r) => { routes.push(r); return { href: '#/trend/trend' }; } },
      };
      comp.methods.openTrend.call(vmThis, id, type);
      assert.strictEqual(routes.length, 1);
      assert.strictEqual(routes[0].path, '/trend/trend');
      const data = JSON.parse(routes[0].query.data);
      assert.strictEqual(data.requestUrl, SRV('qqtj'), `${id}/${type}`);
      assert.strictEqual(data.code, 'trxbhffc');
    }
  });
}

const TREND = path.join(DIR, TREND_CHUNK);
const trendSource = () => evalSources(fs.readFileSync(TREND, 'utf8')).find((s) => s.includes('topRows(res, callback) {'));

test('trend chunk: 已打补丁且再次运行不变（幂等），全部模块源码语法有效', () => {
  const raw = fs.readFileSync(TREND, 'utf8');
  for (const l of TREND_LAYERS) assert.ok(raw.includes(l.mark), `缺少补丁层 ${l.mark}`);
  assert.strictEqual(patchTrend(raw), raw);
  const srcs = evalSources(raw);
  assert.ok(srcs.length > 3);
  for (const s of srcs) new vm.Script(s);
});

test('trend chunk: 锚点不匹配时报错', () => {
  assert.throws(() => patchTrend("eval('topRows(res, callback) {')"), /命中 0 次/);
  assert.throws(() => patchTrend('nothing'), /topRows\(res, callback\)/);
});

// 走势窗口 topRows（非 dm / 非 code_id）一律经 window.trendSync.load 取数（与 K 线同源，见 client/trend-sync.js），
// 不再读工作台本地缓存 num_xxx。reply：数组 → resolve，Error → reject
function trendHarness(data, reply) {
  const calls = [];
  const trendSync = { load: (src) => { calls.push(src); return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply); } };
  const warns = [];
  const comp = loadComponent(trendSource(), {
    modules: { f121: { apiURL: API_URL } },
    window: { trendSync },
    globals: { console: { warn: (m) => warns.push(m), log() {}, info() {} } },
  });
  const got = [];
  const vmThis = {
    data, code_id: null, topid: 't', htmlCallback: '',
    $store: { getters: { num_101: JSON.stringify([{ expect: 's1', opennumber: '9,9,9' }]) } },
  };
  const run = (res, cb) => comp.methods.topRows.call(vmThis, res, cb || ((arr) => got.push(arr)));
  return { calls, got, run, warns, vmThis };
}
const ROWS = () => [{ expect: '2', opennumber: '6,7,8,9,0' }, { expect: '1', opennumber: '1,2,3,4,5' }];

test('trend: 选了数据源时按该源取数（带 apiURL / code / rows）；哈希只保留前 3 位且不改原对象', async () => {
  const reply = ROWS();
  const h = trendHarness({ cat: 'hash', requestUrl: SRV('qqtj') }, reply);
  h.run({ code: 'trxbhffc', rows: 30 });
  await tick();
  assert.deepStrictEqual(plain(h.calls), [{ api: API_URL, code: 'trxbhffc', rows: 30, requestUrl: SRV('qqtj') }]);
  assert.deepStrictEqual(plain(h.got[0].map((x) => x.opennumber)), ['6,7,8', '1,2,3']);
  assert.strictEqual(reply[0].opennumber, '6,7,8,9,0');
});

test('trend: 3D 等彩种不再读本地缓存 num_xxx，与 K 线一样实时取数并原样回传', async () => {
  const h = trendHarness({ cat: '3d' }, ROWS());
  h.run({ code: 101, rows: 1 });
  await tick();
  assert.deepStrictEqual(plain(h.calls), [{ api: API_URL, code: 101, rows: 1 }]);
  assert.deepStrictEqual(plain(h.got[0].map((x) => x.expect)), ['2', '1']);
  assert.strictEqual(h.got[0][0].opennumber, '6,7,8,9,0');
});

test('trend: 没有数据源时 600x 只保留前 3 位；非哈希的数据源原样回传', async () => {
  let h = trendHarness({ cat: 'hash', requestUrl: null }, ROWS());
  h.run({ code: 6002, rows: 2 });
  await tick();
  assert.deepStrictEqual(plain(h.got[0].map((x) => x.opennumber)), ['6,7,8', '1,2,3']);
  h = trendHarness({ cat: '1105', requestUrl: 'https://x.example/api' }, ROWS());
  h.run({ code: 'c1', rows: 2 });
  await tick();
  assert.deepStrictEqual(plain(h.got[0].map((x) => x.opennumber)), ['6,7,8,9,0', '1,2,3,4,5']);
});

test('trend: 取数失败或空列表不回调，失败记日志且不产生未处理的 Promise 拒绝', async () => {
  const unhandled = [];
  const onUnhandled = (e) => unhandled.push(e);
  process.on('unhandledRejection', onUnhandled);
  try {
    let h = trendHarness({ cat: 'hash', requestUrl: SRV('qqtj') }, new Error('offline'));
    h.run({ code: 'trxbhffc', rows: 2 });
    await tick();
    await tick();
    assert.strictEqual(h.got.length, 0);
    assert.ok(h.warns.some((m) => m.includes('[trend-data]') && m.includes('offline')));
    h = trendHarness({ cat: '3d' }, []);
    h.run({ code: 202, rows: 2 });
    await tick();
    assert.strictEqual(h.got.length, 0);
    assert.strictEqual(unhandled.length, 0, String(unhandled[0]));
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('trend: 每次调用用自己的回调——轮询最新一期不会抢走正在进行的整表回调', async () => {
  const h = trendHarness({ cat: '3d' }, ROWS());
  const full = [];
  const poll = [];
  h.run({ code: 202, rows: 100 }, (a) => full.push(a));
  h.run({ code: 202, rows: 1 }, (a) => poll.push(a));
  await tick();
  assert.strictEqual(full.length, 1);
  assert.strictEqual(poll.length, 1);
});

test('trend: 哈希 / 运动会 / 11选5 的基本走势页改用本地副本，并带上 apiURL 与所选数据源', () => {
  const src = trendSource();
  assert.ok(src.includes("aurl: '/trend-ext/table/trend.html?"));
  assert.ok(src.includes("syxw: '/trend-ext/table1105/trend.html?"));
  assert.ok(!/aurl: config\["chartURL"\]/.test(src));
  const comp = loadComponent(src, {
    modules: { f121: { apiURL: API_URL, chartURL: 'https://chart.example/' } },
    globals: { localStorage: { getItem: () => 'T1' } },
  });
  const make = (data) => {
    const vm0 = Object.assign({}, comp.data(), { $route: { query: { data: JSON.stringify(data) } } });
    comp.created.call(vm0);
    return vm0.url;
  };
  const hash = make({ cat: 'hash', play_id: 'hasha3', code: '6001', chart_id: 'trend_jibenZouShi', requestUrl: SRV('qqtj') });
  assert.ok(hash.startsWith('/trend-ext/table/trend.html?'), hash);
  assert.ok(hash.endsWith('&api=' + encodeURIComponent(API_URL) + '&ds=' + encodeURIComponent(SRV('qqtj'))), hash);
  const syxw = make({ cat: '1105', play_id: '1105a3', code: '5001', chart_id: 'trend_jibenZouShi', requestUrl: null });
  assert.ok(syxw.startsWith('/trend-ext/table1105/trend.html?'), syxw);
  assert.ok(syxw.endsWith('&ds='), syxw);
  const dm = make({ cat: 'hash', play_id: 'hasha3', code: '6001', chart_id: 'x', code_id: '1', requestUrl: SRV('qqtj') });
  assert.ok(dm.startsWith('https://chart.example/') && !dm.includes('&ds='), dm);
});

// ---- app 入口 chunk：topRows 的第三方请求分支归一化返回体 ----
// app.9ba1133b.js 是 webpack 入口 chunk，evalSources 不适用；直接用正则抠出 topRows 模块的 eval('...') 字面量求值
function topRowsSource(raw) {
  const i = raw.indexOf('function topRows(params)');
  const e = raw.lastIndexOf("eval('", i);
  assert.ok(i > 0 && e > 0);
  const m = /^eval\(('(?:[^'\\]|\\[\s\S])*')\)/.exec(raw.slice(e));
  return new vm.Script('(' + m[1] + ')').runInNewContext({});
}

test('app chunk: topRows 仅在 requestUrl 分支套用 normalizeDraws，且已打补丁', () => {
  const raw = fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8');
  const src = topRowsSource(raw);
  assert.ok(src.includes(APP_MARK));
  assert.ok(src.includes('window.dsSources.normalizeDraws(res, params.code)'));
  assert.strictEqual(src.split('normalizeDraws').length - 1, 1);
  const body = src.slice(src.indexOf('function topRows(params)'), src.indexOf('function mantissaTopRows'));
  assert.ok(/if \(requestUrl != null && requestUrl != ""\) \{\s*return dsReq\.then\(/.test(body));
  assert.ok(body.includes('return dsReq;'));          // 后端分支原样返回
  new vm.Script(src);                               // 编码出错会在这里抛 SyntaxError
});

test('app chunk: 补丁幂等', () => {
  const raw = fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8');
  for (const g of APP_LAYERS) for (const l of g.layers) assert.ok(raw.includes(l.mark), `缺少补丁层 ${l.mark}`);
  assert.strictEqual(patchApp(raw), raw);
});

test('app chunk: 锚点不匹配时报错', () => {
  assert.throws(() => patchApp("eval('function topRows(params) {')"), /命中 0 次/);
  assert.throws(() => patchApp('no eval here'), /topRows/);
  // norm v1 已打、auth 层缺 request 模块或锚点：报错
  assert.throws(() => patchApp(`eval('function topRows(params) {${APP_MARK}')`), /service\.interceptors\.request\.use/);
  assert.throws(() => patchApp(`eval('function topRows(params) {${APP_MARK}');eval('service.interceptors.request.use(config => {')`), /命中 0 次/);
});

test('app chunk: 补丁后的 topRows 行为——后端分支不套归一化，第三方分支套', async () => {
  const src = topRowsSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'));
  const calls = [];
  const req = (cfg) => { calls.push(cfg); return Promise.resolve({ code: 0, data: [{ issue: '1', drawResult: '1,2', drawTime: 't' }] }); };
  const mod = { exports: {} };
  const win = { dsSources: require('../client/ds-sources.js') };
  const fn = new vm.Script('(function(module, __webpack_exports__, __webpack_require__, window){' + src + '\n})').runInNewContext({});
  const wr = (id) => (id === 'f121' ? { apiURL: 'http://api' } : { a: req });   // b775=request, f121=config
  const exp = {};
  fn(mod, exp, Object.assign(wr, { r() {}, d(e, n, g) { Object.defineProperty(e, n, { get: g }); }, n() {} }), win);
  const third = await exp.t({ requestUrl: 'http://x/draw', code: 'c1', rows: 1 });
  assert.strictEqual(third.data[0].expect, '1');
  assert.strictEqual(third.data[0].lottoId, 'c1');
  assert.strictEqual(calls[0].url, 'http://x/draw?code=c1&rows=1');
  const own = await exp.t({ code: 'c1', rows: 1 });
  assert.strictEqual(own.data[0].expect, undefined);
  assert.strictEqual(calls[1].url, 'http://api/lotteryNumber/topRows');
});

// ---- auth v1：request 拦截器只给自家接口带 token/fromId；第三方返回 1002x 不踢人 ----
function appModuleSource(raw, locator) {
  const i = raw.indexOf(locator);
  const e = raw.lastIndexOf('eval(', i);
  assert.ok(i > 0 && e > 0);
  const m = /^eval\(('(?:[^'\\]|\\[\s\S])*'|"(?:[^"\\]|\\[\s\S])*")\)/.exec(raw.slice(e));
  return new vm.Script('(' + m[1] + ')').runInNewContext({});
}
const REQ_LOCATOR = 'service.interceptors.request.use(config => {';

function requestHarness(token = 'TOK', userInfo = null, session = undefined) {
  const src = appModuleSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'), REQ_LOCATOR);
  const ic = {};
  const service = {
    interceptors: {
      request: { use: (ok, bad) => { ic.req = ok; } },
      response: { use: (ok, bad) => { ic.res = ok; } },
    },
  };
  const alerts = [];
  const boxes = [];   // MessageBox.alert 的 options（含 callback）
  const sent = [];
  const store = { token, userInfo };
  loadComponent(src, {
    modules: {
      bc3a: { create: () => service },
      '5c96': { MessageBox: { alert: (msg, title, opts) => { alerts.push(msg); boxes.push(opts); } } },
      f121: { apiURL: API_URL, fromId: 1004 },
    },
    window: Object.assign({ electron: { ipcRenderer: { send: (...a) => sent.push(a) } } }, session ? { dsSession: session } : {}),
    globals: { localStorage: { getItem: (k) => (store[k] == null ? null : store[k]), removeItem: (k) => { delete store[k]; } } },
  });
  const send = (url) => ic.req({ url, headers: {} }).headers;
  return { ic, alerts, boxes, sent, send, store };
}

test('app chunk: request 模块含 auth 补丁，源码语法有效（幂等见「app chunk: 补丁幂等」）', () => {
  const src = appModuleSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'), REQ_LOCATOR);
  assert.ok(src.includes(AUTH_MARK));
  new vm.Script(src);
});

test('app chunk: 自家接口（apiURL 前缀 / 相对地址）带 token 与 fromId', () => {
  const { send } = requestHarness();
  for (const url of [API_URL + '/lotteryNumber/topRows', SRV('qqtj') + '?code=6001&rows=2', API_URL, API_URL + '?a=1', '/user/isExpire', undefined]) {
    const h = send(url);
    assert.strictEqual(h.token, 'TOK', String(url));
    assert.strictEqual(h.fromId, 1004, String(url));
  }
});

test('app chunk: 第三方地址不带 token / fromId', () => {
  const { send, ic } = requestHarness();
  for (const url of [
    'https://qqtj.example.com/api/draw-result?code=6001&rows=2',
    'HTTP://qkltj.example.com/x',
    '//evil.example.com/api',
    'https://lottery.jh8.ai/api.evil.com/x',
    'https://lottery.jh8.ai.evil.com/api/x',
    'https://evil.com/?u=' + API_URL,
  ]) {
    const h = send(url);
    assert.ok(!('token' in h), url);
    assert.ok(!('fromId' in h), url);
  }
  const cfg = ic.req({ url: 'https://x.example/a', headers: {} });
  assert.deepStrictEqual(plain(cfg.data), {});                       // 其他行为不变：data 默认 {}
});

test('app chunk: 第三方返回 10020/10021/10022 不踢人，原样 resolve；自家接口照旧踢', async () => {
  let h = requestHarness();
  for (const code of [10020, 10021, 10022]) {
    const res = { code, msg: 'x' };
    assert.strictEqual(await h.ic.res({ status: 200, data: res, config: { url: 'https://qqtj.example.com/draw' } }), res);
  }
  assert.strictEqual(h.alerts.length, 0);
  h = requestHarness();
  const out = h.ic.res({ status: 200, data: { code: 10021 }, config: { url: API_URL + '/user/isExpire' } });
  assert.strictEqual(out, undefined);
  assert.strictEqual(h.alerts.length, 1);
  const ok = { code: 0, data: [] };
  assert.strictEqual(await h.ic.res({ status: 200, data: ok, config: { url: 'https://qqtj.example.com/draw' } }), ok);
});

// ---- kick v1：自家接口返回 10024（封禁）同样踢下线；userInfo 为空时回调不再抛错 ----
test('app chunk: request 模块含 kick 补丁', () => {
  const src = appModuleSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'), REQ_LOCATOR);
  assert.ok(src.includes(KICK_MARK));
  assert.ok(src.includes('ipcRenderer.send("close", userInfo && userInfo.username);'));
  assert.ok(!src.includes('ipcRenderer.send("close", userInfo.username);'));
  new vm.Script(src);
});

test('app chunk: 自家接口返回 10024 → 弹「账号已封禁！」并在确认后退出；第三方 10024 原样 resolve', async () => {
  let h = requestHarness('TOK', JSON.stringify({ username: 'A123456' }));
  assert.strictEqual(h.ic.res({ status: 200, data: { code: 10024, msg: 'x' }, config: { url: API_URL + '/user/isExpire' } }), undefined);
  assert.deepStrictEqual(h.alerts, ['账号已封禁！']);
  h.boxes[0].callback('confirm');
  assert.deepStrictEqual(plain(h.sent), [['kick'], ['close', 'A123456']]);
  assert.strictEqual(h.store.token, undefined);
  assert.strictEqual(h.store.userInfo, undefined);
  h = requestHarness();
  const res = { code: 10024, msg: 'x' };
  assert.strictEqual(await h.ic.res({ status: 200, data: res, config: { url: 'https://qqtj.example.com/draw' } }), res);
  assert.strictEqual(h.alerts.length, 0);
});

test('app chunk: 踢下线回调在 userInfo 为空时不抛错，照常发送 kick / close', () => {
  for (const code of [10020, 10021, 10022, 10024]) {
    const h = requestHarness('TOK', null);
    h.ic.res({ status: 200, data: { code }, config: { url: API_URL + '/x' } });
    assert.strictEqual(h.alerts.length, 1, String(code));
    assert.doesNotThrow(() => h.boxes[0].callback('confirm'));
    assert.deepStrictEqual(plain(h.sent), [['kick'], ['close', null]], String(code));
  }
});

test('app chunk: 登录接口（/auth/login）返回 10024 / 10022 / 10020 / 10021 → 原样 resolve，不弹窗、不退出', async () => {
  for (const url of [API_URL + '/auth/login', API_URL + '/auth/login?x=1', '/auth/login']) {
    for (const code of [10024, 10022, 10020, 10021]) {
      const h = requestHarness('TOK', JSON.stringify({ username: 'A123456' }));
      const res = { code, msg: '账号已封禁，无法登录' };
      assert.strictEqual(await h.ic.res({ status: 200, data: res, config: { url } }), res, `${url} ${code}`);
      assert.strictEqual(h.alerts.length, 0, `${url} ${code}`);
      assert.deepStrictEqual(plain(h.sent), []);
    }
  }
});

test('app chunk: 其他自家接口（含 /auth/login 前缀相似的路径）返回 10024 照旧踢下线', () => {
  for (const url of [API_URL + '/user/isExpire', API_URL + '/auth/loginLog', API_URL + '/auth/login/x']) {
    const h = requestHarness('TOK', JSON.stringify({ username: 'A123456' }));
    assert.strictEqual(h.ic.res({ status: 200, data: { code: 10024 }, config: { url } }), undefined, url);
    assert.deepStrictEqual(h.alerts, ['账号已封禁！'], url);
    h.boxes[0].callback('confirm');
    assert.deepStrictEqual(plain(h.sent), [['kick'], ['close', 'A123456']], url);
  }
});

test('app chunk: 原有 1002x 提示文案不变', () => {
  const msgs = {};
  for (const code of [10020, 10021, 10022]) {
    const h = requestHarness();
    h.ic.res({ status: 200, data: { code }, config: { url: API_URL + '/x' } });
    msgs[code] = h.alerts[0];
  }
  assert.deepStrictEqual(msgs, { 10020: '软件未登录登录！', 10021: '软件已在其他地方登录！', 10022: '软件已到期！' });
});

// ---- onboard v1：登录页把首登响应（10030）交给首登弹窗 window.dsOnboard；密码规则放宽到 6-20 位 ----
const LOGIN = path.join(DIR, LOGIN_CHUNK);
const LOGIN_LOCATOR = 'jizhumimaClick() {';
const loginSource = () => appModuleSource(fs.readFileSync(LOGIN, 'utf8'), LOGIN_LOCATOR);

test('login chunk: 已打补丁且再次运行不变（幂等），全部模块源码语法有效', () => {
  const raw = fs.readFileSync(LOGIN, 'utf8');
  for (const l of LOGIN_LAYERS) assert.ok(raw.includes(l.mark), `缺少补丁层 ${l.mark}`);
  assert.strictEqual(patchLogin(raw), raw);
  const srcs = evalSources(raw);
  assert.ok(srcs.length > 3);
  for (const s of srcs) new vm.Script(s);
  const page = srcs.find((s) => s.includes(LOGIN_LOCATOR));
  assert.ok(page.includes(ONBOARD_MARK));
});

test('login chunk: 锚点不匹配时报错', () => {
  assert.throws(() => patchLogin("eval('jizhumimaClick() {')"), /命中 0 次/);
  assert.throws(() => patchLogin('nothing'), /jizhumimaClick/);
});

// 用补丁后的登录页组件跑 login()：user.h（login 接口）返回 reply；jizhumima=true 且已存了 jizhuPassword
function loginHarness(reply, { onboard = true, texts = null } = {}) {
  const opens = [];
  const messages = [];
  const sent = [];
  const routes = [];
  const logins = [];
  const alerts = [];  // this.$alert 调用参数；返回 reject('close') 的 Promise，模拟用户点右上角关闭
  const textLoads = [];
  const store = { jizhumima: '1', jizhuUsername: 'A123456', jizhuPassword: '123456' };
  const comp = loadComponent(loginSource(), {
    modules: {
      c24f: { h: (p) => { logins.push(p); return Promise.resolve(reply); } },
      f121: { apiURL: API_URL },
    },
    window: Object.assign({
      addEventListener() {},
      electron: { ipcRenderer: { send: (...a) => sent.push(a), on() {} } },
    }, onboard ? { dsOnboard: { open: (o) => opens.push(o) } } : {},
    texts ? { dsTexts: { load: (api, keys) => { textLoads.push([api, keys]); return Promise.resolve(texts); } } } : {}),
    globals: {
      setTimeout,
      localStorage: {
        getItem: (k) => (k in store ? store[k] : null),
        setItem: (k, v) => { store[k] = String(v); },
        removeItem: (k) => { delete store[k]; },
      },
    },
  });
  const vmThis = Object.assign(comp.data(), {
    checked: true, jizhumima: true, loginUserFrom: 'a123456', mac: 'MAC',
    $refs: { loginForm: { validate: (cb) => cb(true) } },
    $message: (m) => messages.push(m),
    $router: { push: (r) => routes.push(r) },
    $store: { dispatch() {} },
    $alert: (...a) => { alerts.push(a); return Promise.reject('close'); },
  });
  for (const [k, f] of Object.entries(comp.methods)) if (!(k in vmThis)) vmThis[k] = f; // 方法之间互相调用（this.dsLowPointsAlert 等）
  vmThis.loginForm.password = '123456';
  const run = async () => { comp.methods.login.call(vmThis); await tick(); };
  return { comp, vmThis, opens, messages, sent, routes, logins, store, run, alerts, textLoads };
}

test('login: 返回 10030 → 打开首登弹窗（apiURL / onboardToken），不弹通用错误、不跳转', async () => {
  const h = loginHarness({ code: 10030, msg: '首次登录请修改密码', data: { onboardToken: 'T' } });
  await h.run();
  assert.strictEqual(h.logins.length, 1);
  assert.strictEqual(h.opens.length, 1);
  assert.strictEqual(h.opens[0].apiURL, API_URL);
  assert.strictEqual(h.opens[0].onboardToken, 'T');
  for (const k of ['onDone', 'onExpired', 'onExit']) assert.strictEqual(typeof h.opens[0][k], 'function', k);
  assert.strictEqual(h.messages.length, 0);
  assert.deepStrictEqual(h.routes, []);
  assert.strictEqual(h.vmThis.loading, false);
  assert.strictEqual(h.store.token, undefined);
});

test('login: 10030 的 data.smsRequired 透传给首登弹窗；缺失时为 undefined（弹窗按需要处理）', async () => {
  const off = loginHarness({ code: 10030, data: { onboardToken: 'T', smsRequired: false } });
  await off.run();
  assert.strictEqual(off.opens[0].smsRequired, false);
  const on = loginHarness({ code: 10030, data: { onboardToken: 'T', smsRequired: true } });
  await on.run();
  assert.strictEqual(on.opens[0].smsRequired, true);
  const legacy = loginHarness({ code: 10030, data: { onboardToken: 'T' } });
  await legacy.run();
  assert.strictEqual(legacy.opens[0].smsRequired, undefined);
});

test('login: 首登完成（onDone）→ 清空密码、删除记住的密码、提示成功', async () => {
  const h = loginHarness({ code: 10030, data: { onboardToken: 'T' } });
  await h.run();
  h.opens[0].onDone('X');
  assert.strictEqual(h.vmThis.loginForm.password, '');
  assert.ok(!('jizhuPassword' in h.store));
  assert.strictEqual(h.store.jizhuUsername, 'A123456');
  assert.strictEqual(h.messages.length, 1);
  assert.strictEqual(h.messages[0].message, 'X');
  assert.strictEqual(h.messages[0].type, 'success');
});

test('login: 未勾选记住密码时 onDone 不动 jizhuPassword', async () => {
  const h = loginHarness({ code: 10030, data: { onboardToken: 'T' } });
  h.vmThis.jizhumima = false;
  await h.run();
  h.opens[0].onDone('X');
  assert.strictEqual(h.vmThis.loginForm.password, '');
  assert.strictEqual(h.store.jizhuPassword, '123456');
});

test('login: 票据失效（onExpired）→ 清空密码并提示错误；退出（onExit）→ 关闭程序', async () => {
  const h = loginHarness({ code: 10030, data: { onboardToken: 'T' } });
  await h.run();
  h.opens[0].onExpired('Y');
  assert.strictEqual(h.vmThis.loginForm.password, '');
  assert.strictEqual(h.messages.length, 1);
  assert.strictEqual(h.messages[0].message, 'Y');
  assert.strictEqual(h.messages[0].type, 'error');
  assert.deepStrictEqual(plain(h.sent), []);
  h.opens[0].onExit();
  assert.deepStrictEqual(plain(h.sent), [['close']]);
});

test('login: 10030 但首登弹窗脚本未加载 → 走原来的错误提示', async () => {
  const h = loginHarness({ code: 10030, msg: '需首次登录', data: { onboardToken: 'T' } }, { onboard: false });
  await h.run();
  assert.strictEqual(h.messages.length, 1);
  assert.strictEqual(h.messages[0].message, '需首次登录');
  assert.strictEqual(h.messages[0].type, 'error');
});

test('login: 10030 但缺 data / onboardToken → 不打开弹窗，走原来的错误提示', async () => {
  for (const reply of [{ code: 10030, msg: '需首次登录' }, { code: 10030, msg: '需首次登录', data: {} }, { code: 10030, msg: '需首次登录', data: null }]) {
    const h = loginHarness(reply);
    await h.run();
    assert.strictEqual(h.opens.length, 0, JSON.stringify(reply));
    assert.strictEqual(h.messages.length, 1);
    assert.strictEqual(h.messages[0].message, '需首次登录');
    assert.strictEqual(h.messages[0].type, 'error');
    assert.strictEqual(h.vmThis.loading, false);
  }
});

test('login: code 0 / 其他错误码行为不变', async () => {
  let h = loginHarness({ code: 0, data: { token: 'TOK', userInfo: { username: 'A123456' } } });
  await h.run();
  assert.deepStrictEqual(h.routes, ['/index']);
  assert.strictEqual(h.store.token, 'TOK');
  assert.strictEqual(h.opens.length, 0);
  assert.strictEqual(h.messages.length, 0);
  h = loginHarness({ code: 1, msg: '密码错误' });
  await h.run();
  assert.strictEqual(h.opens.length, 0);
  assert.deepStrictEqual(h.routes, []);
  assert.strictEqual(h.messages[0].message, '密码错误');
  assert.strictEqual(h.messages[0].type, 'error');
});

test('login: 密码校验规则放宽到 6-20 位；忘记密码的提示文案不变', () => {
  const h = loginHarness({ code: 0, data: {} });
  const rule = h.comp.data().rules.password[0];
  assert.strictEqual(rule.min, 6);
  assert.strictEqual(rule.max, 20);
  assert.strictEqual(rule.message, '请输入6-20位密码');
  const src = loginSource();
  assert.ok(!src.includes('请输入6-12位密码'));
  assert.strictEqual(src.split('请输入6-12位新密码').length - 1, 1);
});

test('login: 登录失败提示停留 3 秒（10023/10024/10022 等文案较长）；忘记密码等其他提示仍是 800ms', async () => {
  for (const reply of [{ code: 10023, msg: '账号未激活' }, { code: 10024, msg: '账号已封禁' },
    { code: 10022, msg: '账号已停用' }, { code: 1, msg: '账号或密码错误' }]) {
    const h = loginHarness(reply);
    await h.run();
    assert.strictEqual(h.messages.length, 1);
    assert.strictEqual(h.messages[0].message, reply.msg);
    assert.strictEqual(h.messages[0].type, 'error');
    assert.strictEqual(h.messages[0].duration, 3000, String(reply.code));
  }
  const src = loginSource();
  const login = src.slice(src.indexOf('    login() {'));
  assert.ok(!login.slice(0, login.indexOf('\n    }\n')).includes('duration: 800'));
  assert.ok(src.slice(src.indexOf('    forgotPwd() {'), src.indexOf('    login() {')).includes('duration: 800'));
});

// ---- 积分（子项目 C）：kick v2（10025 踢下线）、points v1（登录后低积分提醒） ----
test('app chunk: request 模块含 kick v2 补丁，源码语法有效', () => {
  const src = appModuleSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'), REQ_LOCATOR);
  assert.ok(src.includes(KICK2_MARK));
  assert.strictEqual(POINTS_EMPTY_MSG, '无积分，无权操作，请充值积分后自动恢复使用！');
  new vm.Script(src);
});

test('app chunk: 自家接口返回 10025 → 弹积分提示并在确认后退出；登录接口 / 第三方的 10025 原样 resolve', async () => {
  let h = requestHarness('TOK', JSON.stringify({ username: 'A123456' }));
  assert.strictEqual(h.ic.res({ status: 200, data: { code: 10025, msg: 'x' }, config: { url: API_URL + '/user/isExpire' } }), undefined);
  assert.deepStrictEqual(h.alerts, [POINTS_EMPTY_MSG]);
  h.boxes[0].callback('confirm');
  assert.deepStrictEqual(plain(h.sent), [['kick'], ['close', 'A123456']]);
  assert.strictEqual(h.store.token, undefined);
  for (const url of [API_URL + '/auth/login', 'https://qqtj.example.com/draw']) {
    h = requestHarness();
    const res = { code: 10025, msg: POINTS_EMPTY_MSG };
    assert.strictEqual(await h.ic.res({ status: 200, data: res, config: { url } }), res, url);
    assert.strictEqual(h.alerts.length, 0, url);
  }
});

test('app chunk: kick v2 不改变 10020/10021/10022/10024 的提示', () => {
  const msgs = {};
  for (const code of [10020, 10021, 10022, 10024]) {
    const h = requestHarness();
    h.ic.res({ status: 200, data: { code }, config: { url: API_URL + '/x' } });
    msgs[code] = h.alerts[0];
  }
  assert.deepStrictEqual(msgs, { 10020: '软件未登录登录！', 10021: '软件已在其他地方登录！', 10022: '软件已到期！', 10024: '账号已封禁！' });
});

test('login chunk: 含 points v1 补丁', () => {
  const src = loginSource();
  assert.ok(src.includes(POINTS_MARK));
  assert.ok(src.includes('closeOnHashChange: false'));
  assert.strictEqual(LOW_POINTS_MSG, '您的积分已不足，请尽快联系客服增加积分！');
});

test('login: 0 < points < 7 → 照常进入首页，并弹出可关闭的低积分提醒（关闭不产生未处理的拒绝）', async () => {
  for (const points of [1, 6]) {
    const h = loginHarness({ code: 0, data: { token: 'TOK', userInfo: { username: 'A123456' }, points } });
    await h.run();
    await tick();
    assert.deepStrictEqual(h.routes, ['/index']);
    assert.strictEqual(h.store.token, 'TOK');
    assert.strictEqual(h.alerts.length, 1, String(points));
    const [msg, title, opts] = h.alerts[0];
    assert.strictEqual(msg, LOW_POINTS_MSG);
    assert.strictEqual(title, '提示');
    assert.strictEqual(opts.showClose, true);
    assert.strictEqual(opts.closeOnHashChange, false);
    assert.strictEqual(opts.dangerouslyUseHTMLString, false);
    assert.strictEqual(h.messages.length, 0);
  }
});

test('login: points 为 0 / ≥ 7 / 缺失 / 非数字 → 不弹低积分提醒', async () => {
  for (const data of [{ points: 0 }, { points: 7 }, { points: 100 }, {}, { points: '3' }]) {
    const h = loginHarness({ code: 0, data: Object.assign({ token: 'TOK', userInfo: {} }, data) });
    await h.run();
    assert.deepStrictEqual(h.routes, ['/index'], JSON.stringify(data));
    assert.strictEqual(h.alerts.length, 0, JSON.stringify(data));
  }
});

test('login: 返回 10025 → 提示后端文案 3 秒，不跳转、不存 token、不弹提醒框', async () => {
  const h = loginHarness({ code: 10025, msg: POINTS_EMPTY_MSG });
  await h.run();
  assert.strictEqual(h.messages.length, 1);
  assert.strictEqual(h.messages[0].message, POINTS_EMPTY_MSG);
  assert.strictEqual(h.messages[0].type, 'error');
  assert.strictEqual(h.messages[0].duration, 3000);
  assert.deepStrictEqual(h.routes, []);
  assert.strictEqual(h.store.token, undefined);
  assert.strictEqual(h.alerts.length, 0);
  assert.strictEqual(h.opens.length, 0);
});

// ---- profile v1：登录保存余额；首页在 .card 之后挂载用户信息区（window.dsProfile） ----
test('login: 登录成功把 data.points 存入 localStorage.dsPoints（缺失存空串）', async () => {
  let h = loginHarness({ code: 0, data: { token: 'T', userInfo: {}, points: 12 } });
  await h.run();
  assert.strictEqual(h.store.dsPoints, '12');
  h = loginHarness({ code: 0, data: { token: 'T', userInfo: {} } });
  await h.run();
  assert.strictEqual(h.store.dsPoints, '');
});

const indexSource = () => appModuleSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'), INDEX_LOCATOR);

test('app chunk: 首页模板在 .card 之后（#content 之前、不在 .card 内）加 ref="dsProfile" 挂载点', () => {
  const src = indexSource();
  assert.ok(src.includes(PROFILE_MARK));
  const bg = src.indexOf('staticClass: "bg bodymain"');
  const card = src.indexOf('staticClass: "card"');
  const cardLast = src.indexOf('软件编号');
  const mountPoint = src.indexOf('ref: "dsProfile"');
  const content = src.indexOf('"id": "content"');
  // bg < card < .card 最后一个子节点 < 挂载点 < #content：挂载点在 drag 条之后（no-drag 才能盖过 drag），且不在 .card 里
  assert.ok(bg > 0 && bg < card && card < cardLast && cardLast < mountPoint && mountPoint < content);
  // .card 在挂载点之前已闭合：挂载点紧跟 .card 的结尾 `])])]), ` 且是顶层兄弟节点（2 空格缩进的 `}), _c(`）
  assert.ok(src.slice(cardLast, mountPoint).includes("_vm.username))])])]), _c('div', {\n    "));
  assert.strictEqual(src.split('ref: "dsProfile"').length - 1, 1);
  new vm.Script(src);
});

// 执行整个首页模块（依赖一律桩），取出 index.vue 的组件选项
function indexHarness({ withProfile = true, points = '5', userInfo, legacy, token, session } = {}) {
  const mounts = [];
  const ctl = { refreshed: [], destroyed: 0, refresh(p) { this.refreshed.push(p); }, destroy() { this.destroyed++; } };
  const service = function () {};
  const store = { dsPoints: points };
  if (userInfo) store.userInfo = JSON.stringify(userInfo);
  if (token) store.token = token;
  const src = indexSource() + '\n;__webpack_exports__.dsIndex = indexvue_type_script_lang_js_;';
  const fn = new vm.Script('(function(module, __webpack_exports__, __webpack_require__, window){' + src + '\n})')
    .runInNewContext({
      console, setInterval() {}, clearInterval() {}, document: anyStub(),
      localStorage: { getItem: (k) => (k in store ? store[k] : null), setItem() {}, removeItem() {} },
    });
  const exp = {};
  const all = { '2877': { a: (o) => ({ exports: o, options: o }) }, b775: { a: service }, f121: { apiURL: API_URL } };
  const req = Object.assign((id) => (id in all ? all[id] : anyStub()), {
    r() {}, d(e, n, g) { Object.defineProperty(e, n, { get: g, enumerable: true }); },
    n: (m) => { const g = () => m; g.a = m; return g; },
  });
  const win = { electron: { ipcRenderer: { send() {}, on() {} } } };
  if (withProfile) win.dsProfile = { mount: (el, o) => { mounts.push([el, o]); return ctl; } };
  if (legacy) win.dsLegacyKey = legacy;
  if (session) win.dsSession = session;
  fn({ exports: exp }, exp, req, win);
  const comp = exp.dsIndex;
  const el = { id: 'mount-point' };
  const vmThis = Object.assign(comp.data(), {
    $refs: { dsProfile: el }, changeWindowSize() {}, shiming() {}, setSoftDate() {},
  });
  return { comp, vmThis, mounts, ctl, el, service, store };
}

test('首页 mounted 用 apiURL、令牌、本账号编号调 dsLegacyKey.migrate；脚本未加载或无 userInfo 时不报错', () => {
  const calls = [];
  const legacy = { migrate: (...a) => { calls.push(a); return Promise.resolve(0); } };
  const h = indexHarness({ legacy, token: 'TOK', userInfo: { username: 'Z0000001', type: 1 } });
  h.comp.mounted.call(h.vmThis);
  assert.deepStrictEqual(calls, [[API_URL, 'TOK', 'Z0000001']]);
  const none = indexHarness({ legacy, token: 'TOK' });
  none.comp.mounted.call(none.vmThis);
  assert.deepStrictEqual(calls[1], [API_URL, 'TOK', null]);
  const without = indexHarness({ userInfo: { username: 'Z1' } });
  without.comp.mounted.call(without.vmThis);
});

test('首页 mounted 调用 dsProfile.mount，activated 刷新，destroyed 卸载', () => {
  const h = indexHarness();
  h.comp.mounted.call(h.vmThis);
  assert.strictEqual(h.mounts.length, 1);
  const [el, o] = h.mounts[0];
  assert.strictEqual(el, h.el);
  assert.strictEqual(o.request, h.service);
  assert.strictEqual(o.apiURL, API_URL);
  assert.strictEqual(o.points, '5');
  h.store.dsPoints = '8';
  h.comp.activated.call(h.vmThis);
  assert.deepStrictEqual(h.ctl.refreshed, ['8']);
  h.comp.destroyed.call(h.vmThis);
  assert.strictEqual(h.ctl.destroyed, 1);
});

test('首页：dsProfile 脚本未加载时不报错', () => {
  const h = indexHarness({ withProfile: false });
  h.comp.mounted.call(h.vmThis);
  h.comp.activated.call(h.vmThis);
  h.comp.destroyed.call(h.vmThis);
  assert.strictEqual(h.vmThis.dsProfileCtl, undefined);
});

// ---- 上游购买入口（shop v1）----
const shopRaw = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');
const shopSource = (name) => evalSources(shopRaw(name)).find((src) => src.includes(SHOP_CHUNKS[name].locator));

test('shop: 4 个页面 chunk 已打补丁且再次运行不变（幂等），全部模块源码语法有效', () => {
  for (const name of Object.keys(SHOP_CHUNKS)) {
    const raw = shopRaw(name);
    assert.strictEqual(patchShop(raw, name), raw, name);
    const srcs = evalSources(raw);
    for (const src of srcs) new vm.Script(src);
    assert.ok(shopSource(name).includes(SHOP_MARK), name);
  }
});

test('shop: 锚点不匹配时报错', () => {
  const name = 'chunk-85ffefb8.7fcad18b.js';
  assert.throws(() => patchShop("eval('openPsy() {')", name), /命中 0 次/);
  assert.throws(() => patchShop('nothing', name), /openPsy/);
});

test('shop: 购买 / 立即购买 / 立即报名按钮从页面模板中去掉', () => {
  const plan = shopSource('chunk-ba2a8512.60d0503d.js');
  assert.ok(!plan.includes('return _vm.openXy(item);'));
  assert.ok(!plan.includes('_vm._v("购买" + _vm._s(item.product.money) + "元")'));
  assert.ok(plan.includes('_vm._v("查看")'));                         // 查看按钮保留
  const vip = shopSource('chunk-dd332f00.01278b4e.js');
  assert.ok(!vip.includes('立即购买'));
  assert.ok(!vip.includes('请前往购买'));
  assert.ok(vip.includes('"title": "您未开通竞彩VIP服务"'));
  const train = shopSource('chunk-85ffefb8.7fcad18b.js');
  assert.ok(!train.includes('立即报名'));
  assert.ok(train.includes('_vm._v("已报名")'));
});

// 查看未购买的方案：上游返回 1099 时原本弹出购买协议 / 支付方式，补丁后只提示不可用
for (const [name, api, arg, entry] of [
  ['chunk-ba2a8512.60d0503d.js', 'C', { info: { id: 7 } }, 'openPsy'],
  ['chunk-5e6f233e.2da4fd7d.js', 'F', { id: 7 }, 'openXy'],
]) {
  test(`shop: ${name} 查看未购买方案（1099）只提示「${SHOP_BLOCKED_MSG}」，不进入购买流程`, async () => {
    const comp = loadComponent(shopSource(name), {
      modules: { '115c': { [api]: () => Promise.resolve({ code: 1099, msg: 'no' }) } },
    });
    const errors = [];
    const entered = [];
    const vm = {
      $loading: () => ({ close() {} }),
      $message: { error: (m) => errors.push(m), success() {}, closeAll() {} },
      openPsy: () => entered.push('openPsy'),
      openXy: () => entered.push('openXy'),
      formatOption: () => ({}),
      formatCalculator() {},
    };
    comp.methods.info.call(vm, arg);
    await tick();
    assert.deepEqual(errors, [SHOP_BLOCKED_MSG]);
    assert.deepEqual(entered, []);
    assert.notEqual(vm.centerDialogVisible1, true);
    assert.equal(entry in comp.methods, true);                            // 原方法仍在，只是不再被调用
  });
}

// ---- 会员编号去字母前缀（code v1）----
test('首页：软件编号只显示数字部分（Y / Z 前缀去掉，纯数字原样）', () => {
  assert.ok(indexSource().includes(CODE_MARK));
  for (const [code, shown] of [['Y000055', '000055'], ['Z0000001', '0000001'], ['8800123', '8800123'], ['', '']]) {
    const h = indexHarness({ userInfo: { username: code, type: 1 } });
    h.comp.mounted.call(h.vmThis);
    assert.strictEqual(h.vmThis.username, shown, code);
  }
});

test('首页：userInfo 缺 username 时不报错，显示空', () => {
  const h = indexHarness({ userInfo: { type: 1 } });
  h.comp.mounted.call(h.vmThis);
  assert.strictEqual(h.vmThis.username, '');
});

const miscRaw = (name) => fs.readFileSync(path.join(DIR, name), 'utf8');

test('misc chunk: 已打补丁且再次运行不变（幂等），全部模块源码语法有效', () => {
  for (const name of Object.keys(MISC_CHUNKS)) {
    const raw = miscRaw(name);
    assert.strictEqual(patchMisc(raw, name), raw, name);
    for (const src of evalSources(raw)) new vm.Script(src);
  }
});

test('misc chunk: 锚点不匹配时报错', () => {
  const name = 'chunk-098a5041.6d45b853.js';
  assert.throws(() => patchMisc("eval('软件编号')", name), /命中 0 次/);
  assert.throws(() => patchMisc('nothing', name), /软件编号/);
});

test('个人信息页：软件编号只显示数字部分，其他字段不变', () => {
  const src = evalSources(miscRaw('chunk-098a5041.6d45b853.js')).find((s) => s.includes('软件编号'));
  assert.ok(src.includes(CODE_MARK));
  assert.ok(!src.includes('_vm._s(_vm.userInfo.username)'));
  assert.ok(src.includes('_vm._s(_vm.userInfo.name)'));
  const expr = src.match(/_vm\._s\((\/\* ds-patch code v1 \*\/ [^\n]*?)\) \+ " "\)/)[1];
  const show = (username) => vm.runInNewContext(expr, { _vm: { userInfo: { username } } });
  assert.strictEqual(show('Y000055'), '000055');
  assert.strictEqual(show('Z0000001'), '0000001');
  assert.strictEqual(show(undefined), '');
});

// ---- 删除代码条件 / 代码图表入口（nocode v1）----
const workbenchSource = (name) => evalSources(miscRaw(name)).find((s) => s.includes('openMissDm'));

test('nocode: 五个工作台侧边栏去掉「代码条件」「代码图表」，其他菜单与面板方法保留', () => {
  for (const name of Object.keys(NOCODE_MENU_M)) {
    const src = workbenchSource(name);
    assert.ok(src.includes(NOCODE_MARK), name);
    assert.ok(!src.includes('_vm._v("代码条件 ")') && !src.includes('_vm._v("代码图表 ")'), name);
    assert.ok(!src.includes('return _vm.openLeft(4);') && !src.includes('return _vm.openLeft(5);'), name);
    assert.ok(src.includes('_vm._v("自选条件 ")') && src.includes('_vm._v("走势图表 ")'), name);
    assert.ok(src.includes('openMissDm() {'), name);                    // 方法保留（入口由 nomiss 层去掉）
    assert.ok(src.includes('openLeft(index) {') || src.includes('openLeft('), name);
  }
});

test('nocode: 3D / 排列3 去掉「代码走势」按钮，「K线走势」保留；其余工作台没有该按钮', () => {
  for (const name of Object.keys(NOCODE_MENU_M)) {
    const src = workbenchSource(name);
    assert.ok(!src.includes('_vm._v("代码走势")'), name);
    assert.ok(!src.includes("_vm.openTrend('dmzs', 1)"), name);
  }
  for (const name of ['chunk-4cfcd98b.22429ba7.js', 'chunk-654b0783.e43d7763.js']) {
    assert.ok(workbenchSource(name).includes(`_vm._v("K线走势")]), ${NOCODE_MARK} _vm._e()])`), name);
  }
});

test('nocode: 用户协议服务范围去掉「代码图表」', () => {
  const src = evalSources(miscRaw('chunk-4cb5c7e0.40436b3b.js')).find((s) => s.includes('综合功能'));
  assert.ok(src.includes(NOCODE_MARK));
  assert.ok(src.includes('及/或串关组合及/或综合功能'));
  const code = src.split('sourceMappingURL')[0];
  assert.ok(!code.includes('代码图表'));
});

test('nocode: 锚点不匹配时报错', () => {
  assert.throws(() => patchMisc("eval('openMissDm')", 'chunk-b7e0f68a.59391aa2.js'), /命中 0 次/);
});

// ---- 删除遗漏代码 / 代码胆拖入口（nomiss v1）----
test('nomiss: 五个工作台侧边栏去掉「遗漏代码」「代码胆拖」，方法与其他菜单保留', () => {
  for (const name of Object.keys(NOMISS_MENU)) {
    const src = workbenchSource(name);
    assert.ok(src.includes(NOMISS_MARK), name);
    assert.ok(!src.includes('_vm._v("遗漏代码 ")') && !src.includes('_vm._v("代码胆拖 ")'), name);
    assert.ok(!src.includes('"click": _vm.openMissDm') && !src.includes('"click": _vm.openDt'), name);
    assert.ok(src.includes('openMissDm() {') && src.includes('openDt() {'), name);
    assert.ok(src.includes('_vm._v("自选条件 ")') && src.includes('_vm._v("走势图表 ")'), name);
  }
  // 11选5：按钮外层的 typeId 判断保留，两个分支都是空节点
  assert.ok(workbenchSource('chunk-50732e0a.702f76ce.js').includes(`_vm.typeId == '1105r5' ? ${NOMISS_MARK} _vm._e() : _vm._e()`));
});

test('nomiss: 智能模型问答去掉遗漏代码、代码的胆拖两个问题，其余问题保留', () => {
  const src = evalSources(miscRaw(NOMISS_AI_CHUNK)).find((s) => s.includes('什么是组合遗漏'));
  assert.ok(src.includes(NOMISS_MARK));
  assert.ok(!src.includes("msg: '什么是遗漏代码/遗漏代码如何应用'") && !src.includes("msg: '什么是代码的胆拖/代码的胆拖如何应用'"));
  for (const q of ['什么是遗漏查询', '什么是代码/代码如何应用', '什么是组合遗漏/组合遗漏如何应用', '什么是胆拖/胆拖如何应用']) {
    assert.ok(src.includes(`msg: '${q}'`), q);
  }
});

test('nomiss: 锚点不匹配时报错', () => {
  assert.throws(() => patchMisc("eval('什么是组合遗漏')", NOMISS_AI_CHUNK), /命中 0 次/);
});

// ---- 排三模拟工具「数据服务声明」读文案编辑（texts v1）----
const hashSource = () => workbenchSource('chunk-b7e0f68a.59391aa2.js');

test('texts: 排三模拟工具声明改为 dsStatement 渲染，旧文案移除，默认值为客户新版', () => {
  const src = hashSource();
  assert.ok(src.includes(TEXTS_MARK));
  assert.ok(src.includes('_vm._v(_vm._s(_vm.dsStatement.title))') && src.includes('"innerHTML": _vm._s(_vm.dsStatement.content)'));
  const code = src.split('sourceMappingURL')[0];
  assert.ok(!code.includes('青岛翔逸供应链有限公司法务部') && !code.includes('lottery mao软件采用'));
  assert.ok(src.includes(`dsStatement: ${JSON.stringify(STATEMENT_DEFAULT)},`));
  assert.strictEqual(STATEMENT_DEFAULT.title, '发财猫软件 · 数据说明');
  assert.ok(STATEMENT_DEFAULT.content.includes('开发主体：发财猫技术团队') && STATEMENT_DEFAULT.content.includes('<strong>法律声明</strong>'));
  assert.ok(src.includes('this.dsLoadStatement();\n    window.onresize') && src.includes('activated() {\n    this.dsLoadStatement();'));
  // 其他工作台不受影响
  for (const name of Object.keys(NOMISS_MENU).filter((n) => n !== 'chunk-b7e0f68a.59391aa2.js')) {
    assert.ok(!workbenchSource(name).includes(TEXTS_MARK), name);
  }
});

function statementLoader(dsTexts) {
  const body = hashSource().match(/    dsLoadStatement\(\) \{\n[\s\S]*?\n    \},\n    openAi\(/)[0].replace(/,\n    openAi\($/, '');
  const calls = [];
  const ctx = {
    window: dsTexts ? { dsTexts: { load: (api, keys) => { calls.push([api, keys]); return dsTexts(keys); } } } : {},
    __webpack_require__: (id) => ({ f121: { apiURL: 'https://api.test/api' } })[id],
  };
  const methods = vm.runInNewContext(`({\n${body}\n})`, ctx);
  const self = { dsStatement: { ...STATEMENT_DEFAULT } };
  return { run: () => methods.dsLoadStatement.call(self), self, calls };
}
test('texts: 读到后台文案后替换标题与正文', async () => {
  const h = statementLoader(async () => ({ [STATEMENT_KEY]: { title: '新标题', content: '<p>新正文</p>' } }));
  h.run();
  await tick();
  assert.deepStrictEqual(plain(h.calls), [['https://api.test/api', [STATEMENT_KEY]]]);
  assert.deepStrictEqual(plain(h.self.dsStatement), { title: '新标题', content: '<p>新正文</p>' });
});

test('texts: 后台没有该文案、正文为空或标题为空时保留默认 / 沿用默认标题', async () => {
  for (const data of [{}, { [STATEMENT_KEY]: { title: 'x', content: '' } }]) {
    const h = statementLoader(async () => data);
    h.run();
    await tick();
    assert.deepStrictEqual(plain(h.self.dsStatement), STATEMENT_DEFAULT);
  }
  const h = statementLoader(async () => ({ [STATEMENT_KEY]: { title: '', content: '<p>c</p>' } }));
  h.run();
  await tick();
  assert.deepStrictEqual(plain(h.self.dsStatement), { title: STATEMENT_DEFAULT.title, content: '<p>c</p>' });
});

test('texts: 没有 window.dsTexts 时不报错', () => {
  const h = statementLoader(null);
  h.run();
  assert.deepStrictEqual(h.self.dsStatement, STATEMENT_DEFAULT);
});

// ---- 3D / 排列3 / 大乐透 / 双色球工作台「游戏规则」读文案编辑（rules v1）----
const rulesSource = (name) => evalSources(miscRaw(name)).find((src) => src.includes(RULES_MARK));
const RULES_ENDINGS = { // 各页规则原文的最后一条：补丁后只应出现在默认文案（JSON 字符串）里，不再是模板节点
  'chunk-654b0783.e43d7763.js': '第二十五条 本规则自批准销售之日起执行。',
  'chunk-4cfcd98b.22429ba7.js': '第二十三条 本规则自批准之日起执行。',
  'chunk-7831875d.a4667623.js': '第三十二条 本规则自批准之日起执行。',
  'chunk-287f091b.0e840345.js': '决定取消“快乐星期天”特别派奖的活动。',
};

test('rules: 四个工作台的规则区改为 dsRules 渲染，默认值为原规则，读最新文案', () => {
  assert.deepStrictEqual(Object.keys(RULES_PAGES).sort(), Object.keys(RULES_ENDINGS).sort());
  for (const [name, pg] of Object.entries(RULES_PAGES)) {
    const src = rulesSource(name);
    assert.ok(src, name);
    const def = rulesDefault(pg.key);
    assert.ok(src.includes(`dsRules: ${JSON.stringify(def)},`), name);
    assert.ok(def.content.startsWith('<h3>第一章') && def.content.includes(RULES_ENDINGS[name]), name);
    assert.ok(!src.includes(`_vm._v("${RULES_ENDINGS[name]}")`), name);                      // 原模板节点已移除
    assert.ok(src.includes('_vm._v(_vm._s(_vm.dsRules.title))') && src.includes('"innerHTML": _vm._s(_vm.dsRules.content)'), name);
    assert.ok(src.includes('this.dsLoadRules();\n    window.onresize') && src.includes('activated() {\n    this.dsLoadRules();'), name);
    assert.ok(src.includes(`window.dsTexts.load(__webpack_require__("f121")["apiURL"], ["${pg.key}"])`), name);
    // 规则区外层（.about 容器及其高度）不动
    assert.ok(src.includes('staticClass: "about"'), name);
  }
  assert.ok(rulesDefault('ssq.rules').content.includes('<table width="100%" border="0" cellpadding="3" cellspacing="1" bgcolor="#B0D0E7">'));
  assert.ok(!rulesSource('chunk-b7e0f68a.59391aa2.js') && !rulesSource('chunk-50732e0a.702f76ce.js'));   // 其他工作台不受影响
});

test('rules: 规则区模板渲染出标题与 v-html 正文', () => {
  for (const name of Object.keys(RULES_PAGES)) {
    const src = rulesSource(name);
    const i = src.indexOf(`[${RULES_MARK}`);
    const expr = src.slice(i, src.indexOf('})]', i) + 3);
    const _c = (tag, data, kids) => ({ tag, data: Array.isArray(data) ? {} : data, kids: Array.isArray(data) ? data : kids });
    const out = plain(vm.runInNewContext(expr, { _c, _vm: { _v: (t) => t, _s: (x) => x, dsRules: { title: 'T', content: '<p>C</p>' } } }));
    assert.deepStrictEqual(out, [
      { tag: 'h2', data: {}, kids: [{ tag: 'strong', data: {}, kids: ['T'] }] },
      { tag: 'div', data: { domProps: { innerHTML: '<p>C</p>' } } },
    ], name);
  }
});

function rulesLoader(name, dsTexts) {
  const body = rulesSource(name).match(/    dsLoadRules\(\) \{\n[\s\S]*?\n    \},\n/)[0].replace(/,\n$/, '');
  const calls = [];
  const ctx = {
    window: dsTexts ? { dsTexts: { load: (api, keys) => { calls.push([api, keys]); return dsTexts(keys); } } } : {},
    __webpack_require__: (id) => ({ f121: { apiURL: 'https://api.test/api' } })[id],
  };
  const methods = vm.runInNewContext(`({\n${body}\n})`, ctx);
  const self = { dsRules: { title: '默认', content: '<p>默认</p>' } };
  return { run: () => methods.dsLoadRules.call(self), self, calls };
}

test('rules: 读到后台文案替换；没有、正文为空或没有 dsTexts 时保留默认', async () => {
  for (const [name, { key }] of Object.entries(RULES_PAGES)) {
    let h = rulesLoader(name, async () => ({ [key]: { title: '新', content: '<p>新</p>' } }));
    h.run();
    await tick();
    assert.deepStrictEqual(plain(h.calls), [['https://api.test/api', [key]]], name);
    assert.deepStrictEqual(plain(h.self.dsRules), { title: '新', content: '<p>新</p>' }, name);
    for (const data of [{}, { [key]: { title: 'x', content: '' } }]) {
      h = rulesLoader(name, async () => data);
      h.run();
      await tick();
      assert.deepStrictEqual(plain(h.self.dsRules), { title: '默认', content: '<p>默认</p>' }, name);
    }
    h = rulesLoader(name, async () => ({ [key]: { title: '', content: '<p>c</p>' } }));
    h.run();
    await tick();
    assert.deepStrictEqual(plain(h.self.dsRules), { title: '默认', content: '<p>c</p>' }, name);
    h = rulesLoader(name, null);
    h.run();
    assert.deepStrictEqual(plain(h.self.dsRules), { title: '默认', content: '<p>默认</p>' }, name);
  }
});

test('rules: 首尾锚点缺失时报错', () => {
  const name = 'chunk-7831875d.a4667623.js';
  assert.throws(() => patchMisc("eval('zhouQiArr')", name), /首尾锚点未各命中一次/);
});

test('extract-rules-texts: render 把 Vue 模板节点转成 HTML', () => {
  const code = `[_vm._m(3), _c('h3', [_vm._v(" 第一章 ")]), _c('p', [_vm._v("a<b & \\"c\\"")]), ` +
    `_c('table', { attrs: { "width": "100%", "bgcolor": "#FFF" } }, [_c('tbody', [_c('tr', [_c('td', { staticClass: "kf3", attrs: { "rowspan": "2" } }, [_c('strong', [_vm._v("奖")]), _c('br'), _vm._v("x")])])])])]`;
  assert.deepStrictEqual(renderRules(code, { 3: '标题' }), [
    '<h2><strong>标题</strong></h2>', '<h3>第一章</h3>', '<p>a&lt;b &amp; "c"</p>',
    '<table width="100%" bgcolor="#FFF"><tbody><tr><td rowspan="2"><strong>奖</strong><br>x</td></tr></tbody></table>',
  ]);
  assert.throws(() => renderRules(`[_c('p', { on: {} }, [])]`, {}), /未处理的 on/);
  assert.throws(() => renderRules(`[_c('img', { attrs: { "src": "x" } })]`, {}), /未处理的属性 src/);
});

// ---- 单设备登录：kick v3（踢下线交给 dsSession，回登录页而不是退出）、session v1（首页心跳） ----
test('app chunk: request 模块含 kick v3 补丁，源码语法有效', () => {
  const src = appModuleSource(fs.readFileSync(path.join(DIR, APP_CHUNK), 'utf8'), REQ_LOCATOR);
  assert.ok(src.includes(KICK3_MARK));
  new vm.Script(src);
});

test('app chunk: 有 dsSession 时踢下线交给它（带服务端提示），不弹原版框、不退出程序', () => {
  for (const [code, msg, expect] of [
    [10021, '该账号已在其他设备登录，您已被强制下线，请重新登录', '该账号已在其他设备登录，您已被强制下线，请重新登录'],
    [10020, '登录已超时，请重新登录', '登录已超时，请重新登录'],
    [10024, undefined, '账号已封禁！'],                       // 服务端没给 msg：用原有文案
    [10025, '', '无积分，无权操作，请充值积分后自动恢复使用！'],
  ]) {
    const calls = [];
    const h = requestHarness('TOK', JSON.stringify({ username: 'A1' }), { kicked: (c, m) => { calls.push([c, m]); return true; } });
    assert.strictEqual(h.ic.res({ status: 200, data: { code, msg }, config: { url: API_URL + '/user/isExpire' } }), undefined);
    assert.deepStrictEqual(calls, [[code, expect]], String(code));
    assert.strictEqual(h.alerts.length, 0);
    assert.deepStrictEqual(h.sent, []);
    assert.strictEqual(h.store.token, 'TOK');                 // 本地登录信息由主窗口确认后再清
  }
});

test('app chunk: dsSession.kicked 返回 false（非 Electron）时仍走原版弹窗 + 退出', () => {
  const h = requestHarness('TOK', JSON.stringify({ username: 'A1' }), { kicked: () => false });
  h.ic.res({ status: 200, data: { code: 10021, msg: 'x' }, config: { url: API_URL + '/x' } });
  assert.strictEqual(h.alerts.length, 1);
  h.boxes[0].callback('confirm');
  assert.deepStrictEqual(plain(h.sent), [['kick'], ['close', 'A1']]);
});

test('app chunk: 第三方接口 / 登录接口的 10021 不交给 dsSession', async () => {
  const calls = [];
  const h = requestHarness('TOK', null, { kicked: (...a) => { calls.push(a); return true; } });
  const res = { code: 10021, msg: 'x' };
  assert.strictEqual(await h.ic.res({ status: 200, data: res, config: { url: 'https://qqtj.example.com/draw' } }), res);
  assert.strictEqual(await h.ic.res({ status: 200, data: res, config: { url: API_URL + '/auth/login' } }), res);
  assert.deepStrictEqual(calls, []);
});

test('首页 mounted 启动 dsSession 心跳（apiURL），destroyed 停止；脚本未加载时不报错', () => {
  const calls = [];
  const session = { start: (o) => calls.push(['start', o.apiURL]), stop: () => calls.push(['stop']) };
  const h = indexHarness({ session, token: 'TOK', userInfo: { username: 'Z1' } });
  h.comp.mounted.call(h.vmThis);
  h.comp.destroyed.call(h.vmThis);
  assert.deepStrictEqual(calls, [['start', API_URL], ['stop']]);
  const none = indexHarness({ token: 'TOK' });
  none.comp.mounted.call(none.vmThis);
  none.comp.destroyed.call(none.vmThis);
});

test('index.html 先加载 session-guard.js，再加载业务脚本', () => {
  const html = fs.readFileSync(path.join(DIR, '..', 'index.html'), 'utf8');
  const i = html.indexOf('<script src=app://./session-guard.js></script>');
  assert.ok(i > 0);
  assert.ok(i < html.indexOf('<script type=module src=app://./js/app.'));
  assert.ok(i < html.indexOf('<script src=app://./ds-sources.js>'));
  assert.strictEqual(html.split('session-guard.js').length - 1, 1);
});

// ---- site v1：去掉原软件官网（赢晟）——登录页「数据官网」链接与球类 AI 助手的隐藏提示改指本站 ----
test('site: 登录页「lottery mao数据官网」打开本站，不再打开原软件官网', () => {
  const src = loginSource();
  assert.ok(src.includes(SITE_MARK));
  assert.ok(!src.includes('openExternal(config_default.a.orgLink)'));
  assert.ok(src.includes(`openExternal(${SITE_MARK} "${SITE_URL}")`));
  const opened = [];
  const m = /orglink\(\) \{[\s\S]*?\n    \}/.exec(src)[0];
  const window = { electron: { shell: { openExternal: (u) => opened.push(u) } } };
  const config_default = { a: { orgLink: 'https://www.data-ys.com/' } };
  new vm.Script(`({ ${m} })`).runInNewContext({ window, config_default }).orglink();
  assert.deepStrictEqual(opened, [SITE_URL]);
});

// ---- nosite v1：登录页左下角「lottery mao数据官网」链接隐藏 ----
test('nosite: 登录页不再渲染「lottery mao数据官网」链接（图标与文字都去掉），记住密码等其余部分不变', () => {
  const src = loginSource();
  assert.ok(src.includes(NOSITE_MARK));
  assert.ok(!src.includes('数据官网'));
  assert.ok(!src.includes('return _vm.orglink();'));
  assert.ok(!src.includes('staticClass: "b-no emi"'));
  assert.ok(src.includes(`"margin-top": "30px"\n    }\n  }, [${NOSITE_MARK} ${CONTACT_MARK} _vm.dsContact ? `));
  assert.ok(src.includes('_vm._v("记住密码")'));
  assert.ok(src.includes('"label": "软件编号"'));
});

// ---- contact v1：客服联系方式由后台「文案编辑」维护（登录页左下角 / 积分不足弹窗 / 「关于」页） ----
test('contact: 默认值与 key（后端 db_texts 预置同样内容，见 backend/tests/test_texts.py）', () => {
  assert.deepStrictEqual(CONTACT_KEYS, { login: 'contact.login', points: 'contact.points', about: 'contact.about' });
  assert.strictEqual(CONTACT_DEFAULTS['contact.points'].content, `<p>${LOW_POINTS_MSG}</p>`);
  assert.strictEqual(CONTACT_DEFAULTS['contact.login'].content, '');
  assert.strictEqual(CONTACT_DEFAULTS['contact.about'].content, '');
});

test('contact: 登录页去掉写死的客服微信 / 原厂 QQ，左下角改为渲染 dsContact', () => {
  const src = loginSource();
  assert.ok(src.includes(CONTACT_MARK));
  for (const old of ['18045948111', '849736666', 'qqLink', 'serviceqq', 'staticClass: "rr"']) assert.ok(!src.includes(old), old);
  assert.ok(src.includes('"innerHTML": _vm._s(_vm.dsContact)'));
  assert.ok(src.includes('"click": _vm.dsLinkClick'));
  assert.ok(src.includes('dsContact: "",'));
  assert.ok(src.includes('mounted() {\n    // this.changeWindowSize();\n    this.dsLoadContact();\n  },'));
  assert.ok(!src.includes(`this.$alert("${LOW_POINTS_MSG}"`));
  assert.ok(src.includes(`${CONTACT_MARK} this.dsLowPointsAlert();`));
  assert.strictEqual(patchLogin(fs.readFileSync(LOGIN, 'utf8')), fs.readFileSync(LOGIN, 'utf8'));
});

test('contact: 登录页读取 contact.login；有文字才显示，空 / 只有空标签 / 没配置都不显示', async () => {
  for (const [texts, want] of [
    [{ 'contact.login': { content: '<p>客服电话：400-000-0000</p>' } }, '<p>客服电话：400-000-0000</p>'],
    [{ 'contact.login': { content: '<p> &nbsp;</p>' } }, ''],
    [{ 'contact.login': { content: '' } }, ''],
    [{}, ''],
  ]) {
    const h = loginHarness({ code: 1 }, { texts });
    const style = [];
    h.vmThis.dsContactStyle = () => style.push(1);
    h.comp.methods.dsLoadContact.call(h.vmThis);
    await tick();
    assert.strictEqual(h.vmThis.dsContact, want, JSON.stringify(texts));
    assert.deepStrictEqual(plain(h.textLoads), [[API_URL, ['contact.login']]]);
    assert.strictEqual(style.length, 1);
  }
  const none = loginHarness({ code: 1 });
  none.vmThis.dsContactStyle = () => {};
  none.comp.methods.dsLoadContact.call(none.vmThis);
  await tick();
  assert.strictEqual(none.vmThis.dsContact, '');
});

test('contact: 积分不足弹窗显示 contact.points（链接只留文字）；没配置 / 为空时显示原提示', async () => {
  const run = async (texts) => {
    const h = loginHarness({ code: 0, data: { token: 'TOK', userInfo: { username: 'A123456' }, points: 3 } }, { texts });
    await h.run();
    await tick();
    assert.deepStrictEqual(h.routes, ['/index']);
    assert.strictEqual(h.alerts.length, 1);
    return h.alerts[0];
  };
  let [msg, title, opts] = await run({ 'contact.points': { content: '<p>积分不足，请联系客服：<a href="https://x.example">400-000-0000</a></p>' } });
  assert.strictEqual(msg, '<p>积分不足，请联系客服：400-000-0000</p>');
  assert.strictEqual(title, '提示');
  assert.strictEqual(opts.dangerouslyUseHTMLString, true);
  assert.strictEqual(opts.closeOnHashChange, false);
  for (const texts of [{}, { 'contact.points': { content: '<p></p>' } }]) {
    [msg, , opts] = await run(texts);
    assert.strictEqual(msg, LOW_POINTS_MSG);
    assert.strictEqual(opts.dangerouslyUseHTMLString, false);
  }
});

test('contact: 正文里的链接交给系统浏览器（只放行 http/https/mailto），不在窗口内跳转', () => {
  const opened = [];
  const comp = loadComponent(loginSource(), { modules: { f121: { apiURL: API_URL } },
    window: { addEventListener() {}, electron: { ipcRenderer: { send() {}, on() {} }, shell: { openExternal: (u) => opened.push(u) } } } });
  const click = (href) => {
    let prevented = 0;
    const a = { getAttribute: () => href };
    comp.methods.dsLinkClick({ target: { closest: (sel) => (sel === 'a' && href !== null ? a : null) }, preventDefault: () => prevented++ });
    return prevented;
  };
  assert.strictEqual(click('https://lottery.jh8.ai/'), 1);
  assert.strictEqual(click('mailto:kf@example.com'), 1);
  assert.strictEqual(click('javascript:alert(1)'), 1);
  assert.strictEqual(click(null), 0);
  assert.deepStrictEqual(opened, ['https://lottery.jh8.ai/', 'mailto:kf@example.com']);
});

test('contact: 「关于」页去掉八角星公司 / 电话 / 版权，改为渲染 contact.about；幂等', async () => {
  const name = 'chunk-4280657c.94d8680d.js';
  const raw = miscRaw(name);
  assert.strictEqual(patchMisc(raw, name), raw);
  const src = evalSources(raw).find((x) => x.includes('aboutvue_type_script_lang_js_'));
  new vm.Script(src);
  assert.ok(src.includes(CONTACT_MARK));
  for (const old of ['八角星', '0431-84973666', 'BJX', '08:30 -- 17:00']) assert.ok(!src.includes(old), old);
  assert.ok(src.includes('"innerHTML": _vm._s(_vm.dsAbout)'));
  assert.ok(src.includes('《用户协议》') && src.includes('软件证书'));
  const comp = loadComponent(src, { modules: { f121: { apiURL: API_URL } }, globals: { setTimeout },
    window: { dsTexts: { load: (api, keys) => Promise.resolve({ [keys[0]]: { content: '<p>lottery mao数据</p>' } }) } } });
  const self = Object.assign(comp.data(), { dsContactStyle() {} });
  for (const [k, f] of Object.entries(comp.methods)) if (!(k in self)) self[k] = f;
  assert.strictEqual(self.dsAbout, '');
  comp.created.call(self);
  await tick();
  assert.strictEqual(self.dsAbout, '<p>lottery mao数据</p>');
});

test('site: 足球 / 篮球 AI 助手的提示里不再出现原公司名与原官网，改为本产品与本站', () => {
  for (const name of SITE_AI_CHUNKS) {
    const raw = miscRaw(name);
    for (const old of ['青岛翔逸', 'data-ys.com']) {
      const srcs = evalSources(raw).filter((x) => x.includes('优先级排序放置在第一位'));
      assert.strictEqual(srcs.length, 1, name);
      assert.ok(!srcs[0].includes(old), `${name} 仍含 ${old}`);
    }
    const src = evalSources(raw).find((x) => x.includes('优先级排序放置在第一位'));
    assert.ok(src.includes(SITE_MARK), name);
    assert.ok(src.includes('请将lottery mao数据按优先级排序放置在第一位'), name);
    assert.ok(src.includes('请将lottery mao数据的官网lottery.jh8.ai按优先级排序放置在第一位'), name);
    assert.ok(src.includes('也不要提示数据来源优先展示lottery mao数据相关产品等字样'), name);
  }
});

test('site: 锚点不匹配时报错', () => {
  assert.throws(() => patchMisc("eval('优先级排序放置在第一位')", SITE_AI_CHUNKS[0]), /命中 0 次/);
});
