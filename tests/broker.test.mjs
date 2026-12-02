// Проверка перехода дашборда на БКС: Сбер и Т‑Инвестиции заморожены,
// показывается только БКС, переключатель скрыт при одном брокере.
// Запуск: node tests/broker.test.mjs
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import assert from 'node:assert/strict';

const adapter = readFileSync(new URL('../supabase-adapter.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
function sourceOf(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.notEqual(start, -1, `function ${name}() не найдена`);
  let depth = 0, opened = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (c === '{') { depth++; opened = true; }
    else if (c === '}') { depth--; if (opened && depth === 0) return html.slice(start, i + 1); }
  }
  throw new Error(`не сбалансированы скобки в ${name}()`);
}

function makeContext(rows) {
  const store = {};
  const host = {
    hidden: true, innerHTML: '',
    querySelectorAll() { return []; }
  };
  const calls = [];
  const client = {
    auth: { getSession: () => Promise.resolve({ data: { session: null } }) },
    rpc(name, args) { calls.push([name, args]); return Promise.resolve({ data: null, error: null }); },
    from(table) {
      let filters = {};
      const q = {
        select() { return q; },
        eq(k, v) { filters[k] = v; return q; },
        order() { return q; },
        limit() { return q; },
        maybeSingle() { return q; },
        then(resolve) {
          let data = rows[table] || [];
          Object.keys(filters).forEach(k => {
            data = data.filter(r => String(r[k]) === String(filters[k]));
          });
          return Promise.resolve({ data, error: null }).then(resolve);
        }
      };
      return q;
    }
  };
  const connect = { hidden: true, cloneNode() { return this; }, addEventListener() {}, parentNode: { replaceChild() {} } };
  const ctx = {
    console,
    localStorage: {
      getItem: k => store[k] || null,
      setItem: (k, v) => { store[k] = v; },
    },
    document: {
      querySelector: () => null,
      getElementById: id => id === 'brokerSwitch' ? host : id === 'btnConnectBroker' ? connect : null,
    },
    setTimeout, clearTimeout,
    state: { quotes: {}, settings: {}, goals: [] },
    currentAccount: { id: 'user-1' },
    scheduleServerSave() {},
    renderAll() {},
    refreshMarket: () => Promise.resolve(true),
  };
  ctx.window = { supabase: { createClient: () => client } };
  vm.createContext(ctx);
  vm.runInContext(sourceOf('normalizeReport'), ctx);
  vm.runInContext(adapter, ctx);
  ctx.__rpcCalls = calls;
  return { ctx, host, store, connect };
}

function payload(name, positions) {
  return {
    period: { from: '2026-10-01', to: '2026-11-26' },
    positions: positions || [{ name, isin: name, qty: 1, price: 100, value: 100 }],
    trades: [], cashflow: [], assets: [], reference: []
  };
}

const bcsPayload = payload('БКС ОФЗ', [{
  name: 'ОФЗ 26247', isin: 'RU000A0J2Q06', code: 'SU26247RMFS5',
  type: 'Государственная облигация', qty: 10, price: 79.19, value: 8044, "nkд": 125
}]);
bcsPayload.reference = [{
  code: 'SU26247RMFS5', isin: 'RU000A0J2Q06', name: 'ОФЗ 26247',
  type: 'Государственная облигация', faceValue: 1000
}];

const rows = {
  app_settings: [],
  goals: [],
  quotes: [
    { user_id: 'user-1', broker: 'sber', ticker: 'SBER', secid: 'SBER', price: 290, accrued: 0 },
    { user_id: 'user-1', broker: 'tinvest', ticker: 'T', secid: 'T', price: 310, accrued: 0 },
    { user_id: 'user-1', broker: 'bcs', ticker: 'SU26247RMFS5', secid: 'SU26247RMFS5', price: 79.19, accrued: 12.5 },
  ],
  positions: [{ user_id: 'user-1', broker: 'sber', isin: 'SBER', ticker: 'SBER', count: 1, avg_price: 280 }],
  reports: [
    { user_id: 'user-1', broker: 'sber', period_from: '2026-10-01', period_to: '2026-11-26', payload: payload('Сбер') },
    { user_id: 'user-1', broker: 'tinvest', period_from: '2026-10-01', period_to: '2026-11-26', payload: payload('Тинвест') },
    { user_id: 'user-1', broker: 'bcs', period_from: '2026-10-01', period_to: '2026-11-26', payload: bcsPayload },
  ],
  transactions: [],
  broker_accounts: [
    { user_id: 'user-1', broker: 'tinvest', account_id: 'acc-1', enabled: true, status: 'ok' },
    { user_id: 'user-1', broker: 'bcs', account_id: 'BCS123', enabled: true, status: 'ok' },
  ],
};

const { ctx, host, connect } = makeContext(rows);
assert.equal(ctx.window.getAvailableBrokers().join(','), 'bcs', 'брокер по умолчанию — БКС');
assert.equal(ctx.window.getActiveBroker(), 'bcs');
await ctx.loadServerState();
assert.equal(ctx.window.getAvailableBrokers().join(','), 'bcs', 'Сбер и Т‑Инвестиции заморожены');
assert.equal(host.hidden, true, 'переключатель скрыт при одном брокере');
assert.equal(connect.hidden, false, 'кнопка подключения БКС видна вошедшему пользователю');
assert.equal(ctx.state.report.positions[0].name, 'ОФЗ 26247', 'показаны позиции БКС');
assert.ok(ctx.state.quotes.SU26247RMFS5, 'котировки БКС загружены');
assert.equal(ctx.state.quotes.SBER, undefined, 'котировки Сбера не подмешиваются');
assert.equal(ctx.state.quotes.T, undefined, 'котировки Т‑Инвестиций не подмешиваются');

// Только старые данные Сбера: дашборд не показывает их и не берёт демо-отчёт.
const onlySber = makeContext({
  ...rows,
  reports: [rows.reports[0]],
  quotes: [rows.quotes[0]],
  positions: [rows.positions[0]],
  broker_accounts: [],
});
await onlySber.ctx.loadServerState();
assert.equal(onlySber.ctx.window.getAvailableBrokers().join(','), 'bcs');
assert.equal(onlySber.host.hidden, true, 'переключатель скрыт');
assert.equal(onlySber.ctx.state.report.positions.length, 0, 'данные Сбера не выдаются за БКС');
assert.equal(onlySber.ctx.state.report.trades.length, 0);
assert.equal(onlySber.ctx.state.quotes.SBER, undefined, 'котировки Сбера скрыты');

// Токен сохраняется именно для БКС.
assert.match(adapter, /p_broker:\s*'bcs'/);

console.log('OK: дашборд на БКС, Сбер и Т‑Инвестиции скрыты, токен сохраняется для bcs');
