'use strict';
const test = require('node:test');
const assert = require('node:assert');
const L = require('../lib/logic');
const i18n = require('../lib/i18n');

// The expectations below are the German texts; English is checked in i18n.test.js.
i18n.setLanguage('de');

const t = (state, phase = null) => ({ state, phase });

test('Aktionen je Zustand', () => {
  assert.deepStrictEqual(L.actionsFor(t('entwurf')).map((a) => a.key).sort(), ['entwerfen', 'umsetzen', 'sofort', 'verwerfen'].sort());
  assert.ok(!L.actionsFor(t('neu')).some((a) => a.key === 'umsetzen'), 'ohne Entwurf keine Umsetzung');
  assert.deepStrictEqual(L.actionsFor(t('in_arbeit')), []);
});

test('Umsetzen geht nur aus dem Entwurf', () => {
  assert.strictEqual(L.applyAction(t('entwurf'), 'umsetzen'), 'umsetzen');
  for (const s of ['neu', 'entwerfen', 'rueckfrage', 'umgesetzt', 'fehler']) assert.throws(() => L.applyAction(t(s), 'umsetzen'));
});

test('Antwort und Nachbessern brauchen einen Kommentar', () => {
  assert.throws(() => L.applyAction(t('rueckfrage', 'entwerfen'), 'antworten', '  '), /Kommentar/);
  assert.strictEqual(L.applyAction(t('rueckfrage', 'entwerfen'), 'antworten', 'ja'), 'entwerfen');
  assert.strictEqual(L.applyAction(t('rueckfrage', 'umsetzen'), 'antworten', 'ja'), 'umsetzen');
  assert.throws(() => L.applyAction(t('umgesetzt'), 'nachbessern', ''), /Kommentar/);
  assert.strictEqual(L.applyAction(t('pruefen'), 'nachbessern', 'Licht zu hell'), 'umsetzen');
  assert.strictEqual(L.applyAction(t('fehler', 'umsetzen'), 'wiederholen'), 'umsetzen');
  assert.throws(() => L.applyAction(t('neu'), 'gibtsnicht'), /Unbekannte/);
});

test('Sofort umsetzen', () => {
  assert.strictEqual(L.applyAction(t('neu'), 'sofort'), 'umsetzen');
  assert.strictEqual(L.applyAction(t('entwurf'), 'sofort'), 'umsetzen');
  assert.throws(() => L.applyAction(t('in_arbeit'), 'sofort'));
  assert.throws(() => L.applyAction(t('umgesetzt'), 'sofort'), /nicht möglich/, 'nach Umsetzung nur Nachbessern mit Kommentar');
  assert.ok(L.actionsFor(t('neu')).find((a) => a.key === 'sofort').immediate);
  assert.deepStrictEqual(L.parseIntake('sofort: Flurlicht dimmen'), { title: 'Flurlicht dimmen', immediate: true });
  assert.deepStrictEqual(L.parseIntake('Sofort - Licht'), { title: 'Licht', immediate: true });
  assert.deepStrictEqual(L.parseIntake('! Licht'), { title: 'Licht', immediate: true });
  assert.deepStrictEqual(L.parseIntake('Sofortbild-Kamera einbinden'), { title: 'Sofortbild-Kamera einbinden', immediate: false });
  assert.deepStrictEqual(L.parseIntake('Licht!'), { title: 'Licht!', immediate: false });
  const q = L.pickQueue([{ id: 1, state: 'umsetzen', updated: 'a' }, { id: 2, state: 'entwerfen', updated: 'a' }], 5, [1]);
  assert.deepStrictEqual(q.map((x) => x.t.id), [1], 'Sofort-Lauf nimmt nur die angestoßenen Tickets');
});

