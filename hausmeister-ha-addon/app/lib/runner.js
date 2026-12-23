'use strict';
// One run: backup snapshot, then the queued tickets one after another.

const { spawn, execFile } = require('child_process');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const ha = require('./ha');
const git = require('./git');
const L = require('./logic');
const policy = require('./policy');
const selfopt = require('./selfopt');
const i18n = require('./i18n');

const tr = i18n.t;
const { ACTOR, REASON } = L;

const WORK_DIR = process.env.HM_WORK_DIR || '/data/work';
const CLAUDE = process.env.HM_CLAUDE_BIN || 'claude';
const WISSEN = process.env.HM_WISSEN || '/data/wissen.md';
const HOME = process.env.HM_HOME_DIR || '/data/home';
// Long-lived token from `claude setup-token`, saved from the board (root only, not in backups).
const TOKEN_FILE = process.env.HM_TOKEN_FILE || '/data/oauth-token';

// Permission rules of Claude Code 2.1.x: "//" starts an absolute path, "Bash(x:*)" a command prefix.
const WEB = ['home-assistant.io', 'www.home-assistant.io', 'github.com', 'raw.githubusercontent.com', 'community.home-assistant.io'].map((d) => `WebFetch(domain:${d})`);
// Drafts and inspections: secrets.yaml and core.config_entries stay readable for the draft user
// (Home Assistant writes them with 0644), so the shell gets no command that opens files. Files are
// read and searched only with Read, Grep and Glob, to which the deny rules below apply (checked
// with 2.1.326 and again with 2.1.337 and 2.1.357: Grep and Glob refuse a denied path and leave denied files out of a search).
// ha-read and cfg-git go through the proxy; echo, printf and date open no files.
const READ_BASH = ['ha-read', 'cfg-git', 'echo', 'printf', 'date'];
const READ_TOOLS = ['Read', 'Glob', 'Grep', 'WebSearch', ...WEB, ...READ_BASH.map((c) => `Bash(${c}:*)`)];
const WRITE_TOOLS = ['Read', 'Edit', 'Write', 'Glob', 'Grep', 'WebSearch', ...WEB, 'Bash', `Edit(/${WISSEN})`];
// Settings, hooks and MCP servers only from the command line and /data/work (root), never from
// /data/home, which the draft user can write: a root implementation must not run its hooks.
const SETTINGS_ARGS = ['--setting-sources', 'project', '--strict-mcp-config'];
// The review model gets no tools at all.
const NO_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'MultiEdit', 'Glob', 'Grep', 'LS', 'WebFetch', 'WebSearch', 'NotebookEdit', 'NotebookRead', 'Task', 'Agent', 'TodoWrite', 'Skill', 'SlashCommand', 'BashOutput', 'KillShell'];

function reviewPrompt(t, result, stage) {
  const parts = [tr('prompt.review.task'), tr({ entwurf: 'prompt.review.stage_entwurf', rueckfrage: 'prompt.review.stage_rueckfrage', fehler: 'prompt.review.stage_fehler', waechter: 'prompt.review.stage_waechter' }[stage]), '', tr('prompt.ticket', { id: t.id, title: t.title }), '', t.text || tr('prompt.no_description'), ''];
  if (t.comments.length) parts.push(tr('prompt.comments'), ...t.comments.slice(-15).map((c) => `- ${c.at} ${c.by}: ${c.text}`), '');
  const approved = [...t.results].reverse().find((r) => r.phase === 'entwerfen' && r.kind === 'entwurf' && r !== result);
  if (result.phase === 'umsetzen' && approved) parts.push(tr('prompt.review.approved'), approved.details || '', '');
  parts.push(tr('prompt.review.result'), `status: ${result.kind}`, `zusammenfassung: ${result.summary || ''}`, '', result.details || result.message || '', '');
  if (result.question) parts.push(`frage: ${result.question}`, '');
  // What self_optimize would execute is judged too, not only the text about it.
  if (result.plan) parts.push(`auto_aktoren: ${JSON.stringify(result.plan)}`, '');
  if (result.plan && result.plan.nur_freigegebene_aktoren === true) parts.push(tr('prompt.review.auto'), '');
  parts.push(tr('prompt.review.evidence'), ...((result.evidence || []).length ? result.evidence.map((e) => `- ${e}`) : [tr('prompt.review.no_evidence')]), '');
  if ((result.files || []).length || (result.api || []).length) parts.push(`geaenderte_dateien: ${(result.files || []).join(', ')}`, `ha_aenderungen: ${(result.api || []).join(', ')}`, '');
  if ((result.watch || []).length) parts.push(tr('prompt.review.watch'), ...result.watch.map((w) => `- ${w}`), '');
  if ((result.log_errors || []).length) parts.push(tr('prompt.review.log'), ...result.log_errors.slice(0, 10).map((w) => `- ${String(w).slice(0, 300)}`), '');
  parts.push(tr('prompt.language'));
  return parts.join('\n');
}
// Closed in every phase: secrets, the login of Claude, the snapshots, the add-on itself, /proc
// (environment of other processes) and network tools in the shell.
function denyRules(work = git.WORK) {
  const abs = (p) => `/${path.resolve(p)}`;
  const files = [`${abs(work)}/secrets.yaml`, `${abs(work)}/**/secrets.yaml`, `${abs(work)}/.storage/auth*`, `${abs(work)}/.storage/core.config_entries`, `${abs(work)}/.storage/*credential*`,
    `${abs(HOME)}/.claude/**`, abs(TOKEN_FILE), `${abs(git.GIT_DIR)}/**`, '//proc/**', '//app/**'];
  return [...files.map((f) => `Read(${f})`), ...files.map((f) => `Edit(${f})`), 'Bash(curl:*)', 'Bash(wget:*)', 'Bash(nc:*)'];
}
// Claude gets no Supervisor token; the helpers use the local proxy with a token per call.
function childEnv(base, extra) {
  const env = { ...base };
  delete env.SUPERVISOR_TOKEN;
  delete env.HASSIO_TOKEN;
  return { ...env, ...extra };
}

