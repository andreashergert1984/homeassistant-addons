'use strict';
// Security rules shared by the server, the local Home Assistant proxy and the helpers for Claude.
// Pure functions without I/O, covered by test/security.test.js.

// ---- network: the board only answers the ingress gateway of the Supervisor ----------------
const INGRESS_IP = '172.30.32.2';
function ingressAllowed(addr) {
  const a = String(addr || '').replace(/^::ffff:/i, '');
  return a === INGRESS_IP || a === '::1' || /^127\.\d+\.\d+\.\d+$/.test(a);
}

// ---- read-only WebSocket commands (exact names) ---------------------------------------------
const READ_WS = new Set([
  'get_states', 'get_config', 'get_services', 'get_panels',
  'lovelace/config', 'lovelace/resources', 'lovelace/dashboards/list',
  'search/related', 'history/history_during_period', 'logbook/get_events',
  'recorder/statistics_during_period', 'recorder/list_statistic_ids', 'recorder/get_statistics_metadata',
  'energy/get_prefs', 'manifest/list', 'manifest/get', 'config_entries/get', 'auth/current_user', 'todo/item/list',
  'config/entity_registry/list', 'config/entity_registry/get', 'config/device_registry/list', 'config/device_registry/get',
  'config/area_registry/list', 'config/floor_registry/list', 'config/label_registry/list', 'config/category_registry/list',
  'system_health/info', 'repairs/list_issues', 'system_log/list', 'trace/list', 'trace/get', 'blueprint/list',
  'person/list', 'zone/list', 'tag/list', 'schedule/list', 'counter/list', 'timer/list', 'input_boolean/list',
  'input_number/list', 'input_select/list', 'input_text/list', 'input_datetime/list', 'input_button/list',
  'assist_pipeline/pipeline/list',
  // the store (HACS is called marketplace here): drafts must see what is installed
  'marketplace/info', 'marketplace/repositories/list', 'marketplace/repository/info', 'marketplace/repository/releases',
]);
const readWsAllowed = (type) => READ_WS.has(String(type || ''));

// ---- write mode: what stays closed even during an implementation ----------------------------
const OUR_EVENTS = ['hausmeister_neues_ticket', 'mobile_app_notification_action'];
// Services that open the house or switch off its protection. They stay closed in every phase,
// whatever a ticket or a web page says; the option blocked_services adds more ("domain.service"
// or "domain.*"). Checked before every run by blockSelfTest().
const BLOCKED_DEFAULT = ['lock.unlock', 'lock.open', 'alarm_control_panel.*'];
let blocked = BLOCKED_DEFAULT.slice();
const BLOCK_RE = /^[a-z0-9_]+\.([a-z0-9_]+|\*)$/;
function setBlocked(extra) {
  const add = (Array.isArray(extra) ? extra : []).map((x) => String(x || '').trim().toLowerCase()).filter((x) => BLOCK_RE.test(x));
  blocked = [...new Set([...BLOCKED_DEFAULT, ...add])];
  return blocked.slice();
}
const blockedList = () => blocked.slice();
function isBlocked(d, s) {
  return blocked.some((b) => { const [bd, bs] = b.split('.'); return bd === d && (bs === '*' || bs === s); });
}
// ---- actuators: closed during an implementation unless the option actuators_allowed frees them --
const ACTUATOR_DOMAINS = ['light', 'switch', 'climate', 'cover', 'fan', 'valve', 'water_heater', 'number', 'select', 'humidifier',
  'vacuum', 'lawn_mower', 'siren', 'media_player', 'button'];
