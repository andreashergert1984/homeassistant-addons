'use strict';
// Released actuators in the rules and self-optimization without approval.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'hausmeister-selfopt-'));
Object.assign(process.env, {
  HM_DATA_DIR: tmp, HM_STATE: path.join(tmp, 'state.json'), HM_SHARE_DIR: path.join(tmp, 'share'), HM_WORK_DIR: path.join(tmp, 'work'),
  HM_TERMINAL_RC: path.join(tmp, 'terminal.rc'),
  HM_WISSEN: path.join(tmp, 'wissen.md'), HM_OPTIONS: path.join(tmp, 'options.json'),
});
const policy = require('../lib/policy');
const selfopt = require('../lib/selfopt');
const ha = require('../lib/ha');
const i18n = require('../lib/i18n');
const L = require('../lib/logic');
const { Store } = require('../lib/store');
const { Runner } = require('../lib/runner');

const states = { 'number.flow': { state: '35.0' }, 'switch.valve_1': { state: 'on' }, 'climate.bad': { state: 'heat', attributes: { temperature: 21 } } };
const getState = async (e) => states[e];
const change = (entity_id, alt, neu) => ({ entity_id, alt, neu });

test('Plan: nur Freigaben, Bereiche, alter Wert, ein Schritt je Entität', async (t) => {
  policy.setActuators(['number.flow 28..38 step 1', 'switch.valve_*', 'climate.bad 18..22 step 0.5', 'cover.*']);
  t.after(() => { policy.setActuators([]); policy.setBlocked([]); });
  const ok = await selfopt.check([change('number.flow', '35', '34'), change('switch.valve_1', 'on', 'off'), change('climate.bad', '21', '20.5')], getState);
  assert.deepStrictEqual(ok.steps.map((s) => s.call.service), ['set_value', 'turn_off', 'set_temperature']);
  const why = async (c, stepped) => (await selfopt.check(c, getState, stepped)).why;
  assert.strictEqual(await why([change('number.other', '1', '2')]), 'released');
  assert.strictEqual(await why([change('number.flow', '35', '27')]), 'range');
  assert.strictEqual(await why([change('number.flow', '36', '34')]), 'old');
  assert.strictEqual(await why([change('cover.a', 'open', 'closed')]), 'kind');
  assert.strictEqual(await why([change('number.flow', '35', '34'), change('number.flow', '34', '33')]), 'twice');
  assert.strictEqual(await why([change('number.flow', '35', '34')], new Set(['number.flow'])), 'twice');
  assert.strictEqual(await why([]), 'count');
  assert.strictEqual(await why([change('number.flow', '35', '33')]), 'step');
  assert.strictEqual(await why([change('climate.bad', '21', '20')]), 'step');
  for (const entry of ['number.flow', 'number.flow 28..38', 'number.flow step 1']) {
    policy.setActuators([entry]);
    assert.strictEqual(await why([change('number.flow', '35', '34')]), 'nostep', entry);
  }
  policy.setActuators(['number.flow 28..38 step 1', 'switch.valve_*', 'switch.valve_1 approval']);
  assert.strictEqual(await why([change('switch.valve_1', 'on', 'off')]), 'approval');
  assert.deepStrictEqual(policy.actuatorList(), ['number.flow 28..38 step 1', 'switch.valve_*', 'switch.valve_1 approval']);
  assert.deepStrictEqual(policy.setActuators(['number.a 1..2 step 0', 'switch.a step 1', 'number.a approval 1..2']).length, 3);
  policy.setActuators(['switch.valve_*']);
  policy.setBlocked(['switch.*']);
  assert.strictEqual(await why([change('switch.valve_1', 'on', 'off')]), 'range', 'Sperrliste geht vor');
});