test('Uhrzeiten', () => {
  assert.deepStrictEqual(L.parseTimes(['16:00', '9:05', '16:00']), ['09:05', '16:00']);
  assert.throws(() => L.parseTimes(['25:00']));
  assert.throws(() => L.parseTimes(['abc']));
  const fired = new Set();
  const at = (h, m) => new Date(2026, 10, 22, h, m);
  assert.deepStrictEqual(L.dueTimes(['11:00'], at(10, 59), fired), []);
  assert.deepStrictEqual(L.dueTimes(['11:00'], at(11, 0), fired), ['2026-11-22 11:00']);
  fired.add('2026-11-22 11:00');
  assert.deepStrictEqual(L.dueTimes(['11:00'], at(11, 1), fired), [], 'nur einmal am Tag');
  assert.deepStrictEqual(L.dueTimes(['11:00'], at(11, 30), new Set()), [], 'nicht lange nachholen');
  assert.strictEqual(L.nextRun(['11:00', '16:00'], at(12, 0)), 'heute 16:00');
  assert.strictEqual(L.nextRun(['11:00', '16:00'], at(17, 0)), 'morgen 11:00');
});

test('Warteschlange: Entwürfe zuerst, älteste zuerst, begrenzt', () => {
  const tickets = [
    { id: 1, state: 'umsetzen', updated: '2026-01-01' },
    { id: 2, state: 'entwerfen', updated: '2026-01-03' },
    { id: 3, state: 'entwerfen', updated: '2026-01-02' },
    { id: 4, state: 'neu', updated: '2026-01-01' },
  ];
  assert.deepStrictEqual(L.pickQueue(tickets, 5).map((q) => [q.t.id, q.phase]), [[3, 'entwerfen'], [2, 'entwerfen'], [1, 'umsetzen']]);
  assert.strictEqual(L.pickQueue(tickets, 2).length, 2);
});

test('Wächter erkennen Schrumpfung, Verschwinden und neue Ausfälle', () => {
  const before = { states: { 'light.a': 'on', 'sensor.b': '3', 'sensor.c': 'unavailable', 'sensor.d': 'unknown' }, files: { 'configuration.yaml': 5000, 'small.yaml': 100, 'gone.yaml': 2000 } };
  const after = { states: { 'light.a': 'unavailable', 'sensor.c': 'unavailable', 'sensor.d': 'unavailable' }, files: { 'configuration.yaml': 1200, 'small.yaml': 10 } };
  const w = L.compareWatch(before, after);
  assert.deepStrictEqual(w.vanished, ['sensor.b']);
  assert.deepStrictEqual(w.unavailable, ['light.a'], 'vorher schon kaputt oder unbekannt zählt nicht');
  assert.deepStrictEqual(w.shrunk.map((s) => s.file).sort(), ['configuration.yaml', 'gone.yaml']);
  const second = L.compareWatch(before, { states: { 'light.a': 'on', 'sensor.c': 'unavailable' }, files: after.files });
  const c = L.confirmWatch(w, second);
  assert.deepStrictEqual(c.unavailable, [], 'nach Neustart wieder da');
  assert.deepStrictEqual(c.vanished, ['sensor.b']);
  const reasons = L.watchAlarm(c, { result: 'invalid', errors: 'x' });
  assert.strictEqual(reasons.length, 3);
  assert.deepStrictEqual(L.watchAlarm({ vanished: [], unavailable: [], shrunk: [] }, { result: 'valid' }), []);
});