const RANGE_DOMAINS = ['number', 'input_number', 'climate', 'water_heater'];
const GENERIC_SERVICES = ['turn_on', 'turn_off', 'toggle']; // of the domain homeassistant: any entity
const GENERIC_SAFE = ['input_boolean', 'automation']; // switchable through homeassistant.* without release
const TEMPERATURE_KEYS = ['temperature', 'target_temp_low', 'target_temp_high'];
// "pattern [min..max] [step n] [approval]"; step and approval only matter for self_optimize.
const ENTRY_RE = /^([a-z_]+)\.([a-z0-9_*]+)(?:\s+(-?\d+(?:\.\d+)?)\s*\.\.\s*(-?\d+(?:\.\d+)?))?(?:\s+step\s+(\d+(?:\.\d+)?))?(\s+approval)?$/;
let actuators = [];
// Returns the entries that were ignored.
function setActuators(list) {
  actuators = [];
  const invalid = [];
  for (const raw of Array.isArray(list) ? list : []) {
    const m = ENTRY_RE.exec(String(raw || '').trim().toLowerCase());
    const domainOk = m && (ACTUATOR_DOMAINS.includes(m[1]) || m[1] === 'input_number');
    const ranged = m && m[3] !== undefined;
    const step = m && m[5] !== undefined ? Number(m[5]) : null;
    if (!domainOk || ((ranged || step !== null) && !RANGE_DOMAINS.includes(m[1])) || (ranged && Number(m[3]) > Number(m[4])) || step === 0) { invalid.push(String(raw)); continue; }
    const pattern = `${m[1]}.${m[2]}`;
    actuators.push({
      pattern,
      re: new RegExp(`^${pattern.replace('.', '\\.').replace(/\*/g, '[a-z0-9_]*')}$`),
      min: ranged ? Number(m[3]) : null,
      max: ranged ? Number(m[4]) : null,
      step,
      approval: !!m[6],
    });
  }
  return invalid;
}
const actuatorList = () => actuators.map((a) => [a.pattern, a.min === null ? '' : `${a.min}..${a.max}`, a.step === null ? '' : `step ${a.step}`,
  a.approval ? 'approval' : ''].filter(Boolean).join(' '));

// A service call against the released actuators. data: service data (REST body), target: WebSocket target.
function actuatorDenied(domain, service, data, target) {
  const d = String(domain || '').toLowerCase();
  const s = String(service || '').toLowerCase();
  if (d === 'scene' && (s === 'apply' || s === 'create')) return true; // sets any entity to any state
  const generic = d === 'homeassistant' && GENERIC_SERVICES.includes(s);
  const helper = d === 'input_number' && ['set_value', 'increment', 'decrement'].includes(s);
  if (s === 'reload' || !(generic || helper || ACTUATOR_DOMAINS.includes(d))) return false;
  const sources = [data, target].filter((x) => x !== undefined && x !== null);
  if (sources.some((x) => typeof x !== 'object' || Array.isArray(x))) return true;
  const ids = [];
  for (const src of sources) {
    if (['area_id', 'device_id', 'label_id', 'floor_id'].some((k) => k in src)) return true;
    if (!('entity_id' in src)) continue;
    for (const v of [].concat(src.entity_id)) {
      if (typeof v !== 'string') return true;
      ids.push(...v.split(',').map((x) => x.trim().toLowerCase()));
    }
  }
  if (!ids.length) return true;
  return ids.some((id) => {
    if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(id)) return true; // "all", "none", registry ids
    const own = id.split('.')[0];
    // homeassistant.turn_* must not get around a block of the entity's own domain.
    if (generic && blocked.some((b) => b.startsWith(`${own}.`))) return true;
    if (generic && GENERIC_SAFE.includes(own)) return false;
    if (!generic && own !== d) return true;
    const hits = actuators.filter((a) => a.re.test(id));
    // input_number is a helper: free as before, only a released range limits it.
    if (!hits.length) return !helper;
    const ranged = hits.filter((a) => a.min !== null);
    if (!ranged.length) return false;
    let values = [];
    if (s === 'set_value') values = [sources[0].value];
    else if (s === 'set_temperature') values = TEMPERATURE_KEYS.filter((k) => k in sources[0]).map((k) => sources[0][k]);
    else return helper; // increment/decrement would leave the range unchecked
    return values.some((v) => {
      const n = typeof v === 'number' || (typeof v === 'string' && v.trim()) ? Number(v) : NaN;
      return !Number.isFinite(n) || ranged.some((a) => n < a.min || n > a.max);
    });
  });
}