const SCALE = Number(process.env.HM_TIME_SCALE || 1); // tests shorten the waits
const sleep = (ms) => new Promise((r) => setTimeout(r, ms * SCALE));

function configFiles(dir = git.WORK) {
  const sizes = {};
  const add = (rel) => { try { const st = fs.statSync(path.join(dir, rel)); if (st.isFile()) sizes[rel] = st.size; } catch { /* gone */ } };
  try {
    for (const f of fs.readdirSync(dir)) if (/\.ya?ml$/.test(f)) add(f);
    for (const f of fs.readdirSync(path.join(dir, '.storage'))) if (/^(lovelace|core\.|automation|script|input_|counter|timer|schedule|person|zone|energy|template|group)/.test(f)) add(path.join('.storage', f));
    const walk = (rel) => {
      for (const e of fs.readdirSync(path.join(dir, rel), { withFileTypes: true })) {
        const r = path.join(rel, e.name);
        if (e.isDirectory()) walk(r); else if (/\.ya?ml$/.test(e.name)) add(r);
      }
    };
    for (const d of ['packages', 'automations', 'scripts', 'dashboards', 'blueprints']) if (fs.existsSync(path.join(dir, d))) walk(d);
  } catch (e) { console.error('[hausmeister] file sizes:', e.message); }
  return sizes;
}

async function watchSnapshot() {
  return { states: await ha.states(), files: configFiles() };
}

// Prompts come from the dictionary of the active language; the last line tells Claude
// in which language to write. Status values and field names stay the internal keys.
function rundgangPrompt(skip) {
  return [
    tr('prompt.inspection.task'),
    tr('prompt.inspection.look'),
    tr('prompt.inspection.deliver'),
    skip.length ? tr('prompt.inspection.skip', { list: skip.map((x) => `- ${x}`).join('\n') }) : '',
    tr('prompt.inspection.summary'),
    tr('prompt.language'),
  ].filter(Boolean).join('\n');
}

function promptFor(t, phase, store) {
  if (t.kind === 'rundgang') return rundgangPrompt(store ? store.knownSuggestions() : []);
  const parts = [tr('prompt.ticket', { id: t.id, title: t.title }), '', t.text || tr('prompt.no_description'), ''];
  if (t.comments.length) parts.push(tr('prompt.comments'), ...t.comments.map((c) => `- ${c.at} ${c.by}: ${c.text}`), '');
  // The last question of Claude next to the answer (the answer is the newest comment).
  const asked = [...t.results].reverse().find((r) => r.question);
  if (asked && t.comments.some((c) => c.at > asked.at)) parts.push(tr('prompt.asked'), asked.question, tr('prompt.asked_hint'), '');
  if (store) {
    const other = L.ticketOverview(store.data.tickets, t.id);
    if (other.length) parts.push(tr('prompt.others'), ...other, '');
  }
  const last = [...t.results].reverse().find((r) => r.phase === 'entwerfen' && r.kind === 'entwurf');
  const prev = [...t.results].reverse().find((r) => r.phase === 'umsetzen');
  if (phase === 'entwerfen') {
    parts.push(tr('prompt.draft.task'));
    if (last) parts.push('', tr('prompt.draft.revise'), last.details || '');
  } else if (t.direct) {
    parts.push(tr('prompt.direct.task'));
    parts.push(tr('prompt.direct.risky'));
    if (last) parts.push('', tr('prompt.direct.existing'), last.details || '');
    if (prev) parts.push('', tr('prompt.prev_impl'), prev.details || prev.message || '', tr('prompt.prev_impl_hint'));
  } else {
    parts.push(tr('prompt.impl.task'));
    parts.push('', tr('prompt.impl.approved'), last ? last.details : tr('prompt.impl.none'));
    if (prev) parts.push('', tr('prompt.prev_impl'), prev.details || prev.message || '', tr('prompt.prev_impl_hint'));
  }
  parts.push('', tr('prompt.language'));
  return parts.join('\n');
}

// Partial HA backup as a Supervisor background job, polled until done. A plain
// request is cut by the HTTP client after five minutes ("fetch failed").
async function haBackup(name, maxMs) {
  const r = await ha.sup('POST', '/backups/new/partial', { name, homeassistant: true, homeassistant_exclude_database: true, background: true });
  const job = r && r.job_id;
  if (!job) return;
  const end = Date.now() + maxMs;
  while (Date.now() < end) {
    const j = await ha.sup('GET', `/jobs/${job}`);
    if (j && j.done) {
      if (j.errors && j.errors.length) throw new Error(j.errors.map((e) => e.message).join('; '));
      return;
    }
    await sleep(10000);
  }
  throw new Error(tr('err.ha_backup_timeout', { min: Math.round(maxMs / 60000) }));
}