test('Ergebnis von Claude auswerten', () => {
  const ok = JSON.stringify({ type: 'result', is_error: false, session_id: 's', result: '', structured_output: { status: 'entwurf', zusammenfassung: 'z', details: 'd' }, permission_denials: [{}] });
  const r = L.interpretResult('entwerfen', ok);
  assert.strictEqual(r.kind, 'entwurf');
  assert.strictEqual(r.denied, 1);
  assert.strictEqual(L.interpretResult('umsetzen', ok).kind, 'fehler', 'Entwurfsstatus in der Umsetzung ist falsch');
  const fenced = JSON.stringify({ type: 'result', result: 'x\n```json\n{"status":"umgesetzt","zusammenfassung":"z","details":"d"}\n```' });
  assert.strictEqual(L.interpretResult('umsetzen', fenced).kind, 'umgesetzt');
  assert.strictEqual(L.interpretResult('entwerfen', JSON.stringify({ is_error: true, result: "You've hit your usage limit · resets 5pm" })).kind, 'kontingent');
  assert.strictEqual(L.interpretResult('umsetzen', JSON.stringify({ is_error: true, result: 'Failed to authenticate: this login reached its time limit and cannot be renewed. Run `claude auth login` to sign in again' })).kind, 'anmeldung', 'Zeitgrenze der Anmeldung ist kein Kontingent');
  assert.strictEqual(L.interpretResult('umsetzen', JSON.stringify({ is_error: true, result: 'Failed to authenticate. API Error: 401 OAuth access token has expired.' })).kind, 'anmeldung');
  assert.strictEqual(L.interpretResult('entwerfen', JSON.stringify({ is_error: true, result: 'Invalid API key · Please run /login' })).kind, 'anmeldung');
  assert.strictEqual(L.interpretResult('entwerfen', 'kaputt').kind, 'fehler');
  assert.strictEqual(L.interpretResult('entwerfen', JSON.stringify({ result: 'kein json' })).kind, 'fehler');
});

test('Fortschritt, Kontingent und Benachrichtigungsknöpfe', () => {
  assert.strictEqual(L.stepText('Read', { file_path: '/homeassistant/automations.yaml' }), 'liest automations.yaml');
  assert.strictEqual(L.stepText('Bash', { command: 'ha-read states', description: 'Zustände lesen' }), 'Zustände lesen');
  assert.strictEqual(L.stepText('Bash', { command: 'ha-read check' }), 'führt aus: ha-read check');
  const raw = [
    JSON.stringify({ type: 'rate_limit_event', rate_limit_info: { unifiedWindows: { seven_day: { utilization: 0.42, resetsAt: 100 }, five_hour: { utilization: 0.1, resetsAt: 50 } } } }),
    'kein json',
    JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Grep', input: { pattern: 'flur' } }] } }),
    JSON.stringify({ type: 'result', is_error: false, structured_output: { status: 'entwurf', zusammenfassung: 'z', details: 'd' } }),
  ].join('\n');
  const p = L.parseStream(raw);
  assert.deepStrictEqual(p.steps, ['sucht nach "flur"']);
  assert.deepStrictEqual(p.quota, { window: 'seven_day', utilization: 0.42, resetsAt: 100, status: undefined });
  assert.strictEqual(L.interpretResult('entwerfen', raw).kind, 'entwurf', 'Streamformat wird ausgewertet');
  assert.strictEqual(L.quotaBlocks({ utilization: 0.8, resetsAt: 200 }, 80, 100), true);
  assert.strictEqual(L.quotaBlocks({ utilization: 0.79, resetsAt: 200 }, 80, 100), false);
  assert.strictEqual(L.quotaBlocks({ utilization: 0.95, resetsAt: 50 }, 80, 100), false, 'Fenster schon erneuert');
  assert.strictEqual(L.quotaBlocks({ utilization: 0.95 }, 0, 100), false, '0 schaltet aus');
  assert.deepStrictEqual(L.notifyActions('entwurf', 7).map((a) => a.action), ['HAUSMEISTER_SOFORT_7', 'HAUSMEISTER_UMSETZEN_7', 'HAUSMEISTER_VERWERFEN_7']);
  assert.strictEqual(L.notifyActions('rueckfrage', 7)[0].behavior, 'textInput');
  assert.deepStrictEqual(L.notifyActions('erledigt', 7), []);
  for (const s of ['entwurf', 'rueckfrage', 'umgesetzt', 'pruefen', 'fehler']) {
    for (const a of L.notifyActions(s, 3)) {
      const p2 = L.parseNotifyAction(a.action);
      assert.ok(p2 && p2.id === 3, a.action);
      assert.ok(L.ACTIONS[p2.key].from.includes(s), `${a.action} ist im Zustand ${s} erlaubt`);
    }
  }
  assert.strictEqual(L.parseNotifyAction('HAUSMEISTER_GIBTSNICHT_1'), null);
  assert.strictEqual(L.parseNotifyAction('ANDERES'), null);
});