const released = (id) => actuators.some((a) => a.re.test(id));
// What self_optimize may do with an entity. approval: any matching entry asks for it. maxStep: the
// smallest step, only if one matching entry has both a range and a step (else null).
function autoLimits(id) {
  const hits = actuators.filter((a) => a.re.test(id));
  const complete = hits.some((a) => a.min !== null && a.step !== null);
  return { approval: hits.some((a) => a.approval), maxStep: complete ? Math.min(...hits.filter((a) => a.step !== null).map((a) => a.step)) : null };
}

function serviceDenied(domain, service) {
  const d = String(domain || '').toLowerCase();
  const s = String(service || '').toLowerCase();
  return d === 'hassio' || d === 'shell_command' || (d === 'homeassistant' && s === 'stop') || isBlocked(d, s);
}
// Returns the entries of the block list that the write rules would let through (REST or
// WebSocket). Empty: the block list holds. A run does not start otherwise.
function blockSelfTest() {
  const bad = [];
  for (const b of [...blocked, 'hassio.addon_stop', 'shell_command.x']) {
    const [d, s0] = b.split('.');
    const s = s0 === '*' ? 'any_service' : s0;
    const rest = restAllowed('write', 'POST', `/services/${d}/${s}`);
    const ws = !wsWriteDenied('call_service', { domain: d, service: s });
    const wsUpper = !wsWriteDenied('call_service', { domain: d.toUpperCase(), service: s.toUpperCase() });
    if (rest || ws || wsUpper) bad.push(b);
  }
  // Actuator calls without a concrete entity must never pass.
  for (const d of [...ACTUATOR_DOMAINS, 'homeassistant']) {
    for (const data of [{}, { entity_id: 'all' }, { area_id: 'x' }]) {
      if (restAllowed('write', 'POST', `/services/${d}/turn_on`, JSON.stringify(data)) || !wsWriteDenied('call_service', { domain: d, service: 'turn_on', service_data: data })) { bad.push(`actuators:${d}`); break; }
    }
  }
  if (restAllowed('write', 'POST', '/conversation/process') || !wsWriteDenied('conversation/process', {})) bad.push('conversation');
  return bad;
}
function wsWriteDenied(type, payload = {}) {
  const t = String(type || '');
  if (/^(config\/auth|auth\/|supervisor\/|hassio\/|application_credentials\/)/.test(t)) return true;
  if (t === 'execute_script') return true;
  // Assist could open a lock by voice command and bypass the block list.
  if (/^(conversation\/|assist_pipeline\/run|intent\/)/.test(t)) return true;
  if (t === 'call_service') {
    return serviceDenied(payload.domain, payload.service) || actuatorDenied(payload.domain, payload.service, payload.service_data, payload.target);
  }
  if (t === 'fire_event') return OUR_EVENTS.includes(String(payload.event_type || ''));
  return false;
}

// Path below /core/api: plain, no traversal, no encoded dots or slashes. Returns the
// part after /core/api ("/states") or null.
function corePath(rawUrl) {
  const p = String(rawUrl || '').split('?')[0];
  if (!/^\/core\/api(\/|$)/.test(p)) return null;
  if (/%2e|%2f|%5c|\\|\/\/|(^|\/)\.\.?(\/|$)/i.test(p)) return null;
  let decoded;
  try { decoded = decodeURIComponent(p); } catch { return null; }
  if (decoded !== p && /(^|\/)\.\.?(\/|$)|\\/.test(decoded)) return null;
  return p.slice('/core/api'.length) || '/';
}