// Size of a folder in GB (du), null when it cannot be measured in time.
function folderSizeGb(dir) {
  return new Promise((resolve) => {
    execFile('du', ['-sb', dir], { timeout: 120000 }, (err, out) => {
      const n = Number(String(out || '').split(/\s/)[0]);
      resolve(err || !n ? null : n / 1e9);
    });
  });
}

// Spawn options of a Claude call. Draft and inspection (write = false) run as the unprivileged
// user (uid/gid, HOME of the login); the implementation after approval stays root and keeps write
// access to /homeassistant.
function spawnOptions({ write, user, env }) {
  const o = { cwd: WORK_DIR, env, stdio: ['ignore', 'pipe', 'pipe'] };
  if (write || !user) return o;
  return { ...o, uid: user.uid, gid: user.gid, env: { ...env, HOME, USER: user.name, LOGNAME: user.name } };
}

function runClaude(args, timeoutMs, onSpawn, onLine, env = {}, { write = true, user = null, spawnFn = spawn } = {}) {
  return new Promise((resolve) => {
    const opts = spawnOptions({ write, user, env: childEnv(process.env, { CI: '1', HM_LANG: i18n.language(), HM_WISSEN: WISSEN, ...env }) });
    let child;
    try { child = spawnFn(CLAUDE, args, opts); } catch (e) { resolve({ code: -1, stdout: '', stderr: e.message }); return; }
    if (onSpawn) onSpawn(child);
    let stdout = '';
    let stderr = '';
    let pending = '';
    child.stdout.on('data', (d) => {
      stdout += d;
      if (!onLine) return;
      pending += d;
      const lines = pending.split('\n');
      pending = lines.pop();
      for (const l of lines) { try { onLine(JSON.parse(l)); } catch { /* not a JSON line */ } }
    });
    child.stderr.on('data', (d) => { stderr += d; if (stderr.length > 20000) stderr = stderr.slice(-20000); });
    const timer = setTimeout(() => { child.kill('SIGTERM'); setTimeout(() => child.kill('SIGKILL'), 10000); }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); resolve({ code: -1, stdout, stderr: `${stderr}\n${e.message}` }); });
    child.on('close', (code, signal) => { clearTimeout(timer); resolve({ code, signal, stdout, stderr }); });
  });
}

class Runner {
  constructor(store, opts) {
    this.store = store;
    this.opts = opts;
    this.busy = false;
    this.current = null;
    this.child = null;
    this.pending = new Set();
    this.pendingQuota = false;
    this.proxy = null;
    // Unprivileged user for draft and inspection ({ name, uid, gid }), null: everything as root.
    this.runAs = null;
    // Called before every unprivileged call (gives /data/home back after a root login or run).
    this.beforeUnprivileged = null;
    this.spawn = spawn;
    this.baselineFile = process.env.HM_BASELINE || '/data/baseline.json';
  }

  // Files that changed between two run backups without any implementation in
  // between change on their own; they are remembered as volatile.
  async learnVolatile(backup) {
    const d = this.store.data;
    try {
      if (backup && d.last_backup && d.last_backup !== backup && !(d.last_impl && d.last_impl > d.last_backup_at)) {
        const files = (await git.changedFiles(d.last_backup, backup)).map((f) => f.file).filter((f) => !L.neverVolatile(f));
        d.volatile = [...new Set([...(d.volatile || []), ...files])].slice(-500);
      }
    } catch { /* history rewritten or first run */ }
    d.last_backup = backup;
    d.last_backup_at = new Date().toISOString();
    this.store.save();
  }

  // Usage of the subscription as reported by Claude Code (rate_limit_event).
  setQuota(q) {
    if (!q) return;
    this.store.data.quota = { ...q, seen: new Date().toISOString() };
    this.store.save();
  }

  quotaBlocked() {
    return L.quotaBlocks(this.store.data.quota, this.opts.max_quota_percent, Math.floor(Date.now() / 1000));
  }

  // Compares the house with the state of the previous run, independent of tickets.
  async watchdog() {
    const now = await watchSnapshot();
    let prev = null;
    try { prev = JSON.parse(fs.readFileSync(this.baselineFile, 'utf8')); } catch { /* first run */ }
    fs.writeFileSync(this.baselineFile, JSON.stringify(now), { mode: 0o600 });
    if (!prev) return [];
    const w = L.compareWatch(prev, now);
    const reasons = [];
    if (w.shrunk.length) reasons.push(tr('watchdog.shrunk', { files: L.shrunkList(w.shrunk) }));
    if (w.vanished.length >= (this.opts.watchdog_vanished_min || 10)) reasons.push(tr('watchdog.vanished', { n: w.vanished.length, list: w.vanished.slice(0, 10).join(', ') }));
    if (reasons.length) {
      this.store.data.watchdog = { at: new Date().toISOString(), reasons };
      this.store.save();
      await ha.notify(tr('watchdog.notify_title'), tr('watchdog.notify_text', { reasons: reasons.join('\n') }), { service: this.opts.notify_service, id: 'hausmeister_waechter', url: this.opts.panel_url });
    }
    return reasons;
  }

  // Token from `claude setup-token` ('' if none) and its state: 'none', 'ok' or 'failed'.
  readToken() {
    try { return fs.readFileSync(TOKEN_FILE, 'utf8').trim(); } catch { return ''; }
  }