test('Selbstoptimierung: umsetzen, melden, stoppen', async (t) => {
  const calls = [];
  const notes = [];
  const real = { core: ha.core, notify: ha.notify };
  ha.core = async (method, p, data) => { if (method === 'GET') return getState(p.split('/').pop()); calls.push([p, data]); return []; };
  ha.notify = async (title, text, o) => { notes.push({ text, o }); };
  t.after(() => { Object.assign(ha, real); policy.setActuators([]); });
  policy.setActuators(['number.flow 28..38 step 1']);
  const store = new Store(path.join(tmp, 'runner.json'), null);
  const opts = { self_optimize: true };
  const runner = new Runner(store, opts);
  const draft = (plan, evidence = ['ha-read state number.flow: 35.0'], review = { urteil: 'ok' }, source = 'board') => {
    const tk = store.create({ title: 'x', by: 'x', state: 'entwurf', source });
    return [tk, { to: 'entwurf', result: { plan, evidence, review } }, new Set()];
  };
  const plan = { nur_freigegebene_aktoren: true, aenderungen: [change('number.flow', '35', '34')] };

  for (const args of [draft(null), draft({ ...plan, nur_freigegebene_aktoren: false }), draft(plan, []),
    draft(plan, ['x'], null), draft(plan, ['x'], { urteil: 'nachbessern' }), draft(plan, ['x'], { urteil: 'ok' }, 'todo'), draft(plan, ['x'], { urteil: 'ok' }, 'event')]) {
    assert.strictEqual(await runner.autoApply(...args), false);
    assert.strictEqual(args[0].state, 'entwurf');
  }
  runner.stopSelfOptimize(true, 'x');
  assert.strictEqual(await runner.autoApply(...draft(plan)), false);
  runner.stopSelfOptimize(false, 'x');
  opts.self_optimize = false;
  assert.strictEqual(await runner.autoApply(...draft(plan)), false);
  opts.self_optimize = true;
  assert.strictEqual(calls.length, 0);

  // Own optimization tickets and outside tickets with the option pass.
  opts.allow_immediate_from_outside = true;
  assert.strictEqual(await runner.autoApply(...draft(plan, ['x'], { urteil: 'ok' }, 'todo')), true);
  opts.allow_immediate_from_outside = false;
  assert.strictEqual(await runner.autoApply(...draft(plan, ['x'], { urteil: 'ok' }, 'optimierung')), true);
  calls.length = 0;
  notes.length = 0;

  const args = draft(plan);
  assert.strictEqual(await runner.autoApply(...args), true);
  assert.deepStrictEqual(calls, [['/services/number/set_value', { entity_id: 'number.flow', value: 34 }]]);
  assert.strictEqual(args[0].state, 'erledigt');
  assert.match(notes[0].text, /number\.flow: 35\.0 .* 34/);
  const stop = L.parseNotifyAction(notes[0].o.actions[0].action);
  assert.deepStrictEqual([stop.key, stop.id, stop.nonce], ['stopp', args[0].id, args[0].notify_nonce]);
});

test('Regel 6 nennt die Freigaben, höchstens ein Optimierungsticket pro Tag', () => {
  fs.writeFileSync(process.env.HM_OPTIONS, JSON.stringify({ run_times: ['11:00'], actuators_allowed: ['number.flow 28..38 step 1'], self_optimize: true }));
  const mod = require('../server');
  const rules = () => { mod.writeRuntimeFiles(); return fs.readFileSync(path.join(process.env.HM_WORK_DIR, 'CLAUDE.md'), 'utf8'); };
  for (const lang of ['de', 'en']) {
    i18n.setLanguage(lang);
    const out = rules();
    assert.ok(out.includes('`number.flow 28..38 step 1`') && out.includes('auto_aktoren'), lang);
    policy.setActuators([]);
    assert.strictEqual(rules(), fs.readFileSync(path.join(__dirname, '..', 'prompt', `regeln.${lang}.md`), 'utf8'), 'ohne Freigaben unverändert');
    policy.setActuators(['number.flow 28..38 step 1']);
  }
  const own = () => mod.store.data.tickets.filter((x) => x.source === 'optimierung');
  const today = L.dayKey(new Date());
  mod.maybeOptimize(`${today} 11:00`);
  mod.maybeOptimize(`${today} 11:00`);
  assert.strictEqual(own().length, 1);
  mod.runner.stopSelfOptimize(true, 'x');
  own()[0].state = 'erledigt';
  own()[0].created = '2000-01-01T00:00:00Z';
  mod.maybeOptimize(`${today} 11:00`);
  assert.strictEqual(own().length, 1, 'angehalten');
});
