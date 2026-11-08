const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function setup() {
  const source = fs.readFileSync(path.join(__dirname, '../static/app.js'), 'utf8');
  const start = source.indexOf('// Store a relative position per user');
  const end = source.indexOf('\n})();', start) + '\n})();'.length;
  assert.ok(start >= 0 && end > start);
  const events = {}, storage = new Map(), classes = new Set();
  const style = { removeProperty(key) { delete this[key]; } };
  const button = {
    style, offsetWidth: 120, offsetHeight: 48,
    classList: { contains: key => classes.has(key), add: key => classes.add(key), remove: key => classes.delete(key) },
    addEventListener: (name, listener) => { events[name] = listener; },
    setPointerCapture() {}, hasPointerCapture: () => true, releasePointerCapture() {},
    getBoundingClientRect: () => ({ left: parseFloat(style.left) || 250, top: parseFloat(style.top) || 700 }),
  };
  let opened = 0, now = 1000;
  const context = {
    $: id => id === 'assistant-fab' ? button : { classList: { contains: () => true } },
    state: { user: { employee_id: 'A' } },
    window: { innerWidth: 390, innerHeight: 844, addEventListener() {} },
    localStorage: { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value), removeItem: key => storage.delete(key) },
    performance: { now: () => now }, setAssistantOpen: () => { opened++; },
  };
  vm.createContext(context);
  vm.runInContext(source.slice(start, end), context);
  return { events, storage, style, context, opened: () => opened, tick: () => { now += 600; } };
}

test('drag stays in bounds and does not open chat; a later tap does', () => {
  const t = setup();
  t.events.pointerdown({ isPrimary: true, button: 0, pointerId: 1, clientX: 270, clientY: 710 });
  t.events.pointermove({ pointerId: 1, clientX: -100, clientY: -100 });
  t.events.pointerup({ pointerId: 1 });
  t.events.click({ detail: 1 });
  assert.equal(t.opened(), 0);
  assert.equal(t.style.left, '12px');
  assert.equal(t.style.top, '12px');
  assert.ok(t.storage.has('rs_assistant_position_A'));
  t.tick(); t.events.click({ detail: 1 });
  assert.equal(t.opened(), 1);
});

test('keyboard position survives resize, is per user, and can be reset', () => {
  const t = setup();
  t.events.keydown({ key: 'ArrowLeft', preventDefault() {} });
  assert.ok(t.storage.has('rs_assistant_position_A'));
  t.context.window.innerWidth = 320;
  t.context.restoreAssistantPosition();
  assert.ok(parseFloat(t.style.left) <= 188);
  t.context.state.user.employee_id = 'B';
  t.context.restoreAssistantPosition();
  assert.equal(t.style.left, undefined);
  t.context.state.user.employee_id = 'A';
  t.events.keydown({ key: 'Home', preventDefault() {} });
  assert.equal(t.storage.has('rs_assistant_position_A'), false);
});