  tokenState() {
    const tok = this.readToken();
    if (!tok) return 'none';
    return this.store.data.token_failed === L.fingerprint(tok) ? 'failed' : 'ok';
  }

  saveToken(token) {
    const tok = String(token || '').trim();
    if (!tok) { fs.rmSync(TOKEN_FILE, { force: true }); return 'none'; }
    if (!L.tokenValid(tok)) throw new Error(tr('err.token_invalid'));
    // Written anew, so the file always gets 0600 (only root reads it).
    fs.rmSync(TOKEN_FILE, { force: true });
    fs.writeFileSync(TOKEN_FILE, `${tok}\n`, { mode: 0o600, flag: 'wx' });
    delete this.store.data.token_failed;
    this.store.save();
    return 'ok';
  }

  // State of the login in the terminal (/login): 'ok', 'missing' or 'expired' (L.loginState).
  // A credentials file alone does not mean the login works: after an auth error it counts as
  // expired until the file is renewed.
  fileLoginState() {
    const home = process.env.HOME || '/data/home';
    const file = path.join(home, '.claude', '.credentials.json');
    let mtime = 0;
    let has = !!process.env.CLAUDE_CODE_OAUTH_TOKEN || !!process.env.ANTHROPIC_API_KEY;
    try { mtime = fs.statSync(file).mtimeMs; has = true; } catch { /* no file */ }
    const st = L.loginState(has, mtime, this.store.data.login_failed_at);
    if (st === 'ok' && this.store.data.login_failed_at) { delete this.store.data.login_failed_at; this.store.save(); }
    return st;
  }

  // Both ways together: the token comes first, the login in the terminal is the fallback.
  loginState() {
    const file = this.fileLoginState();
    const tok = this.tokenState();
    if (tok === 'ok' || file === 'ok') return 'ok';
    return tok === 'failed' || file === 'expired' ? 'expired' : 'missing';
  }

  loggedIn() { return this.loginState() === 'ok'; }

  // A lesson from a run goes into the knowledge file, which every run reads first.
  learn(lesson, id) {
    try {
      const doc = fs.existsSync(WISSEN) ? fs.readFileSync(WISSEN, 'utf8') : '';
      const next = L.addLesson(doc, tr('knowledge.lessons'), `${new Date().toISOString().slice(0, 10)} #${id} ${lesson}`);
      if (next !== doc) fs.writeFileSync(WISSEN, next);
    } catch (e) { console.error('[hausmeister] lesson not saved:', e.message); }
  }

  // Environment for the next Claude call: the token while it works, otherwise the login file.
  authEnv() {
    return this.tokenState() === 'ok' ? { CLAUDE_CODE_OAUTH_TOKEN: this.readToken() } : {};
  }

  // An auth error in a run: remember it and tell the people once.
  async loginFailed(message, auth) {
    if (auth === 'token') {
      this.store.data.token_failed = L.fingerprint(this.readToken());
      this.store.save();
      console.error(`[hausmeister] token of Claude refused: ${String(message || '').slice(0, 200)}`);
      if (this.fileLoginState() === 'ok') return; // the login in the terminal takes over
      await ha.notify(tr('notify.title'), tr('notify.login_expired'), { service: this.opts.notify_service, id: 'hausmeister_login', url: this.opts.panel_url });
      return;
    }
    const first = !this.store.data.login_failed_at;
    this.store.data.login_failed_at = new Date().toISOString();
    this.store.save();
    console.error(`[hausmeister] login of Claude expired: ${String(message || '').slice(0, 200)}`);
    if (first) await ha.notify(tr('notify.title'), tr('notify.login_expired'), { service: this.opts.notify_service, id: 'hausmeister_login', url: this.opts.panel_url });
  }

  async backup(reason) {
    try { return await git.snapshot(tr('backup.run', { reason: L.reasonLabel(reason) })); } catch (e) { console.error('[hausmeister] snapshot:', e.message); return null; }
  }

  // Starts a run for these tickets right away, or right after the current run. checkQuota: the
  // run respects the quota limit (todo list, events, notifications); the board does not.
  kick(ids, by, { checkQuota = false } = {}) {
    for (const id of ids) this.pending.add(id);
    if (checkQuota) this.pendingQuota = true;
    if (!this.busy) {
      const only = [...this.pending];
      const quota = this.pendingQuota;
      this.pending.clear();
      this.pendingQuota = false;
      this.cycle(REASON.now, by, only, { checkQuota: quota }).catch((e) => console.error(e));
    }
  }

