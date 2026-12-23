'use strict';
// Self-optimization (option self_optimize): a draft that only adjusts released actuators is
// carried out by the server itself, without approval. Claude gets no write access on this path,
// so nothing but the listed service calls can happen. Without I/O except the given calls.

const policy = require('./policy');

const ON_OFF = ['switch', 'light', 'fan', 'humidifier'];
const NUMBER = ['number', 'input_number'];
const TEMPERATURE = ['climate', 'water_heater'];
const MAX_STEPS = 10;

const isNumber = (v) => String(v).trim() !== '' && Number.isFinite(Number(v));
const same = (a, b) => (isNumber(a) && isNumber(b) ? Number(a) === Number(b) : String(a).trim() === String(b).trim());

// The service call for one change, or null when this kind of change always needs approval.
function serviceFor(entity, value) {
  const domain = entity.split('.')[0];
  const data = { entity_id: entity };
  if (NUMBER.includes(domain)) return isNumber(value) ? { domain, service: 'set_value', data: { ...data, value: Number(value) } } : null;
  if (TEMPERATURE.includes(domain)) return isNumber(value) ? { domain, service: 'set_temperature', data: { ...data, temperature: Number(value) } } : null;
  if (domain === 'select') return { domain, service: 'select_option', data: { ...data, option: String(value) } };
  if (ON_OFF.includes(domain) && ['on', 'off'].includes(value)) return { domain, service: `turn_${value}`, data };
  return null;
}

const currentValue = (entity, state) => (TEMPERATURE.includes(entity.split('.')[0]) ? (state.attributes || {}).temperature : state.state);

// Checks the whole plan before the first call. getState(entity) returns the state object;
// stepped holds the entities already changed in this run.
// { ok: true, steps: [{ entity, old, value, call }] } or { ok: false, why, entity }.
async function check(changes, getState, stepped = new Set()) {
  if (!Array.isArray(changes) || !changes.length || changes.length > MAX_STEPS) return { ok: false, why: 'count', entity: '' };
  const steps = [];
  for (const c of changes) {
    const entity = String((c && c.entity_id) || '');
    const no = (why) => ({ ok: false, why, entity });
    if (!/^[a-z0-9_]+\.[a-z0-9_]+$/.test(entity) || !policy.released(entity)) return no('released');
    if (stepped.has(entity) || steps.some((s) => s.entity === entity)) return no('twice');
    const limits = policy.autoLimits(entity);
    if (limits.approval) return no('approval');
    const value = String(c.neu === undefined || c.neu === null ? '' : c.neu).trim();
    const call = serviceFor(entity, value);
    if (!call) return no('kind');
    if (policy.serviceDenied(call.domain, call.service) || policy.actuatorDenied(call.domain, call.service, call.data)) return no('range');
    let state;
    try { state = await getState(entity); } catch { return no('state'); }
    const old = state ? currentValue(entity, state) : undefined;
    if (old === undefined || old === null || ['unavailable', 'unknown'].includes(state.state)) return no('state');
    if (!same(old, c.alt) || same(old, value)) return no('old');
    // Numbers and temperatures: only with range and step, measured from the live value.
    if (['set_value', 'set_temperature'].includes(call.service)) {
      if (limits.maxStep === null) return no('nostep');
      if (!isNumber(old) || Math.abs(Number(value) - Number(old)) > limits.maxStep + 1e-9) return no('step');
    }
    // The way back must be a call of the same kind.
    if (!serviceFor(entity, String(old))) return no('kind');
    steps.push({ entity, old: String(old), value, call });
  }
  return { ok: true, steps };
}

module.exports = { check, serviceFor, MAX_STEPS };
