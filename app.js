(function () {
  'use strict';

  var CFG = window.APP_CONFIG || {};
  var ROLE_IDS = ['dean', 'yvon', 'ethan'];
  var ROLES = {
    dean: { name: 'Dean', tag: 'Dad', parent: true },
    yvon: { name: 'Yvon', tag: 'Mom', parent: true },
    ethan: { name: 'Ethan', tag: 'Son', parent: false },
  };
  var WD = ['日', '一', '二', '三', '四', '五', '六'];
  var TAB_IDS = ['today', 'week', 'future', 'todo', 'msgs', 'log', 'settings'];

  var state = {
    session: null, role: null, profiles: {},
    events: [], todos: [], msgs: [], weather: [], log: [], reactions: [],
    editing: null, editDraft: null, reactPicker: null,
    logLimit: 100, seen: { msgs: 0, log: 0 }, seenPrev: {},
    tab: 'today', todoFilter: 'all', showDone: false, loaded: false, syncedAt: null,
  };
  var draft = {
    msg: '',
    todo: { title: '', who: [], priority: 'mid' },
    ev: { title: '', date: '', time: '', who: ROLE_IDS.slice(), monthOnly: false },
  };
  var sb = null, me = null, isParent = false, chan = null, pending = false, markBusy = false;
  var reloadTimers = {};

  /* ============ 小工具 ============ */
  function h(tag, props) {
    var e = document.createElement(tag);
    props = props || {};
    for (var k in props) {
      var v = props[k];
      if (k === 'class') e.className = v;
      else if (k.indexOf('on') === 0) e.addEventListener(k.slice(2), v);
      else if (k === 'value') e.value = v;
      else if (v === true) e.setAttribute(k, '');
      else if (v !== false && v != null) e.setAttribute(k, v);
    }
    for (var i = 2; i < arguments.length; i++) {
      var kids = [].concat(arguments[i]);
      for (var j = 0; j < kids.length; j++) {
        var c = kids[j];
        if (c == null || c === false) continue;
        e.append(c.nodeType ? c : document.createTextNode(String(c)));
      }
    }
    return e;
  }
  function $(id) { return document.getElementById(id); }
  var pad = function (n) { return String(n).padStart(2, '0'); };
  var ymd = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()); };
  function todayStr() { return ymd(new Date()); }
  function addDays(n) { var b = new Date(); return new Date(b.getFullYear(), b.getMonth(), b.getDate() + n); }
  function fmtTs(iso) { var d = new Date(iso); return (d.getMonth() + 1) + '/' + d.getDate() + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()); }
  function toast(msg) {
    var t = $('toast'); t.textContent = msg; t.style.display = 'block';
    clearTimeout(toast._t); toast._t = setTimeout(function () { t.style.display = 'none'; }, 3000);
  }
  function banner(s) { var b = $('banner'); if (s) { b.textContent = s; b.style.display = 'block'; } else b.style.display = 'none'; }
  function setStatus(s) { $('status').textContent = s; }
  function isTyping() { var a = document.activeElement; return a && (a.tagName === 'INPUT' || a.tagName === 'TEXTAREA' || a.tagName === 'SELECT'); }
  function failMsg(err) {
    if (!err) return '';
    if (err.code === '42501' || /row-level security|permission/i.test(err.message || '')) return '沒有權限執行這個動作';
    return err.message || '發生錯誤';
  }

  function nameOf(uid) {
    if (!uid) return '系統';
    if (uid === me) return '我';
    var r = state.profiles[uid];
    return r && ROLES[r] ? ROLES[r].name : '家人';
  }
  function roleChip(r) { return h('span', { class: 'chip r-' + r }, ROLES[r].name); }
  function whoChips(arr, emptyLabel) {
    arr = (arr || []).filter(function (r) { return ROLES[r]; });
    if (arr.length === 3) return h('span', { class: 'chip' }, '全家');
    if (!arr.length) return emptyLabel ? h('span', { class: 'chip' }, emptyLabel) : null;
    return arr.map(roleChip);
  }
  function whoToggle(label, getArr, setArr) {
    var wrap = h('div', { class: 'tog' }, h('span', { class: 'lbl' }, label));
    var allOn = getArr().length === 3;
    wrap.append(h('button', { type: 'button', class: allOn ? 'sel' : '', onclick: function () { setArr(allOn ? [] : ROLE_IDS.slice()); render(true); } }, '全家'));
    ROLE_IDS.forEach(function (r) {
      wrap.append(h('button', {
        type: 'button', class: 'r-' + r + (getArr().indexOf(r) >= 0 ? ' sel' : ''),
        onclick: function () {
          var a = getArr().slice(), i = a.indexOf(r);
          if (i >= 0) a.splice(i, 1); else a.push(r);
          setArr(a); render(true);
        },
      }, ROLES[r].name));
    });
    return wrap;
  }
  var PRI = { high: { name: '高', cls: 'pri-high' }, mid: { name: '中', cls: 'pri-mid' }, low: { name: '低', cls: 'pri-low' } };
  var PRI_ORDER = ['high', 'mid', 'low'];
  function priChip(p) { var o = PRI[p] || PRI.mid; return h('span', { class: 'chip ' + o.cls }, o.name); }
  function priToggle(label, get, set) {
    var wrap = h('div', { class: 'tog' }, h('span', { class: 'lbl' }, label));
    PRI_ORDER.forEach(function (k) {
      wrap.append(h('button', {
        type: 'button', class: PRI[k].cls + (get() === k ? ' sel' : ''),
        onclick: function () { set(k); render(true); },
      }, PRI[k].name));
    });
    return wrap;
  }
  function sortTodos(list) {
    return list.slice().sort(function (a, b) {
      var d = PRI_ORDER.indexOf(a.priority || 'mid') - PRI_ORDER.indexOf(b.priority || 'mid');
      return d || (Date.parse(b.created_at) - Date.parse(a.created_at));
    });
  }
  function todoMatch(x, f) {
    var w = x.who || [];
    if (f === 'all') return true;
    if (f === 'family') return w.length === 3;
    return w.indexOf(f) >= 0 || w.length === 3;
  }

  /* ============ 資料載入 ============ */
  async function loadEvents() {
    var r = await sb.from('events').select('*').is('deleted_at', null).order('event_date').order('event_time', { nullsFirst: true });
    if (!r.error) state.events = r.data || []; else toast('讀取行程失敗：' + failMsg(r.error));
  }
  async function loadTodos() {
    var r = await sb.from('todos').select('*').is('deleted_at', null).order('created_at', { ascending: false }).limit(500);
    if (!r.error) state.todos = r.data || []; else toast('讀取待辦失敗：' + failMsg(r.error));
  }
  async function loadMsgs() {
    var r = await sb.from('msgs').select('*').is('deleted_at', null).order('created_at', { ascending: false }).limit(100);
    if (!r.error) state.msgs = r.data || []; else toast('讀取留言失敗：' + failMsg(r.error));
  }
  async function loadWeather() {
    var r = await sb.from('weather_posts').select('*').order('post_date', { ascending: false }).order('slot', { ascending: false }).limit(6);
    if (!r.error) state.weather = r.data || [];
  }
  async function loadLog() {
    var r = await sb.from('activity_log').select('*').order('created_at', { ascending: false }).limit(state.logLimit);
    if (!r.error) state.log = r.data || [];
  }
  async function loadSeen() {
    var r = await sb.from('user_seen').select('*').maybeSingle();
    if (r.data) {
      state.seen = { msgs: Date.parse(r.data.msgs_seen_at), log: Date.parse(r.data.log_seen_at) };
    } else {
      await sb.from('user_seen').insert({});
      var now = Date.now();
      state.seen = { msgs: now, log: now };
    }
    state.seenPrev = { msgs: state.seen.msgs, log: state.seen.log };
  }
  async function loadReactions() {
    var r = await sb.from('msg_reactions').select('msg_id,user_id,emoji').limit(2000);
    if (!r.error) state.reactions = r.data || [];
  }
  var LOADERS = { events: loadEvents, todos: loadTodos, msgs: loadMsgs, weather_posts: loadWeather, activity_log: loadLog, msg_reactions: loadReactions };

  function scheduleReload(table) {
    clearTimeout(reloadTimers[table]);
    reloadTimers[table] = setTimeout(async function () {
      await LOADERS[table]();
      state.syncedAt = new Date();
      render();
      if (state.tab === 'msgs' && table === 'msgs') markSeen('msgs');
      if (state.tab === 'log' && table === 'activity_log') markSeen('log');
    }, 250);
  }
  function subscribe() {
    if (chan) return;
    chan = sb.channel('family-board');
    Object.keys(LOADERS).forEach(function (t) {
      chan.on('postgres_changes', { event: '*', schema: 'public', table: t }, function () { scheduleReload(t); });
    });
    chan.subscribe();
  }

  /* ============ 未讀 ============ */
  function unread(k) {
    if (k === 'msgs') return state.msgs.filter(function (m) { return m.created_by !== me && Date.parse(m.created_at) > state.seen.msgs; }).length;
    return state.log.filter(function (l) { return l.actor !== me && Date.parse(l.created_at) > state.seen.log; }).length;
  }
  async function markSeen(k) {
    if (markBusy || !me || unread(k) === 0) return;
    markBusy = true;
    state.seenPrev[k] = state.seen[k];
    var nowIso = new Date().toISOString();
    var row = { user_id: me };
    row[k === 'msgs' ? 'msgs_seen_at' : 'log_seen_at'] = nowIso;
    var r = await sb.from('user_seen').upsert(row);
    if (!r.error) state.seen[k] = Date.parse(nowIso);
    markBusy = false;
    render();
  }
  function isNew(k, iso, by) { return by !== me && state.seenPrev[k] != null && Date.parse(iso) > state.seenPrev[k]; }

  /* ============ 寫入 ============ */
  function notify(table, id, action) {
    try { sb.functions.invoke('notify', { body: { table: table, id: id, action: action } }).catch(function () {}); } catch (e) { /* 通知失敗不影響主流程 */ }
  }
  async function insertRow(table, row) {
    var r = await sb.from(table).insert(row).select().single();
    if (r.error) { toast('新增失敗：' + failMsg(r.error)); return null; }
    await LOADERS[table]();
    return r.data;
  }
  async function updateRow(table, id, patch) {
    var r = await sb.from(table).update(patch).eq('id', id).select();
    if (r.error) { toast('更新失敗：' + failMsg(r.error)); return false; }
    if (!r.data || !r.data.length) { toast('沒有權限執行這個動作'); return false; }
    await LOADERS[table]();
    return true;
  }
  async function softDelete(table, id) {
    if (await updateRow(table, id, { deleted_at: new Date().toISOString() })) render(true);
  }
  function delBtn(table, it) {
    var b = h('button', { class: 'x', title: '移除' }, '移除');
    b.addEventListener('click', function () {
      if (b.dataset.arm) { softDelete(table, it.id); return; }
      b.dataset.arm = '1'; b.className = 'x arm'; b.textContent = '確定？';
      setTimeout(function () { if (b.isConnected) { delete b.dataset.arm; b.className = 'x'; b.textContent = '移除'; } }, 3000);
    });
    return b;
  }

  /* ============ 畫面：登入與錯誤 ============ */
  function showShell(on) { $('hdr').hidden = !on; $('nav').hidden = !on; }
  function showScreen(node) { showShell(false); $('view').replaceChildren(node); }

  function showSetupNeeded() {
    showScreen(h('div', { class: 'screen' }, h('h1', {}, '還沒設定完成'),
      h('div', { class: 'card' }, h('div', { class: 'muted' }, '請先在 config.js 填入 Supabase 專案網址與公開金鑰，詳見 SETUP.md。'))));
  }
  function showNoRole() {
    showScreen(h('div', { class: 'screen' }, h('h1', {}, '帳號還沒設定角色'),
      h('div', { class: 'card' },
        h('div', { class: 'muted' }, '你已登入（' + (state.session.user.email || '') + '），但這個帳號還沒對應到家人角色。請找 Dean 在資料庫補上。'),
        h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn ghost', onclick: logout }, '登出')))));
  }
  function showLogin(msg) {
    var email = h('input', { type: 'email', placeholder: 'Email', autocomplete: 'username', inputmode: 'email' });
    var pw = h('input', { type: 'password', placeholder: '密碼', autocomplete: 'current-password' });
    var err = h('div', { class: 'err' }, msg || '');
    var btn = h('button', { class: 'btn' }, '登入');
    async function go() {
      err.textContent = '';
      if (!email.value.trim() || !pw.value) { err.textContent = '請輸入 Email 與密碼'; return; }
      btn.disabled = true;
      var r = await sb.auth.signInWithPassword({ email: email.value.trim(), password: pw.value });
      btn.disabled = false;
      if (r.error) { err.textContent = '登入失敗，請確認 Email 與密碼'; return; }
      state.session = r.data.session;
      await startApp();
    }
    btn.addEventListener('click', go);
    pw.addEventListener('keydown', function (e) { if (e.key === 'Enter') go(); });
    showScreen(h('div', { class: 'screen' },
      h('h1', {}, '家庭資訊板'), h('div', { class: 'muted' }, '請用家人帳號登入'),
      h('div', { class: 'card' }, h('div', { class: 'form' }, email, pw, err, btn)),
      h('div', { class: 'muted' }, '忘記密碼請找 Dean 重設。')));
  }

  /* ============ 畫面：各分頁 ============ */
  function evKey(e) { return e.event_date + (e.month_only ? '~' : '') + (e.event_time || ''); }
  function evSort(a, b) { return evKey(a).localeCompare(evKey(b)); }
  function dateLabel(e) {
    var d = new Date(Number(e.event_date.slice(0, 4)), Number(e.event_date.slice(5, 7)) - 1, Number(e.event_date.slice(8, 10)));
    return e.month_only ? (d.getMonth() + 1) + ' 月' : (d.getMonth() + 1) + '/' + d.getDate() + ' 週' + WD[d.getDay()];
  }
  function timeLabel(e) { return e.month_only ? '日期未定' : (e.event_time ? e.event_time.slice(0, 5) : '整天'); }

  function isEditing(t, id) { return state.editing && state.editing.t === t && state.editing.id === id; }
  function startEdit(t, it) {
    state.editing = { t: t, id: it.id };
    if (t === 'events') {
      state.editDraft = {
        title: it.title, monthOnly: it.month_only, who: (it.who || []).slice(),
        date: it.month_only ? it.event_date.slice(0, 7) : it.event_date,
        time: it.event_time ? it.event_time.slice(0, 5) : '',
      };
    } else state.editDraft = { title: it.title, who: (it.who || []).slice(), priority: it.priority || 'mid' };
    render(true);
  }
  function cancelEdit() { state.editing = null; state.editDraft = null; render(true); }
  function actBtns(table, it) {
    return h('div', { style: 'display:flex;flex-direction:column;gap:4px;align-items:flex-end' },
      h('button', { class: 'x', onclick: function () { startEdit(table, it); } }, '編輯'), delBtn(table, it));
  }
  function eventEditRow(e) {
    var f = state.editDraft;
    var title = h('input', { value: f.title, maxlength: '80' });
    var date = h('input', { type: f.monthOnly ? 'month' : 'date', value: f.date });
    var time = h('input', { type: 'time', value: f.monthOnly ? '' : f.time, disabled: f.monthOnly });
    var mo = h('input', { type: 'checkbox' }); mo.checked = f.monthOnly;
    title.addEventListener('input', function () { f.title = title.value; });
    date.addEventListener('input', function () { f.date = date.value; });
    time.addEventListener('input', function () { f.time = time.value; });
    mo.addEventListener('change', function () {
      f.monthOnly = mo.checked;
      f.date = mo.checked ? (f.date || todayStr()).slice(0, 7) : (f.date.length === 7 ? f.date + '-01' : f.date);
      if (mo.checked) f.time = '';
      render(true);
    });
    return h('div', { class: 'row editing' }, h('div', { class: 'grow' }, h('div', { class: 'form' },
      title, h('div', { class: 'two' }, date, time),
      h('label', { class: 'chk-line' }, mo, '只知道月份，日期未定'),
      whoToggle('相關：', function () { return f.who; }, function (a) { f.who = a; }),
      h('div', { class: 'two' },
        h('button', { class: 'btn', onclick: async function () {
          if (!f.title.trim() || !f.date) { toast('請填行程名稱與日期'); return; }
          var ok = await updateRow('events', e.id, {
            title: f.title.trim(),
            event_date: f.monthOnly ? f.date.slice(0, 7) + '-01' : f.date,
            month_only: f.monthOnly, event_time: f.monthOnly ? null : (f.time || null), who: f.who.slice(),
          });
          if (ok) { state.editing = null; state.editDraft = null; render(true); toast('已儲存'); }
        } }, '儲存'),
        h('button', { class: 'btn ghost', onclick: cancelEdit }, '取消')))));
  }
  function todoEditRow(x) {
    var f = state.editDraft;
    var title = h('input', { value: f.title, maxlength: '80' });
    title.addEventListener('input', function () { f.title = title.value; });
    return h('div', { class: 'row editing' }, h('div', { class: 'grow' }, h('div', { class: 'form' },
      title, priToggle('優先度：', function () { return f.priority; }, function (k) { f.priority = k; }),
      whoToggle('相關：', function () { return f.who; }, function (a) { f.who = a; }),
      h('div', { class: 'two' },
        h('button', { class: 'btn', onclick: async function () {
          if (!f.title.trim()) { toast('請填待辦內容'); return; }
          var ok = await updateRow('todos', x.id, { title: f.title.trim(), who: f.who.slice(), priority: f.priority });
          if (ok) { state.editing = null; state.editDraft = null; render(true); toast('已儲存'); }
        } }, '儲存'),
        h('button', { class: 'btn ghost', onclick: cancelEdit }, '取消')))));
  }

  function eventRow(e, showDate) {
    if (isParent && isEditing('events', e.id)) return eventEditRow(e);
    var left = showDate
      ? h('div', { class: 'time' }, e.month_only ? '未定' : dateLabel(e), h('small', {}, e.month_only ? '' : timeLabel(e)))
      : h('div', { class: 'time' }, timeLabel(e));
    return h('div', { class: 'row' }, left,
      h('div', { class: 'grow' }, h('div', { class: 't' }, e.title), h('div', {}, whoChips(e.who, '全家'))),
      isParent ? actBtns('events', e) : null);
  }
  function parentOnly() { return h('div', { class: 'note' }, '只有爸爸媽媽可以新增、修改行程與待辦。你可以到「留言」留話。'); }

  function eventForm() {
    var f = draft.ev;
    if (!f.date) f.date = f.monthOnly ? todayStr().slice(0, 7) : todayStr();
    var title = h('input', { placeholder: '行程名稱', value: f.title, maxlength: '80' });
    var date = h('input', { type: f.monthOnly ? 'month' : 'date', value: f.date });
    var time = h('input', { type: 'time', value: f.monthOnly ? '' : f.time, disabled: f.monthOnly });
    var mo = h('input', { type: 'checkbox' }); mo.checked = f.monthOnly;
    title.addEventListener('input', function () { f.title = title.value; });
    date.addEventListener('input', function () { f.date = date.value; });
    time.addEventListener('input', function () { f.time = time.value; });
    mo.addEventListener('change', function () {
      f.monthOnly = mo.checked;
      f.date = mo.checked ? (f.date || todayStr()).slice(0, 7) : (f.date.length === 7 ? f.date + '-01' : f.date);
      if (mo.checked) f.time = '';
      render(true);
    });
    return h('div', { class: 'card' }, h('h2', {}, '新增行程', h('small', {}, '不限一週內，遠期也可以記')),
      h('div', { class: 'form' }, title, h('div', { class: 'two' }, date, time),
        h('label', { class: 'chk-line' }, mo, '只知道月份，日期未定'),
        whoToggle('相關：', function () { return f.who; }, function (a) { f.who = a; }),
        h('button', {
          class: 'btn', onclick: async function () {
            if (!f.title.trim() || !f.date) { toast('請填行程名稱與日期'); return; }
            var row = await insertRow('events', {
              title: f.title.trim(),
              event_date: f.monthOnly ? f.date.slice(0, 7) + '-01' : f.date,
              month_only: f.monthOnly,
              event_time: f.monthOnly ? null : (f.time || null),
              who: f.who.slice(),
            });
            if (row) {
              notify('events', row.id, 'created');
              draft.ev = { title: '', date: f.date, time: '', who: ROLE_IDS.slice(), monthOnly: f.monthOnly };
              render(true); toast('已新增');
            }
          },
        }, '新增')));
  }

  function weatherCard() {
    var t = todayStr();
    var posts = state.weather.filter(function (p) { return p.post_date === t; });
    var older = false;
    if (!posts.length && state.weather.length) { posts = state.weather.slice(0, 1); older = true; }
    var c = h('div', { class: 'card' }, h('h2', {}, '天氣', h('small', {}, '早上 7 點與晚上 8 點自動更新')));
    if (!posts.length) c.append(h('div', { class: 'empty' }, '還沒有天氣訊息。週日早上與週六晚上不推播。'));
    posts.forEach(function (p) {
      c.append(h('div', { class: 'wx' }, h('b', {}, p.title + (older ? '（' + p.post_date + '）' : '')), h('div', { class: 'body' }, p.body),
        h('div', { class: 'sub' }, fmtTs(p.created_at))));
    });
    return c;
  }

  function viewToday() {
    var now = new Date(), t = todayStr(), wrap = h('div');
    var um = unread('msgs'), ul = unread('log');
    if (um || ul) {
      var btns = h('div', { class: 'btns' });
      if (um) btns.append(h('button', { class: 'btn small', onclick: function () { go('msgs'); } }, '看留言'));
      if (ul) btns.append(h('button', { class: 'btn small ghost', onclick: function () { go('log'); } }, '看紀錄'));
      wrap.append(h('div', { class: 'alert' }, '有新動態：' + (um ? um + ' 則新留言' : '') + (um && ul ? '、' : '') + (ul ? ul + ' 項新變動' : ''), btns));
    }
    wrap.append(h('div', { class: 'card' }, h('div', { class: 'muted' }, now.getFullYear() + ' 年'),
      h('div', { class: 'big' }, (now.getMonth() + 1) + ' 月 ' + now.getDate() + ' 日　週' + WD[now.getDay()])));
    wrap.append(weatherCard());
    var te = state.events.filter(function (e) { return !e.month_only && e.event_date === t; }).sort(evSort);
    wrap.append(h('div', { class: 'card' }, h('h2', {}, '今日行程'),
      te.length ? te.map(function (e) { return eventRow(e, false); }) : h('div', { class: 'empty' }, '今天沒有行程')));
    var open = sortTodos(state.todos.filter(function (x) { return !x.done; }));
    var tc = h('div', { class: 'card' }, h('h2', {}, '待辦', h('small', {}, open.length + ' 項未完成')));
    if (!open.length) tc.append(h('div', { class: 'empty' }, '都完成了'));
    open.slice(0, 5).forEach(function (x) { tc.append(todoRow(x)); });
    if (open.length > 5) tc.append(h('div', { class: 'muted' }, '還有 ' + (open.length - 5) + ' 項，到「待辦」查看'));
    wrap.append(tc);
    var mc = h('div', { class: 'card' }, h('h2', {}, '最新留言'));
    if (!state.msgs.length) mc.append(h('div', { class: 'empty' }, '還沒有留言'));
    state.msgs.slice(0, 3).forEach(function (x) { mc.append(msgRow(x, false)); });
    wrap.append(mc);
    return wrap;
  }

  function viewWeek() {
    var wrap = h('div');
    for (var i = 0; i < 7; i++) {
      (function (i) {
        var d = addDays(i), ds = ymd(d);
        var list = state.events.filter(function (e) { return !e.month_only && e.event_date === ds; }).sort(evSort);
        var c = h('div', { class: 'card' }, h('div', { class: 'daytitle' },
          h('b', {}, (d.getMonth() + 1) + '/' + d.getDate() + '　週' + WD[d.getDay()]),
          i === 0 ? h('span', { class: 'today-mark' }, '今天') : null));
        if (!list.length) c.append(h('div', { class: 'empty' }, '無'));
        list.forEach(function (e) { c.append(eventRow(e, false)); });
        wrap.append(c);
      })(i);
    }
    wrap.append(isParent ? eventForm() : parentOnly());
    return wrap;
  }

  function viewFuture() {
    var wrap = h('div'), weekEnd = ymd(addDays(6)), curMonth = todayStr().slice(0, 7) + '-01';
    var list = state.events.filter(function (e) {
      return e.month_only ? e.event_date >= curMonth : e.event_date > weekEnd;
    }).sort(evSort);
    var c = h('div', { class: 'card' }, h('h2', {}, '未來行事曆', h('small', {}, list.length + ' 項')));
    if (!list.length) c.append(h('div', { class: 'empty' }, '還沒有記下遠期的事。到下方新增，只知道月份也可以。'));
    var last = '';
    list.forEach(function (e) {
      var mk = e.event_date.slice(0, 7);
      if (mk !== last) { last = mk; c.append(h('div', { class: 'monthh' }, mk.slice(0, 4) + ' 年 ' + Number(mk.slice(5)) + ' 月')); }
      c.append(eventRow(e, true));
    });
    wrap.append(c);
    wrap.append(h('div', { class: 'muted', style: 'padding:0 4px' }, '一週內的行程在「一週」分頁，過了一週就會落在這裡。'));
    wrap.append(isParent ? eventForm() : parentOnly());
    return wrap;
  }

  function todoRow(x) {
    if (isParent && isEditing('todos', x.id)) return todoEditRow(x);
    var chk = h('button', {
      class: 'chk' + (x.done ? ' on' : ''), disabled: !isParent, 'aria-label': x.done ? '標為未完成' : '標為完成',
      onclick: async function () {
        var becomingDone = !x.done;
        if (await updateRow('todos', x.id, { done: becomingDone })) {
          if (becomingDone) notify('todos', x.id, 'done');
          render(true);
        }
      },
    }, x.done ? '✓' : '');
    var meta = [h('span', { class: 'sub' }, nameOf(x.created_by) + ' 建立於 ' + fmtTs(x.created_at))];
    if (x.done && x.done_at) meta.push(h('span', { class: 'sub' }, '　' + nameOf(x.done_by) + ' 確認完成 ' + fmtTs(x.done_at)));
    return h('div', { class: 'row' + (x.done ? ' done' : '') }, chk,
      h('div', { class: 'grow' }, h('div', { class: 't' }, priChip(x.priority), ' ', x.title), h('div', {}, whoChips(x.who, null)), h('div', {}, meta)),
      isParent ? actBtns('todos', x) : null);
  }

  function viewTodo() {
    var wrap = h('div');
    if (isParent) {
      var f = draft.todo;
      var inp = h('input', { placeholder: '新增待辦，例如：買牛奶', value: f.title, maxlength: '80' });
      inp.addEventListener('input', function () { f.title = inp.value; });
      var add = async function () {
        var v = f.title.trim(); if (!v) return;
        var row = await insertRow('todos', { title: v, who: f.who.slice(), priority: f.priority });
        if (row) { notify('todos', row.id, 'created'); draft.todo = { title: '', who: [], priority: 'mid' }; render(true); }
      };
      inp.addEventListener('keydown', function (e) { if (e.key === 'Enter') { e.preventDefault(); add(); } });
      wrap.append(h('div', { class: 'card' }, h('div', { class: 'form' }, inp,
        priToggle('優先度：', function () { return f.priority; }, function (k) { f.priority = k; }),
        whoToggle('相關：', function () { return f.who; }, function (a) { f.who = a; }),
        h('div', { class: 'sub' }, '可多選；不選代表不指定對象；「全家」會一次選取三人'),
        h('button', { class: 'btn', onclick: add }, '新增'))));
    } else wrap.append(parentOnly());

    var fl = state.todoFilter, fbar = h('div', { class: 'tog' }, h('span', { class: 'lbl' }, '檢視：'));
    [['all', '全部'], ['family', '全家']].concat(ROLE_IDS.map(function (r) { return [r, ROLES[r].name]; })).forEach(function (o) {
      fbar.append(h('button', {
        type: 'button', class: (ROLES[o[0]] ? 'r-' + o[0] + ' ' : '') + (fl === o[0] ? 'sel' : ''),
        onclick: function () { state.todoFilter = o[0]; render(true); },
      }, o[1]));
    });
    wrap.append(h('div', { class: 'card' }, fbar,
      fl === 'all' || fl === 'family' ? null : h('div', { class: 'sub', style: 'margin-top:6px' }, '含指定給 ' + ROLES[fl].name + ' 與全家的待辦')));

    var open = sortTodos(state.todos.filter(function (x) { return !x.done && todoMatch(x, fl); }));
    var c = h('div', { class: 'card' }, h('h2', {}, '未完成', h('small', {}, open.length + ' 項')));
    if (!open.length) c.append(h('div', { class: 'empty' }, '沒有待辦'));
    open.forEach(function (x) { c.append(todoRow(x)); });
    wrap.append(c);

    var done = state.todos.filter(function (x) { return x.done && todoMatch(x, fl); })
      .sort(function (a, b) { return Date.parse(b.done_at || 0) - Date.parse(a.done_at || 0); });
    if (done.length) {
      var d = h('div', { class: 'card' }, h('h2', {}, '已完成',
        h('button', { class: 'btn ghost small', onclick: function () { state.showDone = !state.showDone; render(true); } }, state.showDone ? '收合' : '展開 ' + done.length + ' 項')));
      if (state.showDone) done.slice(0, 30).forEach(function (x) { d.append(todoRow(x)); });
      wrap.append(d);
    }
    wrap.append(h('div', { class: 'muted', style: 'padding:0 4px' }, '完成與否由爸爸媽媽確認。'));
    return wrap;
  }

  var EMOJIS = ['👍', '❤️', '😂', '😮', '😡'];
  async function toggleReaction(msgId, emoji, mine) {
    var r = mine
      ? await sb.from('msg_reactions').delete().eq('msg_id', msgId).eq('user_id', me).eq('emoji', emoji)
      : await sb.from('msg_reactions').insert({ msg_id: msgId, emoji: emoji });
    if (r.error) { toast('操作失敗：' + failMsg(r.error)); return; }
    await loadReactions(); render(true);
  }
  function reactBar(x) {
    var bar = h('div', { class: 'react' });
    var by = {};
    state.reactions.filter(function (r) { return r.msg_id === x.id; }).forEach(function (r) {
      (by[r.emoji] = by[r.emoji] || []).push(r.user_id);
    });
    EMOJIS.filter(function (em) { return by[em]; }).forEach(function (em) {
      var mine = by[em].indexOf(me) >= 0;
      bar.append(h('button', {
        type: 'button', class: mine ? 'sel' : '', title: by[em].map(nameOf).join('、'),
        onclick: function () { toggleReaction(x.id, em, mine); },
      }, em + ' ' + by[em].length));
    });
    var open = state.reactPicker === x.id;
    bar.append(h('button', {
      type: 'button', class: 'plus', 'aria-label': '加表情符號',
      onclick: function () { state.reactPicker = open ? null : x.id; render(true); },
    }, open ? '×' : '＋'));
    if (open) {
      var pick = h('div', { class: 'picker' });
      EMOJIS.forEach(function (em) {
        var mine = (by[em] || []).indexOf(me) >= 0;
        pick.append(h('button', {
          type: 'button', class: mine ? 'sel' : '',
          onclick: function () { state.reactPicker = null; toggleReaction(x.id, em, mine); },
        }, em));
      });
      bar.append(pick);
    }
    var names = EMOJIS.filter(function (em) { return by[em]; })
      .map(function (em) { return em + ' ' + by[em].map(nameOf).join('、'); }).join('　');
    if (names) bar.append(h('div', { class: 'sub', style: 'width:100%' }, names));
    return bar;
  }
  function msgRow(x, withDel) {
    var canDel = withDel && (isParent || x.created_by === me);
    return h('div', { class: 'msg' },
      h('div', { class: 'sub' },
        withDel && isNew('msgs', x.created_at, x.created_by) ? h('span', { class: 'chip new' }, '新') : null,
        h('b', {}, nameOf(x.created_by)), '　' + fmtTs(x.created_at),
        canDel ? h('span', {}, '　', delBtn('msgs', x)) : null),
      h('div', { class: 'body' }, x.body),
      withDel ? reactBar(x) : null);
  }

  function viewMsg() {
    var wrap = h('div');
    var ta = h('textarea', { placeholder: '留話給家人…', value: draft.msg, maxlength: '500' });
    ta.addEventListener('input', function () { draft.msg = ta.value; });
    wrap.append(h('div', { class: 'card' }, h('div', { class: 'form' }, ta,
      h('button', {
        class: 'btn', onclick: async function () {
          var v = draft.msg.trim(); if (!v) return;
          var row = await insertRow('msgs', { body: v });
          if (row) { notify('msgs', row.id, 'created'); draft.msg = ''; render(true); }
        },
      }, '送出'))));
    var c = h('div', { class: 'card' }, h('h2', {}, '留言板', h('small', {}, '最新在上')));
    if (!state.msgs.length) c.append(h('div', { class: 'empty' }, '還沒有留言'));
    state.msgs.forEach(function (x) { c.append(msgRow(x, true)); });
    wrap.append(c);
    return wrap;
  }

  function viewLog() {
    var wrap = h('div'), c = h('div', { class: 'card' }, h('h2', {}, '活動紀錄', h('small', {}, '永久保留，移除的項目也看得到')));
    if (!state.log.length) c.append(h('div', { class: 'empty' }, '還沒有紀錄'));
    var last = '';
    state.log.forEach(function (r) {
      var d = new Date(r.created_at), ds = ymd(d);
      if (ds !== last) { last = ds; c.append(h('div', { class: 'logday' }, (d.getMonth() + 1) + '/' + d.getDate() + '　週' + WD[d.getDay()])); }
      c.append(h('div', { class: 'logrow' }, h('div', { class: 'lt' }, pad(d.getHours()) + ':' + pad(d.getMinutes())),
        h('div', {}, isNew('log', r.created_at, r.actor) ? h('span', { class: 'chip new' }, '新') : null, nameOf(r.actor) + ' ' + r.summary)));
    });
    wrap.append(c);
    if (state.log.length >= state.logLimit) {
      wrap.append(h('div', { style: 'text-align:center' }, h('button', {
        class: 'btn ghost', onclick: async function () { state.logLimit += 200; await loadLog(); render(true); },
      }, '載入更早的紀錄')));
    }
    return wrap;
  }

  /* ============ 設定與推播 ============ */
  function pushSupported() { return 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window; }
  function isIOS() { return /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1); }
  function isStandalone() { return (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || navigator.standalone === true; }
  function b64uToU8(s) {
    var p = '='.repeat((4 - (s.length % 4)) % 4), b = (s + p).replace(/-/g, '+').replace(/_/g, '/'), raw = atob(b), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  async function getSub() { var reg = await navigator.serviceWorker.ready; return reg.pushManager.getSubscription(); }

  async function enablePush() {
    if (!CFG.VAPID_PUBLIC_KEY || CFG.VAPID_PUBLIC_KEY.indexOf('YOUR-') === 0) { toast('尚未設定 VAPID 公鑰（config.js）'); return; }
    try {
      var reg = await navigator.serviceWorker.ready;
      var perm = await Notification.requestPermission();
      if (perm !== 'granted') { toast('沒有允許通知'); render(true); return; }
      var sub = (await reg.pushManager.getSubscription()) ||
        (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64uToU8(CFG.VAPID_PUBLIC_KEY) }));
      var j = sub.toJSON();
      var r = await sb.from('push_subscriptions').upsert(
        { user_id: me, endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth, ua: navigator.userAgent.slice(0, 200) },
        { onConflict: 'endpoint' });
      if (r.error) { toast('登記失敗：' + failMsg(r.error)); return; }
      toast('已開啟通知'); render(true);
    } catch (e) { toast('開啟失敗：' + (e && e.message || e)); }
  }
  async function disablePush() {
    try {
      var sub = await getSub();
      if (sub) { var ep = sub.endpoint; await sub.unsubscribe(); await sb.from('push_subscriptions').delete().eq('endpoint', ep); }
      toast('已關閉這台裝置的通知'); render(true);
    } catch (e) { toast('關閉失敗'); }
  }
  async function testPush() {
    var r = await sb.functions.invoke('notify', { body: { action: 'test' } });
    if (r.error) { toast('測試失敗：' + (r.error.message || '')); return; }
    toast(r.data && r.data.sent ? '已送出測試通知，幾秒內會收到' : '沒有找到這個帳號的通知登記');
  }
  async function logout() {
    try { var sub = pushSupported() ? await getSub() : null; if (sub) await sb.from('push_subscriptions').delete().eq('endpoint', sub.endpoint); } catch (e) { /* 略過 */ }
    if (chan) { sb.removeChannel(chan); chan = null; }
    state.loaded = false;
    await sb.auth.signOut();
  }

  async function fillPush(stat, btns) {
    var iosHint = 'iPhone 要先把網頁加到主畫面才能開啟通知：用 Safari 開啟，點下方分享鈕，選 Add to Home Screen，再從主畫面的圖示開啟。';
    if (isIOS() && !isStandalone()) { stat.textContent = iosHint; return; }
    if (!pushSupported()) { stat.textContent = '這個瀏覽器不支援推播通知。'; return; }
    if (Notification.permission === 'denied') {
      stat.textContent = '通知被封鎖了。請到手機的 Settings > Notifications 找到「家庭板」重新允許，再回來。'; return;
    }
    var sub = null; try { sub = await getSub(); } catch (e) { /* 略過 */ }
    if (sub && Notification.permission === 'granted') {
      stat.textContent = '這台裝置已開啟通知。';
      btns.append(h('button', { class: 'btn', onclick: testPush }, '送測試通知'), h('button', { class: 'btn ghost', onclick: disablePush }, '關閉通知'));
    } else {
      stat.textContent = '這台裝置還沒開啟通知。開啟後，有人新增行程、待辦、留言，以及每天的天氣都會通知你。';
      btns.append(h('button', { class: 'btn', onclick: enablePush }, '開啟通知'));
    }
  }

  function viewSettings() {
    var r = state.role, wrap = h('div');
    wrap.append(h('div', { class: 'card' }, h('h2', {}, '帳號'),
      h('dl', { class: 'kv' }, h('dt', {}, '身分'), h('dd', {}, ROLES[r].name + ' (' + ROLES[r].tag + ')'),
        h('dt', {}, '權限'), h('dd', {}, isParent ? '可管理行程、待辦與留言' : '可查看全部，並在留言板留話'),
        h('dt', {}, '登入'), h('dd', {}, state.session.user.email || '')),
      h('div', { style: 'margin-top:10px' }, h('button', { class: 'btn ghost', onclick: logout }, '登出'))));
    var stat = h('div', { class: 'muted' }, '檢查中…'), btns = h('div', { class: 'two', style: 'margin-top:10px' });
    wrap.append(h('div', { class: 'card' }, h('h2', {}, '這台裝置的通知'), stat, btns));
    fillPush(stat, btns);
    return wrap;
  }

  /* ============ 主畫面 ============ */
  var TABS = [['today', '今天', viewToday], ['week', '一週', viewWeek], ['future', '未來', viewFuture],
    ['todo', '待辦', viewTodo], ['msgs', '留言', viewMsg], ['log', '紀錄', viewLog]];

  function go(k) {
    state.tab = k;
    try { history.replaceState(null, '', '#' + k); } catch (e) { /* 略過 */ }
    render(true); window.scrollTo(0, 0);
    if (k === 'msgs' || k === 'log') markSeen(k);
  }
  function applyHash() {
    var k = (location.hash || '').slice(1);
    if (TAB_IDS.indexOf(k) >= 0 && k !== state.tab) go(k);
  }

  function renderHeader() {
    var box = $('me'); box.replaceChildren();
    if (!state.role) return;
    box.append(h('span', { class: 'chip r-' + state.role }, ROLES[state.role].name + ' (' + ROLES[state.role].tag + ')'),
      h('button', { class: 'x', title: '設定', onclick: function () { go('settings'); } }, '設定'));
    setStatus(state.syncedAt ? '已同步・' + pad(state.syncedAt.getHours()) + ':' + pad(state.syncedAt.getMinutes()) : '');
  }

  function render(force) {
    if (!state.loaded) return;
    if (!force && isTyping()) { pending = true; return; }
    pending = false;
    renderHeader();
    var cur = state.tab === 'settings' ? ['settings', '設定', viewSettings] : TABS.filter(function (t) { return t[0] === state.tab; })[0];
    $('view').replaceChildren(cur[2]());
    var openCount = state.todos.filter(function (x) { return !x.done; }).length;
    var badges = { msgs: unread('msgs'), log: unread('log'), todo: openCount };
    $('tabs').replaceChildren.apply($('tabs'), TABS.map(function (t) {
      var n = badges[t[0]];
      return h('button', { class: t[0] === state.tab ? 'on' : '', onclick: function () { go(t[0]); } }, t[1], n ? h('span', { class: 'badge' }, n) : null);
    }));
  }
  document.addEventListener('focusout', function () {
    setTimeout(function () { if (pending && !isTyping()) render(true); }, 50);
  });

  /* ============ 啟動 ============ */
  async function startApp() {
    me = state.session.user.id;
    var pr = await sb.from('profiles').select('id,role');
    if (pr.error) { showScreen(h('div', { class: 'screen' }, h('h1', {}, '讀取失敗'), h('div', { class: 'card' }, failMsg(pr.error)))); return; }
    state.profiles = {};
    (pr.data || []).forEach(function (p) { state.profiles[p.id] = p.role; });
    state.role = state.profiles[me] || null;
    if (!state.role) { showNoRole(); return; }
    isParent = ROLES[state.role].parent;
    showShell(true);
    await Promise.all([loadEvents(), loadTodos(), loadMsgs(), loadWeather(), loadLog(), loadReactions(), loadSeen()]);
    state.loaded = true; state.syncedAt = new Date();
    subscribe();
    var k = (location.hash || '').slice(1);
    state.tab = TAB_IDS.indexOf(k) >= 0 ? k : 'today';
    render(true);
    if (state.tab === 'msgs' || state.tab === 'log') markSeen(state.tab);
  }

  async function boot() {
    if (!CFG.SUPABASE_URL || CFG.SUPABASE_URL.indexOf('YOUR-') >= 0 || !CFG.SUPABASE_ANON_KEY || CFG.SUPABASE_ANON_KEY.indexOf('YOUR-') >= 0) {
      showSetupNeeded(); return;
    }
    sb = window.supabase.createClient(CFG.SUPABASE_URL, CFG.SUPABASE_ANON_KEY);
    if ('serviceWorker' in navigator) {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* 沒有 HTTPS 時會失敗，不影響網頁本身 */ });
      navigator.serviceWorker.addEventListener('message', function (e) {
        if (e.data && e.data.type === 'navigate') {
          var k = String(e.data.url || '').split('#')[1];
          if (state.loaded && TAB_IDS.indexOf(k) >= 0) go(k);
        }
      });
    }
    sb.auth.onAuthStateChange(function (ev, s) {
      if (ev === 'SIGNED_OUT') { state.session = null; state.loaded = false; showLogin(); }
    });
    var r = await sb.auth.getSession();
    if (r.data && r.data.session) { state.session = r.data.session; await startApp(); }
    else showLogin();
  }
  window.addEventListener('hashchange', function () { if (state.loaded) applyHash(); });
  boot();
})();