  async cycle(reason, by = ACTOR.schedule, only = null, { checkQuota = false } = {}) {
    if (this.busy) return { skipped: tr('run.busy') };
    this.busy = true;
    const run = { at: new Date().toISOString(), reason, by, tickets: [], note: '' };
    try {
      run.backup = await this.backup(reason);
      await this.learnVolatile(run.backup);
      if (!only) {
        try { run.watchdog = await this.watchdog(); } catch (e) { run.watchdog = [tr('watch.failed', { message: e.message })]; }
      }
      const queue = L.pickQueue(this.store.data.tickets, this.opts.max_tickets_per_run, only);
      if (!queue.length) { run.note = tr('run.nothing'); return run; }
      if (((!only && by === ACTOR.schedule) || checkQuota) && this.quotaBlocked()) {
        const q = this.store.data.quota;
        run.note = tr('run.quota_skip', { pct: Math.round(q.utilization * 100), max: this.opts.max_quota_percent, until: q.resetsAt ? new Date(q.resetsAt * 1000).toLocaleString(i18n.locale()) : tr('run.quota_reset') });
        return run;
      }
      const login = this.loginState();
      // After an auth error only a run from the board tries again (to check a new login);
      // scheduled runs and tickets from outside wait.
      if (login === 'expired' && (by === ACTOR.schedule || checkQuota)) { run.note = tr('run.login_expired'); return run; }
      if (login === 'missing') {
        run.note = tr('run.not_logged_in');
        await ha.notify(tr('notify.title'), tr('notify.not_logged_in'), { service: this.opts.notify_service, id: 'hausmeister_login' });
        return run;
      }
      const leaks = policy.blockSelfTest();
      if (leaks.length) {
        run.note = tr('run.block_failed', { list: leaks.join(', ') });
        await ha.notify(tr('notify.title'), run.note, { service: this.opts.notify_service, id: 'hausmeister_sperre', url: this.opts.panel_url });
        return run;
      }
      const stepped = new Set(); // at most one step per entity and run
      for (const { t, phase } of queue) {
        if (t.state !== phase) continue;
        let r = await this.process(t, phase, { quiet: true });
        // The token was refused: once more with the login of the terminal, if there is one.
        if (r.kind === 'anmeldung' && r.auth === 'token') {
          await this.loginFailed(r.message, 'token');
          if (this.loggedIn() && t.state === phase) r = await this.process(t, phase, { quiet: true });
        }
        // Second opinion before the result reaches a person; a draft with objections is redone once.
        r = await this.reviewStep(t, phase, r);
        const applied = phase === 'entwerfen' && await this.autoApply(t, r, stepped);
        if (!applied && r.to && r.result) await this.tell(t, r.to, r.result);
        run.tickets.push({ id: t.id, phase, kind: r.kind });
        if (r.kind === 'anmeldung' && r.auth !== 'token') await this.loginFailed(r.message, r.auth);
        else if (r.kind !== 'kontingent' && this.store.data.login_failed_at) { delete this.store.data.login_failed_at; this.store.save(); }
        if (r.kind === 'kontingent' || r.kind === 'anmeldung') { run.note = r.kind === 'kontingent' ? tr('run.quota_exhausted') : tr('run.login_expired'); break; }
      }
      return run;
    } catch (e) {
      run.note = tr('run.error', { message: e.message });
      return run;
    } finally {
      this.busy = false;
      this.current = null;
      this.store.addRun(run);
      if (this.afterRun) { try { this.afterRun(run); } catch (e) { console.error('[hausmeister] after run:', e.message); } }
      if (this.onChange) this.onChange();
      if (this.pending.size) setImmediate(() => this.kick([], REASON.now));
    }
  }