test('Von selbst geänderte Dateien', () => {
  for (const f of ['zigbee2mqtt/state.json', '.storage/googlefindmy_secrets_01ABC', '.storage/ha_housekeeper.events', '.storage/meshcore.X.discovered_contacts', '.storage/core.restore_state', '.storage/core.entity_registry']) assert.ok(L.isVolatile(f), f);
  for (const f of ['configuration.yaml', 'automations.yaml', '.storage/core.config_entries', '.storage/lovelace.klima', 'packages/licht.yaml']) assert.ok(!L.isVolatile(f), f);
  assert.ok(L.isVolatile('custom/x.json', ['custom/x.json']), 'gelernt');
});

test('Dateinamen', () => {
  assert.strictEqual(L.slug('Flurlicht über Nacht dimmen!'), 'flurlicht-ueber-nacht-dimmen');
  assert.strictEqual(L.slug('???'), 'ticket');
});

test('Anmeldung: abgelaufen bis zur Erneuerung', () => {
  const failed = '2026-12-23T13:25:00.000Z';
  assert.strictEqual(L.loginState(false, 0, null), 'missing');
  assert.strictEqual(L.loginState(true, Date.parse('2026-12-20T10:00:00Z'), null), 'ok');
  assert.strictEqual(L.loginState(true, Date.parse('2026-12-20T10:00:00Z'), failed), 'expired', 'Datei vorhanden, aber vor dem Fehler');
  assert.strictEqual(L.loginState(true, Date.parse(failed), failed), 'expired', 'gleiche Zeit zählt nicht als erneuert');
  assert.strictEqual(L.loginState(true, Date.parse('2026-12-23T14:00:00Z'), failed), 'ok', 'neu angemeldet');
});

test('Erinnerung: Tickets, die auf einen Menschen warten', () => {
  const day = 86400000;
  const now = Date.parse('2026-12-23T10:00:00Z');
  const mk = (id, state, ago) => ({ id, title: `T${id}`, state, updated: new Date(now).toISOString(), history: [{ at: new Date(now - ago).toISOString(), to: state }] });
  const tickets = [mk(1, 'pruefen', 4 * day), mk(2, 'entwurf', 1 * day), mk(3, 'rueckfrage', 5 * day), mk(4, 'neu', 9 * day), mk(5, 'erledigt', 9 * day), mk(6, 'umgesetzt', 3 * day)];
  const r = L.staleWaiting(tickets, 3, now);
  assert.deepStrictEqual(r.map((x) => x.id), [3, 1, 6], 'älteste zuerst, nur wartende Zustände ab 3 Tagen');
  assert.strictEqual(r[0].days, 5);
  assert.deepStrictEqual(L.staleWaiting(tickets, 0, now), [], '0 schaltet aus');
  // Zeitpunkt ist der letzte Wechsel in den aktuellen Zustand, nicht ein Kommentar danach.
  const t = { id: 7, title: 'T7', state: 'pruefen', updated: new Date(now).toISOString(), history: [{ at: new Date(now - 10 * day).toISOString(), to: 'pruefen' }, { at: new Date(now - day).toISOString(), to: 'umsetzen' }, { at: new Date(now - 4 * day).toISOString(), to: 'pruefen' }] };
  assert.strictEqual(L.staleWaiting([t], 3, now)[0].days, 4);
});

test('Token: Plausibilität und Fingerabdruck', () => {
  assert.ok(L.tokenValid('sk-ant-oat01-abcdefghijklmnopqrstuvwxyz_0123'));
  assert.ok(!L.tokenValid('kurz'));
  assert.ok(!L.tokenValid('mit leerzeichen 0123456789abcdef'));
  assert.ok(!L.tokenValid('zeile1\nzeile2-0123456789abcdef'));
  assert.strictEqual(L.fingerprint('a').length, 16);
  assert.notStrictEqual(L.fingerprint('a'), L.fingerprint('b'));
});

