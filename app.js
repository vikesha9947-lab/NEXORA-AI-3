(() => {
  'use strict';

  /* ---------- helpers ---------- */
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const store = {
    get(k) { try { return localStorage.getItem(k); } catch { return null; } },
    set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } },
  };
  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const state = { docs: [], active: store.get('nexora.active'), chat: [], cards: [], idx: 0, flipped: false };

  async function api(path, { method = 'GET', json, form } = {}) {
    const opts = { method, headers: { 'X-Requested-With': 'nexora' } };
    if (json !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(json); }
    if (form) opts.body = form;
    let res;
    try { res = await fetch(path, opts); }
    catch { throw new Error('Cannot reach the server. Is app.py still running?'); }
    let data = null;
    try { data = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok) throw new Error((data && data.error) || `Request failed (${res.status}).`);
    return data;
  }

  let toastTimer;
  function toast(msg, kind = 'ok') {
    const t = $('#toast');
    t.textContent = msg;
    t.className = 'toast' + (kind === 'error' ? ' error' : '');
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { t.hidden = true; }, kind === 'error' ? 7000 : 3500);
  }

  async function withBusy(btn, label, fn) {
    const old = btn.textContent;
    btn.disabled = true; btn.textContent = label; btn.setAttribute('aria-busy', 'true');
    try { return await fn(); }
    catch (e) { toast(e.message, 'error'); }
    finally { btn.disabled = false; btn.textContent = old; btn.removeAttribute('aria-busy'); }
  }

  function renderMd(node, md) {
    node.dataset.raw = md;
    node.classList.remove('plain');
    if (window.marked && window.DOMPurify) {
      node.innerHTML = window.DOMPurify.sanitize(window.marked.parse(md));
    } else {                       // offline fallback: show readable plain text
      node.textContent = md; node.classList.add('plain');
    }
  }
  function setNote(node, msg) {
    node.dataset.raw = '';
    node.replaceChildren(el('p', 'empty', msg));
  }

  /* ---------- theme ---------- */
  function syncThemeBtn() {
    $('#themeBtn').textContent = document.documentElement.dataset.theme === 'dark' ? 'Light mode' : 'Dark mode';
  }
  $('#themeBtn').addEventListener('click', () => {
    const next = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
    document.documentElement.dataset.theme = next;
    store.set('nexora.theme', next);
    syncThemeBtn();
  });
  syncThemeBtn();

  /* ---------- routing ---------- */
  const TITLES = { summarize: 'Summarize', examfocus: 'ExamFocus', ask: 'Ask a document', quiz: 'Quiz',
    flashcards: 'Flashcards', compare: 'Compare', history: 'History' };
  function route() {
    const want = location.hash.slice(1);
    const id = TITLES[want] ? want : 'summarize';
    $$('.tool').forEach(s => { s.hidden = s.dataset.tool !== id; });
    $$('#nav a').forEach(a => {
      if (a.dataset.tool === id) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
    });
    document.title = `${TITLES[id]} - Nexora AI`;
    if (id === 'history') loadHistory();
    window.scrollTo(0, 0);
  }
  window.addEventListener('hashchange', route);

  /* ---------- copy / download / counters / load ---------- */
  document.addEventListener('click', async (e) => {
    const copy = e.target.closest('[data-copy]');
    if (copy) {
      const raw = $('#' + copy.dataset.copy).dataset.raw || '';
      if (!raw) return toast('Nothing to copy yet.', 'error');
      try { await navigator.clipboard.writeText(raw); toast('Copied.'); }
      catch { toast('Copy was blocked by the browser. Select the text and copy it manually.', 'error'); }
      return;
    }
    const dl = e.target.closest('[data-download]');
    if (dl) {
      const raw = $('#' + dl.dataset.download).dataset.raw || '';
      if (!raw) return toast('Nothing to download yet.', 'error');
      const a = el('a');
      a.href = URL.createObjectURL(new Blob([raw], { type: 'text/plain' }));
      a.download = `nexora-${dl.dataset.name}.txt`;
      a.click(); URL.revokeObjectURL(a.href);
      return;
    }
    const load = e.target.closest('[data-load]');
    if (load) useDocument($('#' + load.dataset.load));
  });

  $$('textarea[data-count]').forEach(t => {
    const out = $('#' + t.dataset.count);
    const upd = () => { out.textContent = `${t.value.length.toLocaleString()} / 40,000`; };
    t.addEventListener('input', upd); upd();
  });

  async function useDocument(target) {
    if (!state.active) return toast('Add a document above and select it first.', 'error');
    try {
      const r = await api(`/api/documents/${state.active}/text`);
      target.value = r.text;
      target.dispatchEvent(new Event('input'));
      if (r.truncated) toast(`Loaded the first ${r.text.length.toLocaleString()} of ${r.characters.toLocaleString()} characters (tool limit).`);
    } catch (e) { toast(e.message, 'error'); }
  }

  /* ---------- library ---------- */
  function setActive(id) {
    state.active = id;
    if (id) store.set('nexora.active', id);
    state.chat = [];
    renderLibrary(); resetThread();
  }

  function renderLibrary() {
    const list = $('#chips');
    list.replaceChildren();
    $('#lib-empty').hidden = state.docs.length > 0;
    state.docs.forEach(d => {
      const li = el('li', 'chip' + (d.id === state.active ? ' active' : ''));
      const main = el('button', 'chip-main');
      main.type = 'button';
      main.setAttribute('aria-pressed', String(d.id === state.active));
      main.append(el('strong', '', d.name),
        el('small', '', `${d.pages ? d.pages + ' pages, ' : ''}${d.characters.toLocaleString()} characters`));
      main.addEventListener('click', () => setActive(d.id));
      const del = el('button', 'chip-del', '\u00d7');
      del.type = 'button';
      del.setAttribute('aria-label', `Delete ${d.name}`);
      del.addEventListener('click', async () => {
        if (!confirm(`Delete "${d.name}" and its indexed passages?`)) return;
        try { await api(`/api/documents/${d.id}`, { method: 'DELETE' }); await loadDocs(); toast('Document deleted.'); }
        catch (e) { toast(e.message, 'error'); }
      });
      li.append(main, del);
      list.append(li);
    });
  }

  async function loadDocs() {
    state.docs = await api('/api/documents');
    if (state.active && !state.docs.some(d => d.id === state.active)) state.active = null;
    if (!state.active && state.docs.length) state.active = state.docs[0].id;
    renderLibrary(); resetThread();
  }

  async function uploadFile(file) {
    const drop = $('#drop'), label = $('#drop-text'), old = label.textContent;
    drop.classList.add('busy'); label.textContent = `Reading ${file.name}...`;
    try {
      const form = new FormData(); form.append('file', file);
      const r = await api('/api/upload', { method: 'POST', form });
      state.active = r.document_id; store.set('nexora.active', r.document_id);
      await loadDocs();
      toast(`Indexed "${r.filename}" into ${r.chunks} passages.` +
        (r.indexed_truncated ? ' Very long document: only the first part was indexed.' : ''));
    } catch (e) { toast(e.message, 'error'); }
    finally { drop.classList.remove('busy'); label.textContent = old; $('#file').value = ''; }
  }
  $('#file').addEventListener('change', e => { if (e.target.files[0]) uploadFile(e.target.files[0]); });
  ['dragenter', 'dragover'].forEach(n => $('#drop').addEventListener(n, e => { e.preventDefault(); $('#drop').classList.add('over'); }));
  ['dragleave', 'drop'].forEach(n => $('#drop').addEventListener(n, e => { e.preventDefault(); $('#drop').classList.remove('over'); }));
  $('#drop').addEventListener('drop', e => { if (e.dataTransfer.files[0]) uploadFile(e.dataTransfer.files[0]); });

  /* ---------- text tools ---------- */
  function bindTool(btn, input, out, endpoint, extra) {
    $(btn).addEventListener('click', () => withBusy($(btn), 'Working...', async () => {
      const text = $(input).value.trim();
      setNote($(out), 'Working on it. Long texts can take up to half a minute...');
      try {
        const r = await api(endpoint, { method: 'POST', json: { text, ...extra() } });
        renderMd($(out), r.result);
      } catch (e) { setNote($(out), 'Nothing generated yet.'); throw e; }
    }));
  }
  bindTool('#sum-run', '#sum-text', '#sum-out', '/api/summarize',
    () => ({ length: $('#sum-length').value, language: $('#sum-lang').value }));
  bindTool('#exam-run', '#exam-text', '#exam-out', '/api/examfocus', () => ({ language: $('#exam-lang').value }));

  $('#cmp-run').addEventListener('click', () => withBusy($('#cmp-run'), 'Comparing...', async () => {
    setNote($('#cmp-out'), 'Comparing the two texts...');
    try {
      const r = await api('/api/compare', { method: 'POST', json: { text_a: $('#cmp-a').value, text_b: $('#cmp-b').value } });
      renderMd($('#cmp-out'), r.result);
    } catch (e) { setNote($('#cmp-out'), 'Nothing generated yet.'); throw e; }
  }));

  /* ---------- quiz ---------- */
  function renderQuiz(items) {
    const box = $('#quiz-out'), score = $('#quiz-score');
    let done = 0, right = 0;
    box.replaceChildren(); score.textContent = `0 of ${items.length} answered`;
    items.forEach((q, i) => {
      const fs = el('fieldset', 'q');
      fs.append(el('legend', '', `${i + 1}. ${q.question}`));
      const opts = el('div', 'opts'), why = el('p', 'why'); why.hidden = true;
      q.options.forEach(o => {
        const b = el('button', 'opt', o); b.type = 'button';
        b.addEventListener('click', () => {
          done++;
          $$('.opt', opts).forEach(x => {
            x.disabled = true;
            if (x.textContent === q.answer) x.classList.add('correct');
          });
          if (o === q.answer) right++; else b.classList.add('wrong');
          why.textContent = (o === q.answer ? 'Correct. ' : `Correct answer: ${q.answer}. `) + (q.explanation || '');
          why.hidden = false;
          score.textContent = done === items.length ? `Score: ${right} of ${items.length}` : `${done} of ${items.length} answered`;
        });
        opts.append(b);
      });
      fs.append(opts, why); box.append(fs);
    });
  }
  $('#quiz-run').addEventListener('click', () => withBusy($('#quiz-run'), 'Writing questions...', async () => {
    setNote($('#quiz-out'), 'Writing questions...'); $('#quiz-score').textContent = '';
    try {
      const r = await api('/api/quiz', { method: 'POST', json: {
        text: $('#quiz-text').value, count: +$('#quiz-count').value, difficulty: $('#quiz-level').value } });
      renderQuiz(r.questions);
    } catch (e) { setNote($('#quiz-out'), 'Nothing generated yet.'); throw e; }
  }));

  /* ---------- flashcards ---------- */
  function renderCard() {
    const box = $('#cards-out');
    if (!state.cards.length) return;
    const c = state.cards[state.idx];
    box.replaceChildren();
    const card = el('button', 'card' + (state.flipped ? ' back' : '')); card.type = 'button';
    card.setAttribute('aria-label', state.flipped ? 'Answer. Press to show the question.' : 'Question. Press to show the answer.');
    const inner = el('div');
    inner.append(el('div', 'side', state.flipped ? 'Answer' : 'Question'), el('div', 'text', state.flipped ? c.back : c.front));
    card.append(inner);
    card.addEventListener('click', () => { state.flipped = !state.flipped; renderCard(); $('.card').focus(); });
    const nav = el('div', 'card-nav');
    const prev = el('button', 'ghost', 'Previous'), flip = el('button', 'ghost', 'Flip'), next = el('button', 'ghost', 'Next');
    [prev, flip, next].forEach(b => { b.type = 'button'; });
    prev.disabled = state.idx === 0; next.disabled = state.idx === state.cards.length - 1;
    prev.addEventListener('click', () => stepCard(-1)); next.addEventListener('click', () => stepCard(1));
    flip.addEventListener('click', () => { state.flipped = !state.flipped; renderCard(); });
    nav.append(prev, flip, next);
    box.append(card, nav);
    $('#cards-pos').textContent = `Card ${state.idx + 1} of ${state.cards.length}`;
  }
  function stepCard(d) {
    const n = state.idx + d;
    if (n < 0 || n >= state.cards.length) return;
    state.idx = n; state.flipped = false; renderCard();
  }
  document.addEventListener('keydown', (e) => {
    if (location.hash !== '#flashcards' || !state.cards.length) return;
    if (['TEXTAREA', 'INPUT', 'SELECT'].includes(document.activeElement.tagName)) return;
    if (e.key === 'ArrowRight') stepCard(1);
    else if (e.key === 'ArrowLeft') stepCard(-1);
    else if (e.key === ' ' && document.activeElement.tagName !== 'BUTTON') { e.preventDefault(); state.flipped = !state.flipped; renderCard(); }
  });
  $('#cards-run').addEventListener('click', () => withBusy($('#cards-run'), 'Making cards...', async () => {
    setNote($('#cards-out'), 'Making flashcards...'); $('#cards-pos').textContent = '';
    try {
      const r = await api('/api/flashcards', { method: 'POST', json: { text: $('#cards-text').value, count: +$('#cards-count').value } });
      state.cards = r.cards; state.idx = 0; state.flipped = false; renderCard();
    } catch (e) { setNote($('#cards-out'), 'Nothing generated yet.'); throw e; }
  }));

  /* ---------- ask a document ---------- */
  function activeDoc() { return state.docs.find(d => d.id === state.active); }
  function resetThread() {
    const t = $('#thread'); t.replaceChildren();
    const d = activeDoc();
    const note = el('p', 'empty', d ? `Ask anything about "${d.name}".` : 'Add a document above, then ask a question.');
    note.id = 'thread-empty'; t.append(note);
  }
  function addMsg(role, text, pending) {
    $('#thread-empty')?.remove();
    const m = el('div', `msg ${role}${pending ? ' pending' : ''}`);
    if (role === 'user') m.textContent = text;
    else if (pending) m.textContent = text;
    else { const body = el('div', 'md'); renderMd(body, text); m.append(body); }
    $('#thread').append(m);
    m.scrollIntoView({ block: 'nearest' });
    return m;
  }
  function sourcesBlock(sources, answer) {
    const cited = new Set([...answer.matchAll(/\[Source (\d+)/g)].map(m => +m[1]));
    const wrap = el('details', 'srcs');
    wrap.append(el('summary', '', `Passages used (${sources.length})`));
    sources.forEach(s => {
      const item = el('div', 'src' + (cited.has(s.index) ? ' cited' : ''));
      const head = el('b', '', `Source ${s.index}${s.page ? `, page ${s.page}` : ''}`);
      item.append(head, document.createTextNode(` (match ${Math.round(s.score * 100)}%)`));
      const p = el('p'); const span = el('span', cited.has(s.index) ? 'mark' : '', s.text); p.append(span);
      item.append(p); wrap.append(item);
    });
    return wrap;
  }
  async function ask() {
    const input = $('#ask-input'), q = input.value.trim();
    if (!q) return;
    if (!state.active) return toast('Add or select a document first.', 'error');
    addMsg('user', q); input.value = '';
    const pending = addMsg('assistant', 'Reading the document...', true);
    $('#ask-run').disabled = true;
    try {
      const r = await api('/api/chat', { method: 'POST', json: { question: q, document_id: state.active, history: state.chat.slice(-6) } });
      pending.className = 'msg assistant'; pending.textContent = '';
      const body = el('div', 'md'); renderMd(body, r.answer);
      pending.append(body, sourcesBlock(r.sources, r.answer));
      state.chat.push({ role: 'user', text: q }, { role: 'assistant', text: r.answer });
    } catch (e) { pending.remove(); toast(e.message, 'error'); input.value = q; }
    finally { $('#ask-run').disabled = false; }
  }
  $('#ask-run').addEventListener('click', ask);
  $('#ask-input').addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); ask(); } });

  /* ---------- history + stats ---------- */
  function renderStats(a) {
    const box = $('#stats'); box.replaceChildren();
    [['documents', a.documents], ['passages indexed', a.passages], ['things generated', a.activities]].forEach(([label, n]) => {
      const s = el('div', 'stat'); s.append(el('b', '', n.toLocaleString()), el('span', '', label)); box.append(s);
    });
    const week = el('div', 'week'); week.setAttribute('role', 'img');
    week.setAttribute('aria-label', 'Activity over the last 7 days: ' + a.last_7_days.map(d => `${d.date} ${d.count}`).join(', '));
    const max = Math.max(1, ...a.last_7_days.map(d => d.count));
    a.last_7_days.forEach(d => {
      const col = el('div'); const bar = el('i');
      bar.style.height = `${Math.round((d.count / max) * 42)}px`;
      col.append(bar, el('span', '', new Date(d.date + 'T00:00').toLocaleDateString(undefined, { weekday: 'narrow' })));
      week.append(col);
    });
    box.append(week);
  }
  function renderHistory(items) {
    const ul = $('#hist'); ul.replaceChildren();
    if (!items.length) { const li = el('li'); li.append(el('p', 'empty', 'Nothing yet. Summaries, quizzes and answers you generate are saved here.')); li.style.padding = '1rem'; ul.append(li); return; }
    items.forEach(h => {
      const li = el('li'), det = el('details'), sum = el('summary');
      sum.append(el('b', '', h.title), el('span', 'kind', h.mode), el('span', 'when', h.created_at.replace('T', ' ')));
      const body = el('div', 'body'), md = el('div', 'md'); renderMd(md, h.result);
      const del = el('button', 'link danger', 'Delete'); del.type = 'button';
      del.addEventListener('click', async () => {
        try { await api(`/api/history/${h.id}`, { method: 'DELETE' }); loadHistory(); } catch (e) { toast(e.message, 'error'); }
      });
      body.append(md, del); det.append(sum, body); li.append(det); ul.append(li);
    });
  }
  async function loadHistory() {
    try {
      const [h, a] = await Promise.all([api('/api/history'), api('/api/analytics')]);
      renderStats(a); renderHistory(h);
    } catch (e) { toast(e.message, 'error'); }
  }
  $('#hist-clear').addEventListener('click', async () => {
    if (!confirm('Delete all history? Your documents are kept.')) return;
    try { await api('/api/history', { method: 'DELETE' }); loadHistory(); toast('History cleared.'); }
    catch (e) { toast(e.message, 'error'); }
  });

  /* ---------- start ---------- */
  async function start() {
    route();
    try {
      const h = await api('/api/health');
      if (!h.llm_configured) {
        const b = $('#banner');
        b.textContent = 'Gemini API key not set. Add GEMINI_API_KEY to your .env file, then restart the server.';
        b.hidden = false;
      }
    } catch { /* toast shown on first real request */ }
    try { await loadDocs(); } catch (e) { toast(e.message, 'error'); }
  }
  start();
})();