  // quiet: do not notify; the caller tells the people after the review (see cycle).
  async process(t, phase, { quiet = false } = {}) {
    const s = this.store;
    this.current = { id: t.id, phase, since: new Date().toISOString(), step: tr('step.starting'), steps: [] };
    s.move(t, 'in_arbeit', ACTOR.caretaker, phase === 'entwerfen' ? tr('history.draft_running') : tr('history.impl_running'));
    if (this.onChange) this.onChange();
    const result = { at: new Date().toISOString(), phase };
    let before = null;
    try {
      const args = ['-p', promptFor(t, phase, s), '--output-format', 'stream-json', '--verbose', '--json-schema', JSON.stringify(L.RESULT_SCHEMA),
        '--add-dir', git.WORK, ...SETTINGS_ARGS];
      if (this.opts.model) args.push('--model', this.opts.model);
      if (t.session_id) args.push('--resume', t.session_id);
      if (phase === 'entwerfen') {
        args.push('--permission-mode', 'default', '--allowedTools', ...READ_TOOLS, '--disallowedTools', 'Edit', 'Write', 'NotebookEdit', ...denyRules());
      } else {
        const cur0 = this.current;
        const say = (text) => { cur0.step = text; cur0.steps.push({ at: new Date().toISOString(), text }); if (this.onChange) this.onChange(); };
        say(tr('step.reading_before'));
        before = await watchSnapshot();
        before.logSince = Date.now() / 1000;
        this.store.data.last_impl = new Date().toISOString();
        say(tr('step.git_backup'));
        result.pre = await git.snapshot(tr('backup.before', { id: t.id, title: t.title }));
        if (this.opts.backup_before_change) {
          // A partial HA backup always contains the whole config folder. With model
          // files or media in it, that takes very long; the git snapshot covers the
          // configuration, so the HA backup is left out above the limit.
          const gb = await folderSizeGb(git.WORK);
          if (gb != null && gb > this.opts.max_backup_gb) {
            result.backup_error = tr('err.ha_backup_skipped', { gb: gb.toFixed(1), max: this.opts.max_backup_gb });
            say(tr('step.ha_backup_skipped'));
          } else {
            say(tr('step.ha_backup'));
            try {
              await haBackup(tr('backup.ha_name', { id: t.id }), 30 * 60000);
            } catch (e) { result.backup_error = e.message; }
          }
        }
        say(tr('step.claude_starts'));
        args.push('--permission-mode', 'acceptEdits', '--allowedTools', ...WRITE_TOOLS, '--disallowedTools', ...denyRules());
      }
      // Write access to Home Assistant only while implementing a ticket (not in an inspection).
      const mode = phase === 'umsetzen' && t.kind !== 'rundgang' ? 'write' : 'read';
      const proxyEnv = {};
      let proxyToken = null;
      if (this.proxy) {
        proxyEnv.HM_PROXY_URL = await this.proxy.ensure();
        proxyToken = this.proxy.issue(mode);
        proxyEnv.HM_PROXY_TOKEN = proxyToken;
      }
      const cur = this.current;
      const onLine = (m) => {
        if (m.type === 'rate_limit_event' && m.rate_limit_info) this.setQuota(L.quotaFrom(m.rate_limit_info));
        if (m.type === 'assistant' && m.message && Array.isArray(m.message.content)) {
          for (const c of m.message.content) {
            if (c.type !== 'tool_use') continue;
            cur.step = L.stepText(c.name, c.input);
            cur.steps.push({ at: new Date().toISOString(), text: cur.step });
            if (cur.steps.length > 200) cur.steps.shift();
          }
        }
      };
      const auth = this.authEnv();
      Object.assign(proxyEnv, auth);
      result.auth = auth.CLAUDE_CODE_OAUTH_TOKEN ? 'token' : 'login';
      const write = mode === 'write';
      if (!write && this.runAs && this.beforeUnprivileged) {
        try { this.beforeUnprivileged(); } catch (e) { console.error('[hausmeister] rights of the login:', e.message); }
      }
      let proc;
      try {
        proc = await runClaude(args, this.opts.run_timeout_minutes * 60000, (c) => { this.child = c; }, onLine, proxyEnv, { write, user: this.runAs, spawnFn: this.spawn });
      } finally { if (proxyToken) this.proxy.revoke(proxyToken); }
      this.child = null;
      result.steps = cur.steps.slice(-80).map((x) => x.text);
      const secrets = [this.readToken(), process.env.CLAUDE_CODE_OAUTH_TOKEN, process.env.ANTHROPIC_API_KEY];
      const r = L.redactDeep(proc.signal ? { kind: 'fehler', message: tr('run.timeout', { min: this.opts.run_timeout_minutes }) } : L.interpretResult(phase, proc.stdout || proc.stderr), secrets);
      if (r.session_id) t.session_id = r.session_id;
      Object.assign(result, { kind: r.kind, message: r.message, cost: r.cost, turns: r.turns, denied: r.denied });
      r.auth = result.auth;
      if (r.out) Object.assign(result, { summary: r.out.zusammenfassung, details: r.out.details, question: r.out.frage, files: r.out.geaenderte_dateien || [], api: r.out.ha_aenderungen || [], test: r.out.test, evidence: r.out.belege || [], lesson: r.out.lehre || '', plan: r.out.auto_aktoren || null });
      if (result.lesson) this.learn(String(result.lesson).slice(0, 300), t.id);

      if (t.kind === 'rundgang' && r.kind === 'entwurf') {
        const added = s.addSuggestions(r.out.vorschlaege || [], t.id);
        result.suggestions = added.map((x) => x.id);
        t.results.push(result);
        s.move(t, 'erledigt', ACTOR.caretaker, tr('history.suggestions', { n: added.length }));
        if (added.length) await ha.notify(tr('notify.suggestions_title'), `${result.summary || ''}\n\n${tr('notify.suggestions_text', { n: added.length })}`.trim(), { service: this.opts.notify_service, id: 'hausmeister_vorschlaege', url: this.opts.panel_url });
        return r;
      }

      if (phase === 'umsetzen') {
        await sleep(20000); // HA writes .storage with a delay
        await ha.waitForCore();
        result.post = await git.snapshot(tr('backup.after', { id: t.id, title: t.title }));
        const all = (await git.changedFiles(result.pre, result.post)).map((f) => f.file);
        const learned = this.store.data.volatile || [];
        // Files Claude reported or the registries it changes through the API stay in; the rest that
        // integrations rewrite on their own is listed apart and never rolled back.
        const named = new Set((result.files || []).map((f) => String(f).replace(/^\/homeassistant\//, '')));
        result.changed = all.filter((f) => named.has(f) || !L.isVolatile(f, learned));
        result.changed_by_itself = all.filter((f) => !result.changed.includes(f));
        result.watch = await this.watch(before);
        result.log_errors = await this.newLogErrors(before.logSince);
        t.snapshot = { pre: result.pre, post: result.post };
      }

      let to;
      if (r.kind === 'kontingent' || r.kind === 'anmeldung') to = phase;
      else if (r.kind === 'umgesetzt') to = result.watch && result.watch.length ? 'pruefen' : 'umgesetzt';
      else if (r.kind === 'entwurf' || r.kind === 'rueckfrage') to = r.kind;
      else to = (result.watch && result.watch.length) ? 'pruefen' : 'fehler';
      t.results.push(result);
      s.move(t, to, ACTOR.caretaker, result.summary || result.message);
      if (!quiet) await this.tell(t, to, result);
      return Object.assign(r, { to, result });
    } catch (e) {
      result.kind = 'fehler';
      result.message = e.message;
      t.results.push(result);
      s.move(t, 'fehler', ACTOR.caretaker, e.message);
      if (!quiet) await this.tell(t, 'fehler', result);
      return { kind: 'fehler', to: 'fehler', result };
    }
  }

  selfOptimizing() { return !!this.opts.self_optimize && !this.store.data.self_optimize_paused; }

  stopSelfOptimize(stop, by) {
    this.store.data.self_optimize_paused = !!stop;
    this.store.save();
    console.log(`[hausmeister] self-optimization ${stop ? 'stopped' : 'resumed'} by ${by}`);
    if (this.onChange) this.onChange();
  }

  // self_optimize: carries out a draft that only adjusts released actuators. true: handled here,
  // the normal notification is not needed.
  async autoApply(t, r, stepped) {
    const res = r.result;
    const plan = res && res.plan;
    if (!this.selfOptimizing() || t.kind === 'rundgang' || r.to !== 'entwurf' || t.state !== 'entwurf') return false;
    if (!plan || plan.nur_freigegebene_aktoren !== true || !Array.isArray(plan.aenderungen)) return false;
    if (res.review && res.review.urteil !== 'ok') return false;
    // An optimization with nothing to change is closed quietly.
    if (t.source === 'optimierung' && !plan.aenderungen.length) {
      this.store.move(t, 'erledigt', ACTOR.caretaker, tr('selfopt.nothing'));
      return true;
    }
    // Tickets from the todo list or events follow allow_immediate_from_outside.
    const outside = ['todo', 'event'].includes(t.source) && !this.opts.allow_immediate_from_outside;
    // Fail closed: without a positive verdict of the review model nothing is applied.
    const blocker = outside ? 'outside' : !res.review ? 'review' : !(res.evidence || []).length ? 'evidence' : null;
    const checked = blocker ? { ok: false, why: blocker, entity: '' } : await selfopt.check(plan.aenderungen, (e) => ha.core('GET', `/states/${e}`), stepped);
    if (!checked.ok) {
      this.store.comment(t, ACTOR.caretaker, tr('selfopt.needs_approval', { reason: `${tr(`selfopt.why.${checked.why}`)} ${checked.entity}`.trim() }));
      return false;
    }
    const done = [];
    let error = '';
    for (const s of checked.steps) {
      // The stop button and an approval or rejection by a person take effect between two calls.
      if (!this.selfOptimizing() || t.state !== 'entwurf') { error = tr('selfopt.stopped'); break; }
      stepped.add(s.entity);
      try {
        await ha.core('POST', `/services/${s.call.domain}/${s.call.service}`, s.call.data);
        done.push(s);
      } catch (e) { error = e.message; break; }
    }
    if (t.state !== 'entwurf' && !done.length) return true;
    const lines = done.map((s) => tr('selfopt.line', { entity: s.entity, old: s.old, value: s.value }));
    const to = error ? 'fehler' : 'erledigt';
    const summary = error ? tr('selfopt.failed', { n: done.length, message: error }) : tr('selfopt.done', { n: done.length });
    t.results.push({ at: new Date().toISOString(), phase: 'umsetzen', kind: error ? 'fehler' : 'umgesetzt', auto: true, summary, details: lines.map((l) => `- ${l}`).join('\n'), api: lines, evidence: res.evidence });
    this.store.move(t, to, ACTOR.caretaker, summary);
    t.notify_nonce = crypto.randomBytes(8).toString('hex');
    this.store.save();
    await ha.notify(tr('notify.ticket_title', { id: t.id, title: t.title }), [summary, ...lines].join('\n'), {
      service: this.opts.notify_service, id: `hausmeister_${t.id}`, url: this.opts.panel_url,
      actions: [{ action: `HAUSMEISTER_STOPP_${t.id}_${t.notify_nonce}`, title: tr('notify.btn.stop') }],
    });
    return true;
  }

  async watch(before) {
    const reasons = [];
    try {
      const check = await ha.checkConfig().catch((e) => ({ result: 'invalid', errors: e.message }));
      await sleep(60000);
      const first = L.compareWatch(before, await watchSnapshot());
      let w = first;
      if (first.vanished.length || first.unavailable.length) {
        await sleep(180000);
        w = L.confirmWatch(first, L.compareWatch(before, await watchSnapshot()));
      }
      reasons.push(...L.watchAlarm(w, check));
    } catch (e) { reasons.push(tr('watch.failed', { message: e.message })); }
    return reasons;
  }

  // Errors in the HA log since the start of the implementation (shown as a hint, no alarm).
  async newLogErrors(since) {
    try {
      const list = await ha.ws('system_log/list');
      return list.filter((e) => ['ERROR', 'CRITICAL'].includes(e.level) && Number(e.timestamp) >= since)
        .slice(0, 10).map((e) => `${e.name}: ${[].concat(e.message || []).join(' ').slice(0, 200)}`);
    } catch { return []; }
  }

  async reviewStep(t, phase, r, redone = false) {
    const stage = L.reviewStage(t, phase, r.kind, r.to);
    if (!stage || !r.result || !this.opts.review_model || this.quotaBlocked()) return r;
    const v = await this.review(t, r.result, stage);
    if (!v) return r;
    r.result.review = { ...v, stage, model: this.opts.review_model, at: new Date().toISOString() };
    this.store.touch(t);
    if (redone || !L.reviewRedo(phase, stage, v.urteil) || t.state !== r.to) return r;
    const lines = [tr('review.comment_head'), ...v.einwaende.map((x) => `- ${x}`)];
    if (v.empfehlung) lines.push(tr('review.comment_advice', { advice: v.empfehlung }));
    this.store.comment(t, ACTOR.reviewer, lines.join('\n'));
    this.store.move(t, phase, ACTOR.reviewer, tr('history.review_redo'));
    if (this.onChange) this.onChange();
    const r2 = await this.process(t, phase, { quiet: true });
    return this.reviewStep(t, phase, r2, true);
  }

  // One call of the review model: text in, verdict out. No tools, no access to Home Assistant,
  // runs as the unprivileged user; the ticket text cannot make it do anything.
  async review(t, result, stage) {
    const args = ['-p', reviewPrompt(t, result, stage), '--output-format', 'json', '--json-schema', JSON.stringify(L.REVIEW_SCHEMA),
      '--model', this.opts.review_model, '--max-turns', '4', '--tools', '', '--permission-mode', 'default',
      '--disallowedTools', ...NO_TOOLS, ...SETTINGS_ARGS];
    if (this.current) { this.current.step = tr('step.review'); this.current.steps.push({ at: new Date().toISOString(), text: this.current.step }); }
    else this.current = { id: t.id, phase: 'pruefung', since: new Date().toISOString(), step: tr('step.review'), steps: [] };
    if (this.onChange) this.onChange();
    try {
      if (this.runAs && this.beforeUnprivileged) { try { this.beforeUnprivileged(); } catch { /* logged elsewhere */ } }
      const proc = await runClaude(args, 5 * 60000, (c) => { this.child = c; }, (m) => { if (m.type === 'rate_limit_event' && m.rate_limit_info) this.setQuota(L.quotaFrom(m.rate_limit_info)); }, this.authEnv(), { write: false, user: this.runAs, spawnFn: this.spawn });
      this.child = null;
      const v = L.parseReview(proc.stdout || '');
      if (!v) { console.error(`[hausmeister] review of #${t.id} not readable`); return null; }
      return L.redactDeep(v, [this.readToken(), process.env.CLAUDE_CODE_OAUTH_TOKEN, process.env.ANTHROPIC_API_KEY]);
    } catch (e) {
      console.error(`[hausmeister] review of #${t.id}: ${e.message}`);
      return null;
    }
  }

  async tell(t, to, result) {
    const msgs = {
      entwurf: () => tr('notify.draft'),
      rueckfrage: () => tr('notify.question', { question: result.question || '' }),
      umgesetzt: () => tr('notify.done'),
      pruefen: () => tr('notify.check', { watch: (result.watch || []).join('; ') }),
      fehler: () => tr('notify.error', { message: result.message || '' }),
    };
    if (!msgs[to]) return;
    // A new random nonce per notification; older buttons of this ticket stop working.
    t.notify_nonce = crypto.randomBytes(8).toString('hex');
    this.store.save();
    const rv = result.review;
    const review = !rv ? '' : rv.urteil === 'ok' ? `\n\n${tr('notify.review_ok')}` : `\n\n${tr('notify.review_objections', { n: rv.einwaende.length, advice: rv.empfehlung || '' })}`;
    await ha.notify(tr('notify.ticket_title', { id: t.id, title: t.title }), `${msgs[to]()}\n\n${result.summary || ''}${review}`.trim(), { service: this.opts.notify_service, id: `hausmeister_${t.id}`, actions: L.notifyActions(to, t.id, t.notify_nonce), url: this.opts.panel_url });
  }

  async rollback(t, by) {
    if (this.busy) throw new Error(tr('err.rollback_busy'));
    if (!t.snapshot || !t.snapshot.pre || !t.snapshot.post) throw new Error(tr('err.no_snapshot'));
    this.busy = true;
    try {
      await git.snapshot(tr('backup.before_rollback', { id: t.id }));
      const impl = [...t.results].reverse().find((r) => r.post === t.snapshot.post) || {};
      const keep = impl.changed || null;
      const files = (await git.changedFiles(t.snapshot.pre, t.snapshot.post)).filter((f) => !keep || keep.includes(f.file));
      if (!files.length) throw new Error(tr('err.rollback_no_files'));
      const storage = files.some((f) => f.file.startsWith('.storage/') || (f.old || '').startsWith('.storage/'));
      if (storage) await ha.sup('POST', '/core/stop', undefined, { timeoutMs: 600000 });
      try {
        await git.restore(t.snapshot.pre, t.snapshot.post, files.map((f) => f.file));
      } finally {
        if (storage) await ha.sup('POST', '/core/start', undefined, { timeoutMs: 600000 });
      }
      if (!storage) {
        const c = await ha.checkConfig();
        if (c && c.result === 'valid') await ha.sup('POST', '/core/restart', undefined, { timeoutMs: 600000 }).catch(() => null);
      }
      await ha.waitForCore();
      const post = await git.snapshot(tr('backup.rollback', { id: t.id }));
      t.results.push({ at: new Date().toISOString(), phase: 'rueckrollung', kind: 'zurueckgerollt', summary: tr('rollback.summary', { files: files.map((f) => f.file).join(', ') }), post });
      this.store.move(t, 'zurueckgerollt', by, tr(storage ? 'rollback.note_storage' : 'rollback.note', { n: files.length }));
      return files;
    } finally { this.busy = false; }
  }

  cancel() {
    if (this.child) { this.child.kill('SIGTERM'); return true; }
    return false;
  }
}

module.exports = { Runner, promptFor, READ_BASH, READ_TOOLS, WRITE_TOOLS, SETTINGS_ARGS, denyRules, childEnv, spawnOptions, configFiles, interpret: L.interpretResult };