test('Lehren: anhängen, nicht doppelt, begrenzt', () => {
  let d = '# Wissen\n\n## Heizung\n\n- Fakt\n';
  d = L.addLesson(d, 'Lehren aus Tickets', '2026-12-23 #41 A');
  assert.match(d, /## Lehren aus Tickets\n\n- 2026-12-23 #41 A\n/);
  assert.strictEqual(L.addLesson(d, 'Lehren aus Tickets', '2026-12-24 #42 A'), d, 'gleicher Inhalt mit anderem Datum ist doppelt');
  d = L.addLesson(d, 'Lehren aus Tickets', '2026-12-24 #42 B');
  assert.match(d, /- 2026-12-23 #41 A\n- 2026-12-24 #42 B\n/);
  assert.match(d, /## Heizung\n\n- Fakt/, 'andere Abschnitte bleiben');
  let e = '## Lehren aus Tickets\n\n- x\n\n## Danach\n\n- bleibt\n';
  for (let i = 0; i < 5; i += 1) e = L.addLesson(e, 'Lehren aus Tickets', `L${i}`, 3);
  assert.deepStrictEqual(e.match(/^- L\d/gm), ['- L2', '- L3', '- L4']);
  assert.match(e, /## Danach\n\n- bleibt/);
});

test('Schwärzen und Ticketübersicht', () => {
  assert.strictEqual(L.redact('a sk-ant-oat01-xyzxyzxyzxyz b', ['sk-ant-oat01-xyzxyzxyzxyz']), 'a [***] b');
  assert.strictEqual(L.redact('kurz abc', ['abc']), 'kurz abc', 'zu kurze Werte werden nicht ersetzt');
  assert.deepStrictEqual(L.redactDeep({ a: ['x secret-value-123456'], n: 1 }, ['secret-value-123456']), { a: ['x [***]'], n: 1 });
  const tk = (id, state, updated) => ({ id, title: `T${id}`, state, updated, results: [{ summary: `S${id}` }] });
  const lines = L.ticketOverview([tk(1, 'erledigt', '2026-12-01'), tk(2, 'entwurf', '2026-12-02'), tk(3, 'erledigt', '2026-12-03'), tk(4, 'neu', '2026-12-04')], 4, 1);
  assert.deepStrictEqual(lines.map((l) => l.slice(0, 4)), ['- #2', '- #3']);
  assert.match(lines[0], /S2$/);
});

test('Prüfer: Urteil lesen', () => {
  const ok = L.parseReview(JSON.stringify({ type: 'result', is_error: false, structured_output: { urteil: 'nachbessern', einwaende: [' a ', ''], empfehlung: 'b' } }));
  assert.deepStrictEqual({ u: ok.urteil, e: ok.einwaende, r: ok.empfehlung }, { u: 'nachbessern', e: ['a'], r: 'b' });
  assert.strictEqual(L.parseReview(JSON.stringify({ type: 'result', is_error: true, result: 'x' })), null);
  assert.strictEqual(L.parseReview(JSON.stringify({ type: 'result', structured_output: { urteil: 'vielleicht' } })), null);
  assert.strictEqual(L.parseReview('kaputt'), null);
  assert.strictEqual(L.reviewStage({ kind: 'rundgang' }, 'entwerfen', 'entwurf', 'entwurf'), null);
  assert.strictEqual(L.reviewStage({ kind: 'ticket' }, 'entwerfen', 'anmeldung', 'entwerfen'), null);
  assert.strictEqual(L.reviewStage({ kind: 'ticket' }, 'umsetzen', 'rueckfrage', 'rueckfrage'), 'rueckfrage');
  assert.ok(L.reviewRedo('entwerfen', 'entwurf', 'nachbessern'));
  assert.ok(!L.reviewRedo('entwerfen', 'entwurf', 'ok'));
});