// Decision of the proxy for a REST call. mode: 'read' or 'write'.
function restAllowed(mode, method, sub, bodyText) {
  const m = String(method || '').toUpperCase();
  const s = String(sub || '').toLowerCase();
  if (mode === 'read') return m === 'GET' || (m === 'POST' && (s === '/template' || s === '/config/core/check_config'));
  if (mode !== 'write') return false;
  // Home Assistant decodes the path: an encoded name would slip past the rules below.
  if (m !== 'GET' && s.includes('%')) return false;
  if (/^\/hassio/.test(s)) return false;
  if (/^\/(conversation|intent)\//.test(s)) return false;
  const svc = /^\/services\/([^/]+)\/([^/]+)$/.exec(s);
  if (svc) {
    if (serviceDenied(svc[1], svc[2])) return false;
    let data;
    try { data = bodyText ? JSON.parse(bodyText) : {}; } catch { return false; }
    if (actuatorDenied(svc[1], svc[2], data, data && data.target)) return false;
  }
  const ev = /^\/events\/([^/]+)$/.exec(s);
  if (ev && OUR_EVENTS.includes(ev[1])) return false;
  return true;
}

// ---- cfg-git: read-only git with strict arguments --------------------------------------------
const CFG_GIT_SUBS = ['log', 'diff', 'show', 'status', 'ls-files', 'blame'];
// Long options that write files, run programs, read outside the snapshots or change the repository.
// Git accepts unique abbreviations ("--out=x"), so any prefix of these is refused as well.
const CFG_GIT_DENY_LONG = ['output', 'output-directory', 'ext-diff', 'textconv', 'exec-path', 'git-dir', 'work-tree',
  'config', 'config-env', 'no-index', 'open-files-in-pager', 'upload-pack', 'contents', 'namespace', 'super-prefix'];
// Short options that are refused (-o file, -O orderfile, -c).
const CFG_GIT_DENY_SHORT = new Set(['o', 'O', 'c']);
// Short options whose value follows directly ("-n5", "-Sfoo"): the rest of the cluster is a value.
const CFG_GIT_SHORT_VALUE = new Set(['n', 'S', 'G', 'L', 'M', 'C', 'B', 'l', 'U', 'X']);
// Files that stay closed for Claude, also through the snapshots.
// Credential stores of integrations (.storage/application_credentials and other *credential* files)
// count as secrets too (0.8.3).
const SECRET_PATHS = /(^|[/:])(secrets\.yaml|\.storage\/auth[^/]*|\.storage\/core\.config_entries|\.storage\/[^/]*credential[^/]*)$/;
const WITH_NO_EXT = ['log', 'diff', 'show', 'blame'];

// Pathspecs that keep secrets out of every diff, patch, listing and log, also when no path is given.
const CFG_GIT_EXCLUDES = [':(top,exclude,glob)**/secrets.yaml', ':(top,exclude,glob).storage/auth*', ':(top,exclude).storage/core.config_entries',
  ':(top,exclude,glob).storage/*credential*'];
const WITH_EXCLUDES = ['log', 'diff', 'show', 'ls-files'];
// Options that take the next argument as their value ("-n 5", "--author x"); needed to tell
// revisions and paths apart before "--".
const CFG_GIT_LONG_VALUE = ['author', 'committer', 'grep', 'since', 'until', 'after', 'before', 'max-count', 'skip', 'min-parents', 'max-parents',
  'diff-filter', 'format', 'date', 'encoding', 'exclude', 'decorate-refs', 'decorate-refs-exclude', 'ignore-matching-lines', 'rotate-to', 'skip-to'];
const CFG_GIT_SHORT_NEXT = new Set(['n', 'S', 'G', 'L', 'I']);

// Returns { ok: true, args } with the arguments for git after the subcommand, or { ok: false, reason }.
// isRev(arg) tells whether a positional argument before "--" is a revision (the caller asks git);
// everything else is a path and moves behind "--", followed by CFG_GIT_EXCLUDES.
function cfgGitArgs(argv, isRev = () => true) {
  const [sub, ...rest] = argv;
  if (!CFG_GIT_SUBS.includes(sub)) return { ok: false, reason: 'sub' };
  let paths = false;
  let value = false;
  const head = [];
  const pathArgs = [];
  for (const a of rest) {
    const s = String(a);
    if (SECRET_PATHS.test(s)) return { ok: false, reason: 'secret', arg: s };
    if (paths) { pathArgs.push(s); continue; }
    // A value that looks like an option is checked like one (refusing too much rather than too little).
    if (value) { value = false; if (!s.startsWith('-')) { head.push(s); continue; } }
    if (s === '--') { paths = true; continue; }
    if (s === '-' || !s.startsWith('-')) {
      if (sub === 'ls-files' || (WITH_EXCLUDES.includes(sub) && !isRev(s))) pathArgs.push(s); else head.push(s);
      continue;
    }
    head.push(s);
    if (s.startsWith('--')) {
      const name = s.slice(2).split('=')[0].toLowerCase();
      if (!name) return { ok: false, reason: 'option', arg: s };
      // Negations (--no-ext-diff) only turn things off, except --no-index (files outside the snapshots).
      const deny = name.startsWith('no-') ? ['no-index'] : CFG_GIT_DENY_LONG;
      if (deny.some((d) => d.startsWith(name) || name.startsWith(d))) return { ok: false, reason: 'option', arg: s };
      if (!s.includes('=') && CFG_GIT_LONG_VALUE.includes(name)) value = true;
      continue;
    }
    const cluster = s.slice(1);
    for (const [i, ch] of [...cluster].entries()) {
      if (CFG_GIT_DENY_SHORT.has(ch)) return { ok: false, reason: 'option', arg: s };
      if (CFG_GIT_SHORT_NEXT.has(ch) && i === cluster.length - 1) value = true;
      if (CFG_GIT_SHORT_VALUE.has(ch) || CFG_GIT_SHORT_NEXT.has(ch)) break;
    }
  }
  const safety = WITH_NO_EXT.includes(sub) ? (sub === 'blame' ? ['--no-textconv'] : ['--no-ext-diff', '--no-textconv']) : [];
  if (!WITH_EXCLUDES.includes(sub)) return { ok: true, args: [sub, ...safety, ...head, ...(paths ? ['--'] : []), ...pathArgs] };
  // --follow needs exactly one pathspec; that path was checked above.
  const follow = head.includes('--follow') && pathArgs.length === 1;
  return { ok: true, args: [sub, ...safety, ...head, '--', ...pathArgs, ...(follow ? [] : CFG_GIT_EXCLUDES)] };
}

// Environment for git: no system or global configuration, no pager, no inherited repository.
function cfgGitEnv(env) {
  const out = {};
  for (const [k, v] of Object.entries(env || {})) if (!/^GIT_/.test(k) && k !== 'SUPERVISOR_TOKEN' && k !== 'HASSIO_TOKEN') out[k] = v;
  return { ...out, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_PAGER: 'cat', PAGER: 'cat', GIT_TERMINAL_PROMPT: '0' };
}

// ---- events from outside ---------------------------------------------------------------------
const isActiveAdmin = (u) => !!u && u.is_active !== false && !u.system_generated && (u.is_admin === true || (u.group_ids || []).includes('system-admin'));

// At most `max` new tickets per window from the todo list and events. Returns the kept times
// and whether one more is allowed (and then counted).
function rateTake(times, now, max = 10, windowMs = 3600000) {
  const kept = times.filter((t) => now - t < windowMs);
  if (kept.length >= max) return { ok: false, times: kept };
  return { ok: true, times: [...kept, now] };
}

module.exports = {
  INGRESS_IP, ingressAllowed, READ_WS, readWsAllowed, OUR_EVENTS, BLOCKED_DEFAULT, ACTUATOR_DOMAINS, setActuators, actuatorList, actuatorDenied, released, autoLimits, setBlocked, blockedList, blockSelfTest, serviceDenied, wsWriteDenied, corePath, restAllowed,
  CFG_GIT_SUBS, CFG_GIT_EXCLUDES, cfgGitArgs, cfgGitEnv, SECRET_PATHS, isActiveAdmin, rateTake,
};
