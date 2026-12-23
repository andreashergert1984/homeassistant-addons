'use strict';
// Ticket store: /data/state.json is the source of truth (atomic writes),
// /share/hausmeister/tickets/<nr>-<titel>.md is a readable copy for each ticket.

const fs = require('fs');
const path = require('path');
const { stateLabel, slug, sameKey, CATEGORY_KEYS, isVolatile, ACTOR } = require('./logic');
const i18n = require('./i18n');

class Store {
  constructor(file, docDir) {
    this.file = file;
    this.docDir = docDir;
    this.data = { next_id: 1, tickets: [], runs: [] };
    if (fs.existsSync(file)) this.data = { ...this.data, ...JSON.parse(fs.readFileSync(file, 'utf8')) };
    // Results from before 0.5.2 listed files that integrations change on their own; split them off
    // so a rollback never restores them.
    for (const t of this.data.tickets) {
      for (const r of t.results || []) {
        if (r.phase === 'umsetzen' && Array.isArray(r.changed) && !r.changed_by_itself) {
          const named = new Set((r.files || []).map((f) => String(f).replace(/^\/homeassistant\//, '')));
          r.changed_by_itself = r.changed.filter((f) => !named.has(f) && isVolatile(f));
          r.changed = r.changed.filter((f) => !r.changed_by_itself.includes(f));
        }
      }
    }
    // A restart in the middle of a run leaves tickets "in_arbeit": hand them back to the queue.
    for (const t of this.data.tickets) {
      if (t.state === 'in_arbeit') this._move(t, t.phase || 'entwerfen', ACTOR.caretaker, i18n.t('history.interrupted'));
    }
    this.save();
  }

  save() {
    // Only root reads the store (0600); draft and inspection run as another user.
    const tmp = `${this.file}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.data, null, 1), { mode: 0o600 });
    fs.chmodSync(tmp, 0o600);
    fs.renameSync(tmp, this.file);
  }

  now() { return new Date().toISOString(); }

  get(id) {
    const t = this.data.tickets.find((x) => x.id === Number(id));
    if (!t) throw new Error(i18n.t('err.ticket_missing', { id }));
    return t;
  }

  create({ title, text, by, state = 'neu', source = 'board', direct = false, kind = 'ticket' }) {
    title = String(title || '').trim();
    if (!title) throw new Error(i18n.t('err.title_missing'));
    const t = {
      id: this.data.next_id++, title: title.slice(0, 200), text: String(text || '').trim(), state,
      phase: ['entwerfen', 'umsetzen'].includes(state) ? state : null, created: this.now(), updated: this.now(), created_by: by || ACTOR.unknown, source,
      comments: [], history: [{ at: this.now(), to: state, by: by || ACTOR.unknown }], results: [],
      session_id: null, snapshot: null, watch: null, direct: !!direct, kind,
    };
    this.data.tickets.push(t);
    this.touch(t);
    return t;
  }

  _move(t, to, by, note) {
    t.history.push({ at: this.now(), from: t.state, to, by, note });
    t.state = to;
    if (to === 'entwerfen' || to === 'umsetzen') t.phase = to;
  }

  move(t, to, by, note) { this._move(t, to, by, note); this.touch(t); }

  comment(t, by, text) {
    t.comments.push({ at: this.now(), by, text: String(text).trim() });
    this.touch(t);
  }

  touch(t) {
    t.updated = this.now();
    this.save();
    this.writeDoc(t);
  }

  // Suggestions from an inspection: "what would I change". Titles already open,
  // taken over or declined are not added again.
  knownSuggestions() {
    return (this.data.suggestions || []).map((x) => (x.state === 'abgelehnt' ? i18n.t('prompt.declined_mark', { title: x.title }) : x.title));
  }

  addSuggestions(list, fromTicket) {
    this.data.suggestions = this.data.suggestions || [];
    this.data.next_suggestion = this.data.next_suggestion || 1;
    const seen = new Set(this.data.suggestions.map((x) => sameKey(x.title)));
    const added = [];
    for (const p of list.slice(0, 10)) {
      const title = String(p.titel || '').trim().slice(0, 200);
      if (!title || seen.has(sameKey(title))) continue;
      seen.add(sameKey(title));
      const x = {
        id: this.data.next_suggestion++, title, text: String(p.text || '').trim(), reason: String(p.begruendung || '').trim(),
        category: CATEGORY_KEYS.includes(p.kategorie) ? p.kategorie : 'wartung', benefit: ['hoch', 'mittel', 'gering'].includes(p.nutzen) ? p.nutzen : 'mittel',
        effort: ['klein', 'mittel', 'gross'].includes(p.aufwand) ? p.aufwand : 'mittel', manual: p.handarbeit === true, state: 'offen', created: this.now(), from: fromTicket, ticket: null,
      };
      this.data.suggestions.push(x);
      added.push(x);
    }
    this.save();
    return added;
  }

  suggestion(id) {
    const x = (this.data.suggestions || []).find((s) => s.id === Number(id));
    if (!x) throw new Error(i18n.t('err.suggestion_missing', { id }));
    return x;
  }

  addRun(run) {
    this.data.runs.unshift(run);
    this.data.runs = this.data.runs.slice(0, 300);
    this.save();
  }

  writeDoc(t) {
    if (!this.docDir) return;
    try {
      fs.mkdirSync(this.docDir, { recursive: true });
      const name = `${String(t.id).padStart(4, '0')}-${slug(t.title)}.md`;
      for (const f of fs.readdirSync(this.docDir)) {
        if (f.startsWith(`${String(t.id).padStart(4, '0')}-`) && f !== name) fs.unlinkSync(path.join(this.docDir, f));
      }
      const tr = i18n.t;
      const lines = [`# #${t.id} ${t.title}`, '', `${tr('doc.state', { state: stateLabel(t.state) })}  `, tr('doc.created', { at: t.created, by: t.created_by }), ''];
      if (t.text) lines.push(`## ${tr('doc.description')}`, '', t.text, '');
      for (const r of t.results) {
        const head = r.phase === 'umsetzen' ? 'doc.impl_from' : r.phase === 'rueckrollung' ? 'doc.rollback_from' : 'doc.draft_from';
        lines.push(`## ${tr(head, { at: r.at, kind: r.kind })}`, '');
        if (r.summary) lines.push(r.summary, '');
        if (r.details) lines.push(r.details, '');
        if (r.question) lines.push(tr('doc.question', { question: r.question }), '');
        if (r.evidence && r.evidence.length) lines.push(tr('doc.evidence'), ...r.evidence.map((e) => `- ${String(e).replace(/\n/g, ' ')}`), '');
        if (r.lesson) lines.push(tr('doc.lesson', { lesson: r.lesson }), '');
        if (r.review) {
          lines.push(tr('doc.review', { model: r.review.model || '', verdict: r.review.urteil }), ...(r.review.einwaende || []).map((e) => `- ${e}`));
          if (r.review.empfehlung) lines.push(tr('doc.review_advice', { advice: r.review.empfehlung }));
          lines.push('');
        }
        if (r.files && r.files.length) lines.push(tr('doc.files', { files: r.files.join(', ') }), '');
        if (r.watch && r.watch.length) lines.push(tr('doc.watch'), ...r.watch.map((w) => `- ${w}`), '');
        if (r.message) lines.push(tr('doc.message', { message: r.message }), '');
      }
      if (t.comments.length) {
        lines.push(`## ${tr('doc.comments')}`, '');
        for (const c of t.comments) lines.push(`- ${c.at} ${c.by}: ${c.text}`);
        lines.push('');
      }
      lines.push(`## ${tr('doc.history')}`, '', ...t.history.map((h) => `- ${h.at} ${h.by}: ${h.from ? `${h.from} → ` : ''}${h.to}${h.note ? ` (${h.note})` : ''}`), '');
      fs.writeFileSync(path.join(this.docDir, name), lines.join('\n'));
    } catch (e) {
      console.error('[hausmeister] ticket document not written:', e.message);
    }
  }
}

module.exports = { Store };
