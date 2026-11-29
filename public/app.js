(function () {
  'use strict';

  var ROLES = {
    boss: { name: 'BOSS', icon: '👑', tag: '反方 · 主谋' },
    killer: { name: '笨蛋杀手', icon: '🔪', tag: '反方 · 执行者' },
    civ: { name: '平民', icon: '🧍', tag: '好人 · 找出 BOSS' }
  };

  var ROLE_DESC = {
    boss: '你掌握着猎杀名单。找到杀手，把目标悄悄告诉他，别被平民看出来。',
    killer: '找到 BOSS，按他的指示杀人。你只有有限的子弹，杀错会浪费一颗。',
    civ: '你不知道谁是 BOSS。观察谁在做奇怪的动作、谁在偷偷交流，然后把他投出去。'
  };

  var app = document.getElementById('app');
  var toastEl = document.getElementById('toast');

  var S = null;
  var ws = null;
  var online = false;
  var saved = loadSession();
  var lastRound = null;
  var lastRenderedPhase = null;
  var lastPartyGame = null;
  var awaitingReconnect = false;
  var lastLogId = null;
  var toastTimer = null;

  var ui = {
    mode: 'create',
    name: loadName(),
    code: '',
    revealed: false,
    booting: !!saved,
    killOpen: false,
    killPick: null,
    votePick: null,
    voteSent: false,
    killSent: false,
    rulesOpen: false,
    roleOpen: false,
    announce: null,
    profile: null,
    createGame: 'killer',
    avRevealed: false,
    avTeamPick: [],
    avTarget: null,
    avVoted: false,
    avQuestSent: false
  };

  ui.profile = loadProfile();
  saveProfile(ui.profile);

  var announceTimer = null;
  var muted = loadMuted();
  var audioCtx = null;

  /* ------------------------------ 小工具 ------------------------------ */

  function loadSession() {
    try {
      var raw = localStorage.getItem('sk-session');
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }

  function saveSession(session) {
    try {
      if (session) localStorage.setItem('sk-session', JSON.stringify(session));
      else localStorage.removeItem('sk-session');
    } catch (e) {}
  }

  function loadName() {
    try {
      return localStorage.getItem('sk-name') || '';
    } catch (e) {
      return '';
    }
  }

  function saveName(name) {
    try {
      localStorage.setItem('sk-name', name);
    } catch (e) {}
  }

  function newPlayerId() {
    try {
      if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    } catch (e) {}
    return 'p-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
  }

  function loadProfile() {
    var base = { v: 1, id: newPlayerId(), total: 0, games: {}, applied: {}, updatedAt: Date.now() };
    try {
      var raw = localStorage.getItem('sk-profile');
      if (!raw) return base;
      var p = JSON.parse(raw);
      if (!p || typeof p !== 'object') return base;
      return {
        v: 1,
        id: p.id || base.id,
        total: Number(p.total) || 0,
        games: p.games && typeof p.games === 'object' ? p.games : {},
        applied: p.applied && typeof p.applied === 'object' ? p.applied : {},
        updatedAt: p.updatedAt || Date.now()
      };
    } catch (e) {
      return base;
    }
  }

  function saveProfile(profile) {
    try {
      localStorage.setItem('sk-profile', JSON.stringify(profile));
    } catch (e) {}
  }

  function applyLifetimeScore(state) {
    if (!state || (state.phase !== 'result' && state.phase !== 'avResult') || !state.game || !state.game.result) return;
    var deltas = state.game.result.deltas || {};
    var delta = deltas[state.me.id] || 0;
    if (!delta) return;

    var key = state.game.id || state.code + ':' + state.game.round;
    var profile = ui.profile || loadProfile();
    if (profile.applied[key]) return;

    profile.applied[key] = 1;
    profile.total += delta;
    var gameKey = state.gameType === 'avalon' ? 'avalon' : 'killer';
    profile.games[gameKey] = (profile.games[gameKey] || 0) + delta;
    profile.updatedAt = Date.now();

    var keys = Object.keys(profile.applied);
    if (keys.length > 120) {
      for (var i = 0; i < keys.length - 100; i++) delete profile.applied[keys[i]];
    }

    ui.profile = profile;
    saveProfile(profile);
    toast('累计积分 +' + delta + '，现在 ' + profile.total + ' 分');
  }

  function esc(value) {
    return String(value == null ? '' : value).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }

  function toast(message) {
    if (!toastEl) return;
    toastEl.textContent = message;
    toastEl.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () {
      toastEl.classList.remove('show');
    }, 2800);
  }

  function net(payload) {
    if (!ws || ws.readyState !== 1) {
      toast('还没有连上服务器');
      return false;
    }
    ws.send(JSON.stringify(payload));
    return true;
  }

  function playerById(id) {
    return (S.players || []).find(function (p) {
      return p.id === id;
    });
  }

  function vibrate(pattern) {
    try {
      if (navigator.vibrate) navigator.vibrate(pattern);
    } catch (e) {}
  }

  /* ---------------------------- 屏幕常亮 ---------------------------- */

  var wakeLock = null;

  function keepAwake() {
    try {
      if (navigator.wakeLock && !wakeLock) {
        navigator.wakeLock.request('screen').then(function (lock) {
          wakeLock = lock;
          lock.addEventListener('release', function () {
            wakeLock = null;
          });
        }).catch(function () {});
      }
    } catch (e) {}
  }

  document.addEventListener('visibilitychange', function () {
    if (document.visibilityState === 'visible' && S) keepAwake();
  });

  /* ------------------------------ 音效 ------------------------------ */

  function loadMuted() {
    try {
      return localStorage.getItem('sk-muted') === '1';
    } catch (e) {
      return false;
    }
  }

  function saveMuted() {
    try {
      localStorage.setItem('sk-muted', muted ? '1' : '0');
    } catch (e) {}
  }

  function ensureAudio() {
    if (muted) return false;
    var AC = window.AudioContext || window.webkitAudioContext;
    if (!AC) return false;
    try {
      if (!audioCtx) audioCtx = new AC();
      if (audioCtx.state === 'suspended') audioCtx.resume();
      return true;
    } catch (e) {
      return false;
    }
  }

  function beep(freq, delay, dur, type, vol) {
    if (!audioCtx) return;
    var t0 = audioCtx.currentTime + delay;
    var osc = audioCtx.createOscillator();
    var gain = audioCtx.createGain();
    osc.type = type || 'sine';
    osc.frequency.setValueAtTime(freq, t0);
    gain.gain.setValueAtTime(0.0001, t0);
    gain.gain.exponentialRampToValueAtTime(vol || 0.14, t0 + 0.02);
    gain.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start(t0);
    osc.stop(t0 + dur + 0.06);
  }

  function sfxHit() {
    if (!ensureAudio()) return;
    beep(150, 0, 0.2, 'sine', 0.28);
    beep(70, 0.06, 0.32, 'sine', 0.24);
  }

  function sfxMiss() {
    if (!ensureAudio()) return;
    beep(330, 0, 0.1, 'square', 0.06);
    beep(250, 0.13, 0.14, 'square', 0.06);
  }

  function sfxVote() {
    if (!ensureAudio()) return;
    beep(392, 0, 0.35, 'triangle', 0.1);
    beep(523, 0.05, 0.35, 'triangle', 0.09);
    beep(659, 0.1, 0.45, 'triangle', 0.08);
  }

  function sfxReveal() {
    if (!ensureAudio()) return;
    beep(523, 0, 0.16, 'sine', 0.1);
    beep(784, 0.09, 0.26, 'sine', 0.08);
  }

  function announce(kind, icon, kicker, name, sub) {
    ui.announce = { kind: kind, icon: icon, kicker: kicker, name: name, sub: sub };
    clearTimeout(announceTimer);
    announceTimer = setTimeout(clearAnnounce, 2400);
  }

  function clearAnnounce() {
    ui.announce = null;
    clearTimeout(announceTimer);
    var el = app.querySelector('.announce');
    if (el) el.remove();
  }

  document.addEventListener('pointerdown', function () {
    ensureAudio();
  }, { once: true });

  /* ------------------------------ 连接 ------------------------------ */

  function connect() {
    var proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    try {
      ws = new WebSocket(proto + location.host);
    } catch (e) {
      setTimeout(connect, 1500);
      return;
    }

    ws.onopen = function () {
      online = true;
      if (saved && saved.code && saved.token) {
        awaitingReconnect = true;
        net({ type: 'reconnect', code: saved.code, token: saved.token });
      }
      render();
    };

    ws.onclose = function () {
      online = false;
      render();
      setTimeout(connect, 1400);
    };

    ws.onerror = function () {
      /* onclose 会处理 */
    };

    ws.onmessage = function (event) {
      var msg;
      try {
        msg = JSON.parse(event.data);
      } catch (e) {
        return;
      }
      handleMessage(msg);
    };
  }

  function handleMessage(msg) {
    if (msg.type === 'state') {
      awaitingReconnect = false;
      applyState(msg.state);
      return;
    }

    if (msg.type === 'joined') {
      saved = { code: msg.code, token: msg.token };
      saveSession(saved);
      ui.booting = false;
      return;
    }

    if (msg.type === 'left') {
      clearAnnounce();
      saved = null;
      saveSession(null);
      S = null;
      lastRound = null;
      lastLogId = null;
      render();
      return;
    }

    if (msg.type === 'error') {
      if (awaitingReconnect) {
        awaitingReconnect = false;
        saved = null;
        saveSession(null);
        S = null;
        lastRound = null;
        lastLogId = null;
        ui.booting = false;
        toast('原来的房间不存在了，重新开一局吧');
        render();
        return;
      }
      if (ui.booting && !S) {
        saved = null;
        saveSession(null);
        ui.booting = false;
        render();
        return;
      }
      if (ui.killSent || ui.voteSent) {
        ui.killSent = false;
        ui.voteSent = false;
        render();
      }
      toast(msg.message || '操作失败');
    }
  }

  function applyState(state) {
    var prev = S;
    var prevPhase = S ? S.phase : null;
    var roundChanged = state.game && state.game.round !== lastRound;
    var newTargetId = null;
    if (
      prev && prev.game && state.game && prev.me && state.me &&
      prev.me.target && state.me.target && prev.me.target !== state.me.target
    ) {
      newTargetId = state.me.target;
    }

    var shotEvent = null;
    if (prev && state.game && state.game.lastShot) {
      var prevAt = prev.game && prev.game.lastShot ? prev.game.lastShot.at : 0;
      if (state.game.lastShot.at !== prevAt) shotEvent = state.game.lastShot;
    }

    var voteEvent =
      prev && prev.phase !== 'result' && state.phase === 'result' ? state.game.result : null;

    S = state;
    ui.booting = false;
    applyLifetimeScore(state);

    if (
      (state.phase === 'result' || state.phase === 'avResult') &&
      state.game && state.game.id && lastPartyGame !== state.game.id
    ) {
      lastPartyGame = state.game.id;
      setTimeout(party, 160);
    }

    if (state.phase === 'reveal' && roundChanged) {
      ui.revealed = false;
      clearAnnounce();
    }
    if (roundChanged) {
      lastRound = state.game.round;
    }
    if (state.phase !== 'hunting') {
      ui.killOpen = false;
      ui.killPick = null;
      ui.killSent = false;
    }
    if (state.phase !== 'voting') {
      ui.votePick = null;
      ui.voteSent = false;
    }
    if (state.me && state.me.hasVoted) ui.voteSent = false;
    if (shotEvent) ui.killSent = false;

    if (roundChanged) {
      ui.avRevealed = false;
      ui.avTeamPick = [];
      ui.avTarget = null;
      ui.avVoted = false;
      ui.avQuestSent = false;
    }
    if (state.phase !== 'avTeam') ui.avTeamPick = [];
    if (state.phase !== 'avAssassinate') ui.avTarget = null;
    if (state.phase !== 'avVote') ui.avVoted = false;
    if (state.phase !== 'avQuest') ui.avQuestSent = false;
    if (state.me && state.me.hasVoted) ui.avVoted = false;
    if (state.me && state.me.hasQuestVoted) ui.avQuestSent = false;
    if (state.phase !== 'reveal' && state.phase !== 'hunting' && state.phase !== 'voting') {
      ui.roleOpen = false;
    }

    if (prevPhase !== state.phase) {
      ui.roleOpen = false;
    }

    var voteProgressOnly =
      prev && prev.phase === 'voting' && state.phase === 'voting' &&
      prev.game && state.game &&
      prev.game.voteRound === state.game.voteRound &&
      prev.me && state.me &&
      prev.me.hasVoted === state.me.hasVoted &&
      prev.game.votedCount !== state.game.votedCount &&
      sameRoster(prev.players, state.players);

    if (voteProgressOnly) {
      updateVoteProgress(state);
      return;
    }

    var latest = state.game && state.game.log && state.game.log.length
      ? state.game.log[state.game.log.length - 1]
      : null;
    if (latest && latest.id !== lastLogId) {
      lastLogId = latest.id;
    }

    if (voteEvent && voteEvent.votedId) {
      var votedPlayer = (state.players || []).find(function (p) { return p.id === voteEvent.votedId; });
      var votedRole = votedPlayer ? ROLES[votedPlayer.role] : null;
      if (votedRole) {
        announce(
          voteEvent.winner === 'civ' ? 'good' : 'bad',
          '🗳️',
          '投票结果',
          votedPlayer.name + ' 被放逐',
          '身份：' + votedRole.name
        );
        sfxVote();
        vibrate([50, 60, 120]);
      }
    } else if (shotEvent) {
      if (shotEvent.kind === 'hit') {
        announce(
          'hit',
          '🔪',
          '击杀成功',
          shotEvent.name,
          '目标 ' + shotEvent.kills + ' / ' + shotEvent.required + ' · 还剩 ' + shotEvent.shotsLeft + ' 颗子弹'
        );
        sfxHit();
        vibrate([40, 50, 90]);
      } else {
        announce(
          'miss',
          '💨',
          '杀错了',
          shotEvent.name,
          '平安无事 · 还剩 ' + shotEvent.shotsLeft + ' 颗子弹'
        );
        sfxMiss();
        vibrate([30, 60, 30]);
      }
    }

    render();

    if (newTargetId) {
      var tp = (state.players || []).find(function (p) { return p.id === newTargetId; });
      toast('新目标：' + (tp ? tp.name : newTargetId + ' 号'));
      vibrate(30);
    }
  }

  function sameRoster(a, b) {
    if (!a || !b || a.length !== b.length) return false;
    for (var i = 0; i < a.length; i++) {
      if (a[i].id !== b[i].id || a[i].alive !== b[i].alive || a[i].connected !== b[i].connected) {
        return false;
      }
    }
    return true;
  }

  function updateVoteProgress(state) {
    var g = state.game;
    var count = document.getElementById('voteCount');
    if (count) count.textContent = '已投 ' + g.votedCount + ' / ' + g.voterCount;
    var wait = document.getElementById('waitCount');
    if (wait) wait.textContent = g.votedCount + ' / ' + g.voterCount;
    var dots = document.getElementById('voteDots');
    if (dots) {
      var html = '';
      for (var i = 0; i < g.voterCount; i++) {
        html += '<i class="' + (i < g.votedCount ? 'on' : '') + '"></i>';
      }
      dots.innerHTML = html;
    }
  }

  /* ------------------------------ 渲染 ------------------------------ */

  function render() {
    var html;
    if (!S) {
      html = ui.booting ? viewBooting() : viewHome();
    } else {
      html = viewByPhase();
      if (ui.roleOpen) html += viewRoleSheet();
      if (ui.announce) html += viewAnnounce();
    }
    if (ui.rulesOpen) html += viewRules();
    app.innerHTML = html;
    var phaseKey = S ? S.phase : 'home';
    if (phaseKey !== lastRenderedPhase) {
      lastRenderedPhase = phaseKey;
      var screenEl = app.querySelector('.screen');
      if (screenEl) screenEl.classList.add('enter');
    }
    document.body.dataset.phase = phaseKey;
    if (S && !online) {
      var screen = app.querySelector('.screen');
      if (screen) screen.insertAdjacentHTML('afterbegin', offlineBar());
    }
    var logBox = document.getElementById('logBox');
    if (logBox) logBox.scrollTop = logBox.scrollHeight;
  }

  function viewByPhase() {
    if (S.phase === 'lobby') return viewLobby();
    if (S.gameType === 'avalon') return window.AVALON.view(avalonCtx());
    switch (S.phase) {
      case 'reveal': return viewReveal();
      case 'hunting': return viewHunting();
      case 'voting': return viewVoting();
      case 'result': return viewResult();
      default: return viewLobby();
    }
  }

  function avalonCtx() {
    return {
      S: S,
      ui: ui,
      esc: esc,
      playerById: playerById,
      net: net,
      render: render,
      toast: toast,
      topbar: topbar
    };
  }

  function screenOpen() {
    return '<div class="screen">' + (online ? '' : offlineBar());
  }

  function offlineBar() {
    return '<div class="notice">连接断开了，正在重连…</div>';
  }

  /* ------------------------------ 首页 ------------------------------ */

  function viewBooting() {
    return '' +
      '<div class="screen home">' +
        profileCard() +
        '<div class="hero">' +
          '<div class="stamp"><span>杀</span></div>' +
          '<h1 class="title">笨蛋杀手</h1>' +
          '<p class="sub">正在回到房间…</p>' +
        '</div>' +
      '</div>';
  }

  function profileCard() {
    var profile = ui.profile || { total: 0, games: {} };
    var total = profile.total || 0;
    var parts = [];
    if (profile.games && profile.games.killer) parts.push('笨蛋杀手 ' + profile.games.killer + ' 分');
    if (profile.games && profile.games.avalon) parts.push('阿瓦隆 ' + profile.games.avalon + ' 分');
    var sub = parts.length
      ? parts.join(' · ') + ' · 保存在这台手机'
      : '还没有积分，开一局吧 · 保存在这台手机';
    return '' +
      '<div class="profile">' +
        '<div>' +
          '<div class="profile-cap">我的累计积分</div>' +
          '<div class="profile-sub">' + sub + '</div>' +
        '</div>' +
        '<div class="profile-num">' + total + '</div>' +
      '</div>';
  }

  function pawField() {
    var icons = ['🐾', '✨', '🐟', '🦴', '⭐'];
    var html = '';
    for (var i = 0; i < 7; i++) {
      html += '<i style="left:' + (4 + Math.random() * 90).toFixed(1) + '%;top:' +
        (18 + Math.random() * 62).toFixed(1) + '%;font-size:' +
        (12 + Math.random() * 10).toFixed(0) + 'px;animation-delay:' +
        (Math.random() * 7).toFixed(1) + 's">' + icons[i % icons.length] + '</i>';
    }
    return '<div class="paw-field">' + html + '</div>';
  }

  function party() {
    if (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    var icons = ['🐱', '🐶', '🐾', '✨', '🎉', '⭐'];
    var layer = document.createElement('div');
    layer.className = 'party';
    for (var i = 0; i < 26; i++) {
      var s = document.createElement('i');
      s.textContent = icons[Math.floor(Math.random() * icons.length)];
      s.style.left = (Math.random() * 100).toFixed(1) + '%';
      s.style.animationDelay = (Math.random() * 0.7).toFixed(2) + 's';
      s.style.animationDuration = (2.2 + Math.random() * 1.6).toFixed(2) + 's';
      s.style.fontSize = (13 + Math.random() * 10).toFixed(0) + 'px';
      layer.appendChild(s);
    }
    document.body.appendChild(layer);
    setTimeout(function () {
      if (layer.parentNode) layer.parentNode.removeChild(layer);
    }, 4600);
  }

  function viewHome() {
    var join = ui.mode === 'join';
    var gamePick = join ? '' :
      '<div class="gamepick">' +
        '<button class="gcard' + (ui.createGame === 'killer' ? ' on' : '') + '" data-act="game" data-game="killer">' +
          '<b>笨蛋杀手</b><span>6–8 人<br>身份 · 猎杀 · 投票</span>' +
        '</button>' +
        '<button class="gcard' + (ui.createGame === 'avalon' ? ' on' : '') + '" data-act="game" data-game="avalon">' +
          '<b>阿瓦隆</b><span>5–10 人<br>组队 · 任务 · 刺杀</span>' +
        '</button>' +
      '</div>';

    return '' +
      '<div class="screen home">' +
        pawField() +
        profileCard() +
        '<div class="hero">' +
          '<div class="pet pet-cat">🐱</div>' +
          '<div class="pet pet-dog">🐶</div>' +
          '<div class="stamp"><span>局</span></div>' +
          '<h1 class="title">桌游局</h1>' +
          '<p class="sub">笨蛋杀手 · 阿瓦隆 · 一台手机就能玩</p>' +
        '</div>' +
        '<div class="panel">' +
          '<div>' +
            '<label class="label" for="nameInput">你的昵称</label>' +
            '<input class="input" id="nameInput" maxlength="10" autocomplete="nickname" value="' + esc(ui.name) + '" placeholder="比如：小明">' +
          '</div>' +
          '<div class="switch">' +
            '<button class="' + (!join ? 'on' : '') + '" data-act="mode" data-mode="create">创建房间</button>' +
            '<button class="' + (join ? 'on' : '') + '" data-act="mode" data-mode="join">加入房间</button>' +
          '</div>' +
          gamePick +
          (join
            ? '<input class="input code-input" id="codeInput" inputmode="numeric" maxlength="4" value="' + esc(ui.code) + '" placeholder="0000" aria-label="房间号">'
            : '') +
          '<button class="btn primary xl" data-act="enter">' +
            (join ? '加入房间' : '创建' + (ui.createGame === 'avalon' ? '阿瓦隆' : '笨蛋杀手') + '房间') +
          '</button>' +
        '</div>' +
        '<div class="spacer"></div>' +
        '<div class="center"><button class="link" data-act="rules">怎么玩？</button></div>' +
      '</div>';
  }
  /* ------------------------------ 大厅 ------------------------------ */

  function viewLobby() {
    var n = S.players.length;
    var allConnected = S.players.every(function (p) { return p.connected; });
    var canStart = S.me.isHost && n >= S.minPlayers && n <= S.maxPlayers && allConnected;

    var rows = S.players.map(function (p) {
      return '' +
        '<div class="pcard">' +
          '<span class="num">' + p.id + '</span>' +
          '<span class="pname">' + esc(p.name) + (p.id === S.me.id ? '（你）' : '') + '</span>' +
          (p.isHost ? '<span class="tag">房主</span>' : '') +
          (!p.connected ? '<span class="off">离线</span>' : '') +
        '</div>';
    }).join('');

    var scoreBlock = '';
    if (S.players.some(function (p) { return p.score > 0; })) {
      scoreBlock = scoreTable();
    }

    return '' +
      '<div class="screen">' +
        topbar(gameName(S.gameType) + ' · 等待开局') +
        '<div class="panel">' +
          '<div class="panel-head"><span>' + gameName(S.gameType) + ' · 玩家</span><span class="count">' + n + ' / ' + S.maxPlayers + '</span></div>' +
          '<div class="players">' + rows + '</div>' +
        '</div>' +
        '<div class="notice-box">把房间号 <b>' + S.code + '</b> 和链接发给朋友，凑满 ' + S.minPlayers + ' 人就能开始。</div>' +
        scoreBlock +
        '<div class="spacer"></div>' +
        (S.me.isHost
          ? '<button class="btn primary xl" data-act="start" ' + (canStart ? '' : 'disabled') + '>' +
              (n < S.minPlayers ? '开始游戏（还差 ' + (S.minPlayers - n) + ' 人）' : allConnected ? '开始游戏' : '有玩家离线') +
            '</button>'
          : '<div class="wait">等待房主开始</div>') +
        '<div class="center"><button class="link" data-act="leave">离开房间</button></div>' +
      '</div>';
  }

  function gameName(type) {
    return type === 'avalon' ? '阿瓦隆' : '笨蛋杀手';
  }

  function topbar(phaseLabel) {
    return '' +
      '<div class="topbar">' +
        '<div class="room"><span class="room-label">房间</span><b>' + S.code + '</b></div>' +
        '<div class="topbar-right">' +
          (phaseLabel ? '<span class="phase-tag">' + esc(phaseLabel) + '</span>' : '') +
          '<button class="icon-btn" data-act="toggleMute" aria-label="' + (muted ? '开启声音' : '关闭声音') + '">' + (muted ? '🔇' : '🔊') + '</button>' +
          '<button class="btn ghost sm" data-act="copy">复制邀请</button>' +
        '</div>' +
      '</div>';
  }

  function scoreTable() {
    var list = S.players.slice().sort(function (a, b) { return b.score - a.score; });
    return '' +
      '<div class="panel">' +
        '<div class="panel-head"><span>本房积分</span><span class="count">房间内累计</span></div>' +
        '<div class="score-table">' +
          list.map(function (p) {
            return '<div class="srow"><span>' + esc(p.name) + '</span><span class="pts">' + p.score + '</span></div>';
          }).join('') +
        '</div>' +
      '</div>';
  }

  /* ------------------------------ 身份 ------------------------------ */

  function viewReveal() {
    var me = S.me;
    var readyCount = S.players.filter(function (p) { return p.ready; }).length;

    if (me.ready) {
      return '' +
        '<div class="screen reveal">' +
          topbar('第 ' + S.game.round + ' 局') +
          '<div class="spacer"></div>' +
          '<div class="panel center">' +
            '<div style="font-size:38px">🤫</div>' +
            '<h2 style="font-size:19px;letter-spacing:.06em">身份已确认</h2>' +
            '<p style="font-size:12.5px;color:var(--muted);line-height:1.8">等待其他玩家确认身份<br>' + readyCount + ' / ' + S.players.length + ' 人已准备</p>' +
          '</div>' +
          '<div class="spacer"></div>' +
        '</div>';
    }

    if (!ui.revealed) {
      return '' +
        '<div class="screen reveal">' +
          topbar('第 ' + S.game.round + ' 局') +
          '<div class="spacer"></div>' +
          '<div class="hidden-card" data-act="revealRole">' +
            '<div class="q">？</div>' +
            '<h3>点击查看你的身份</h3>' +
            '<p>确认旁边没人，再点开</p>' +
          '</div>' +
          '<div class="spacer"></div>' +
          '<div class="center"><button class="link" data-act="rules">先看规则</button></div>' +
        '</div>';
    }

    return '' +
      '<div class="screen reveal">' +
        topbar('第 ' + S.game.round + ' 局') +
        roleCard(me, false) +
        '<div class="spacer"></div>' +
        '<button class="btn primary xl" data-act="ready">我记住了</button>' +
        '<div class="center"><button class="link" data-act="hideRole">收起身份</button></div>' +
      '</div>';
  }

  function roleCard(me, compact) {
    var r = ROLES[me.role];
    var extra = '';

    if (me.role === 'boss') {
      extra += actionBox(me.action);
      if (me.target) {
        var t = playerById(me.target);
        extra += '' +
          '<div class="targetbox">' +
            '<div>' +
              '<div class="tb-cap">' + (S.phase === 'reveal' ? '第一个目标' : '当前目标') + '</div>' +
              '<div class="tb-name">' + (t ? esc(t.name) : '?') + '<small>' + me.target + ' 号</small></div>' +
            '</div>' +
            '<div class="tb-icon">🎯</div>' +
          '</div>';
      }
    }

    if (me.role === 'killer') {
      extra += actionBox(me.action);
      extra += '' +
        '<div class="targetbox">' +
          '<div>' +
            '<div class="tb-cap">剩余子弹</div>' +
            '<div class="tb-name">' + me.shotsLeft + '<small>颗</small></div>' +
          '</div>' +
          '<div class="tb-icon">🔫</div>' +
        '</div>';
    }

    if (me.role === 'civ') {
      extra += '' +
        '<div class="actionbox">' +
          '<div class="cap">你的任务</div>' +
          '<div class="emoji">🧐</div>' +
          '<div class="act">找出 BOSS</div>' +
          '<div class="tip">观察谁在做奇怪的动作、谁在偷偷交流。活到最后，把他投出去。</div>' +
        '</div>';
    }

    return '' +
      '<div class="rolecard">' +
        '<div class="rc-top">' +
          '<span class="rc-tag">' + r.tag + '</span>' +
          '<span class="rc-id">' + me.id + ' 号 · ' + esc(me.name) + '</span>' +
        '</div>' +
        '<div class="rc-name">' + r.icon + ' ' + r.name + '</div>' +
        '<p class="rc-desc">' + ROLE_DESC[me.role] + '</p>' +
        extra +
      '</div>';
  }

  function actionBox(action) {
    if (!action) return '';
    return '' +
      '<div class="actionbox">' +
        '<div class="cap">互认动作</div>' +
        '<div class="emoji">' + action.emoji + '</div>' +
        '<div class="act">' + esc(action.text) + '</div>' +
        '<div class="tip">在现场做这个动作，看看谁回应你。<br>平民不知道这个动作。</div>' +
      '</div>';
  }

  /* ------------------------------ 猎杀 ------------------------------ */

  function viewHunting() {
    var g = S.game;
    var me = S.me;
    var isKiller = me.role === 'killer';
    var aliveCount = S.players.filter(function (p) { return p.alive; }).length;

    var rows = S.players.map(function (p) {
      return '' +
        '<div class="pcard' + (p.alive ? '' : ' dead') + '">' +
          '<span class="num">' + p.id + '</span>' +
          '<span class="pname">' + esc(p.name) + (p.id === me.id ? '（你）' : '') + '</span>' +
          (p.isHost ? '<span class="tag">房主</span>' : '') +
        '</div>';
    }).join('');

    var targetBanner = '';
    if (me.role === 'boss' && me.target) {
      var t = playerById(me.target);
      targetBanner = '' +
        '<div class="target-banner">' +
          '<div class="tb-cap">当前击杀目标</div>' +
          '<div class="tb-name">' + (t ? esc(t.name) : '?') + ' · ' + me.target + ' 号</div>' +
          '<div class="tb-hint">找到杀手，把这个人告诉他，别让平民听见</div>' +
        '</div>';
    }

    var actionBtn = !me.alive
      ? '<div class="notice-box">你已出局，不能发言<br>安静看着接下来发生的事</div>'
      : isKiller
        ? (ui.killSent
            ? '<div class="wait">已上报，等待判定</div>'
            : '<button class="kill-btn" data-act="openKill">我要杀人</button>')
        : '<div class="wait">等待杀手动手</div>';

    return '' +
      '<div class="screen">' +
        topbar('猎杀中') +
        '<div class="hud">' +
          '<div class="box"><b>' + g.kills + ' / ' + g.required + '</b><span>击杀进度</span></div>' +
          '<div class="box' + (g.shotsLeft <= 1 ? ' warn' : '') + '"><b>' + g.shotsLeft + '</b><span>剩余子弹</span></div>' +
          '<div class="box"><b>' + aliveCount + '</b><span>场上存活</span></div>' +
        '</div>' +
        targetBanner +
        '<div class="panel">' +
          '<div class="panel-head"><span>现场</span><span class="count">' + aliveCount + ' 人</span></div>' +
          '<div class="players">' + rows + '</div>' +
        '</div>' +
        '<div class="log" id="logBox">' + logRows(g.log) + '</div>' +
        '<div class="spacer"></div>' +
        actionBtn +
        '<div class="center" style="display:flex;gap:4px;justify-content:center;align-items:center"><button class="link" data-act="openRole">我的身份</button><span style="color:#5f5148">·</span><button class="link" data-act="rules">规则</button></div>' +
        (ui.killOpen ? killSheet() : '') +
      '</div>';
  }

  function logRows(log) {
    if (!log || !log.length) return '<div class="empty">还没有动静…</div>';
    return log.slice(-8).map(function (entry) {
      return '<div class="row ' + esc(entry.kind) + '"><span class="dot"></span><span>' + esc(entry.text) + '</span></div>';
    }).join('');
  }

  function killSheet() {
    var me = S.me;
    var candidates = S.players.filter(function (p) {
      return p.alive && p.id !== me.id;
    });
    var picked = ui.killPick ? playerById(ui.killPick) : null;

    return '' +
      '<div class="mask" data-act="closeMask">' +
        '<div class="sheet">' +
          '<h3>选择你要杀的人</h3>' +
          '<p class="sub2">先在现场大声说出目标，再在这里确认。系统会立刻公布结果。</p>' +
          '<div class="players single">' +
            candidates.map(function (p) {
              return '' +
                '<button class="pcard selectable' + (ui.killPick === p.id ? ' sel' : '') + '" data-act="pickKill" data-id="' + p.id + '">' +
                  '<span class="num">' + p.id + '</span>' +
                  '<span class="pname">' + esc(p.name) + '</span>' +
                '</button>';
            }).join('') +
          '</div>' +
          '<button class="btn primary xl" data-act="confirmKill" ' + (ui.killPick ? '' : 'disabled') + '>' +
            (picked ? '确认击杀 ' + esc(picked.name) : '选择目标') +
          '</button>' +
          '<button class="btn ghost xl" data-act="closeSheet">再想想</button>' +
        '</div>' +
      '</div>';
  }

  /* ------------------------------ 投票 ------------------------------ */

  function viewVoting() {
    var g = S.game;
    var me = S.me;
    var tie = g.tieCandidates && g.tieCandidates.length ? g.tieCandidates : null;
    var candidates = S.players.filter(function (p) {
      return p.alive && p.id !== me.id && (!tie || tie.indexOf(p.id) >= 0);
    });

    var tieNames = '';
    if (tie) {
      tieNames = tie.map(function (id) {
        var p = playerById(id);
        return p ? esc(p.name) : id + '号';
      }).join('、');
    }

    var body = '';
    if (me.canVote && !me.hasVoted && !ui.voteSent) {
      body = '' +
        '<div class="players">' +
          candidates.map(function (p) {
            return '' +
              '<button class="pcard selectable' + (ui.votePick === p.id ? ' sel' : '') + '" data-act="pickVote" data-id="' + p.id + '">' +
                '<span class="num">' + p.id + '</span>' +
                '<span class="pname">' + esc(p.name) + '</span>' +
              '</button>';
          }).join('') +
        '</div>' +
        '<button class="btn primary xl" data-act="confirmVote" ' + (ui.votePick ? '' : 'disabled') + '>' +
          (ui.votePick ? '投给 ' + esc((playerById(ui.votePick) || {}).name || '') : '选择你要投的人') +
        '</button>' +
        '<p class="center" style="font-size:11px;color:var(--muted)">不能弃票，不能投自己</p>';
    } else if (me.hasVoted || ui.voteSent) {
      body = '' +
        '<div class="panel center">' +
          '<div style="font-size:34px">🗳️</div>' +
          '<p style="font-size:14px">' + (me.hasVoted ? '你的票已经投出' : '正在提交你的票') + '</p>' +
          '<p style="font-size:12px;color:var(--muted)">' + (me.hasVoted ? '等待其他玩家 · <span id="waitCount">' + g.votedCount + ' / ' + g.voterCount + '</span>' : '马上就好') + '</p>' +
        '</div>';
    } else {
      body = '' +
        '<div class="panel center">' +
          '<div style="font-size:34px">👀</div>' +
          '<p style="font-size:14px">' + (me.alive ? '你没有投票权' : '你已出局，不能投票') + '</p>' +
          '<p style="font-size:12px;color:var(--muted);line-height:1.8">' +
            (me.role === 'killer' ? '杀手没有投票权，等待平民和 BOSS 投票' : '安静看着，等结果出来') +
          '</p>' +
        '</div>';
    }

    var offline = S.players.filter(function (p) { return p.alive && !p.connected; });

    return '' +
      '<div class="screen">' +
        topbar('最终投票') +
        '<div class="vote-head">' +
          '<h2>投票放逐 BOSS</h2>' +
          '<p>活着的平民和 BOSS 各一票<br>杀手没有投票权 · 不能弃票</p>' +
        '</div>' +
        (tie ? '<div class="tie-banner">平票重投：' + tieNames + '<br>只能在平票的人里选</div>' : '') +
        progressRow(g.votedCount, g.voterCount) +
        body +
        (S.me.isHost && offline.length
          ? '<button class="btn ghost wide" data-act="skipOffline">跳过离线玩家（' + offline.length + '）</button>'
          : '') +
        '<div class="spacer"></div>' +
        '<div class="center" style="display:flex;gap:4px;justify-content:center;align-items:center"><button class="link" data-act="openRole">我的身份</button><span style="color:#5f5148">·</span><button class="link" data-act="rules">规则</button></div>' +
      '</div>';
  }

  function progressRow(done, total) {
    var dots = '';
    for (var i = 0; i < total; i++) {
      dots += '<i class="' + (i < done ? 'on' : '') + '"></i>';
    }
    return '<div class="progress"><span id="voteCount">已投 ' + done + ' / ' + total + '</span><span class="dots" id="voteDots">' + dots + '</span></div>';
  }

  /* ------------------------------ 结果 ------------------------------ */

  function viewResult() {
    var res = S.game.result;
    var civWin = res.winner === 'civ';
    var voted = res.votedId ? playerById(res.votedId) : null;

    var roster = S.players.map(function (p) {
      var role = ROLES[p.role] || { name: '?', icon: '❔' };
      var delta = p.delta ? '+' + p.delta : '';
      return '' +
        '<div class="rrow' + (p.alive ? '' : ' dead') + '">' +
          '<span class="num">' + p.id + ' 号</span>' +
          '<span class="icon">' + role.icon + '</span>' +
          '<span class="rname">' + esc(p.name) + '</span>' +
          '<span class="role">' + role.name + '</span>' +
          '<span class="delta' + (delta ? '' : ' zero') + '">' + (delta || '—') + '</span>' +
        '</div>';
    }).join('');

    var scoreList = S.players.slice().sort(function (a, b) { return b.score - a.score; });

    return '' +
      '<div class="screen result">' +
        topbar('第 ' + S.game.round + ' 局结算') +
        '<div class="banner ' + (civWin ? 'civ' : 'boss') + '">' +
          '<div class="b-icon">' + (civWin ? '🌅' : '👑') + '</div>' +
          '<h2>' + (civWin ? '平民胜利' : 'BOSS 胜利') + '</h2>' +
          '<p>' +
            (voted ? '被放逐：' + esc(voted.name) + '（' + (ROLES[voted.role] || {}).name + '）<br>' : '无人被放逐<br>') +
            (civWin ? '所有平民 +2 分' : 'BOSS 和杀手各 +3 分') +
          '</p>' +
        '</div>' +
        tallyPanel(res) +
        '<div class="notice-box">我的累计积分：<b>' + ((ui.profile && ui.profile.total) || 0) + '</b> 分 · 保存在这台手机</div>' +
        '<div class="panel">' +
          '<div class="panel-head"><span>身份揭晓</span><span class="count">第 ' + S.game.round + ' 局</span></div>' +
          '<div class="roster">' + roster + '</div>' +
        '</div>' +
        '<div class="panel">' +
          '<div class="panel-head"><span>本房积分</span><span class="count">房间内累计</span></div>' +
          '<div class="score-table">' +
            scoreList.map(function (p) {
              return '<div class="srow"><span>' + esc(p.name) + '</span><span class="pts">' + p.score + '</span></div>';
            }).join('') +
          '</div>' +
        '</div>' +
        '<div class="spacer"></div>' +
        (S.me.isHost
          ? '<button class="btn primary xl" data-act="nextRound">再来一局</button>'
          : '<div class="wait">等待房主开始下一局</div>') +
        '<div class="center"><button class="link" data-act="leave">离开房间</button></div>' +
      '</div>';
  }

  function tallyPanel(res) {
    var tally = (res && res.tally) || {};
    var entries = Object.keys(tally)
      .map(function (id) { return { id: Number(id), n: tally[id] }; })
      .sort(function (a, b) { return b.n - a.n; });
    if (!entries.length) return '';
    var max = entries[0].n || 1;
    var total = entries.reduce(function (sum, e) { return sum + e.n; }, 0);
    return '' +
      '<div class="panel">' +
        '<div class="panel-head"><span>票型</span><span class="count">共 ' + total + ' 票</span></div>' +
        entries.map(function (e) {
          var p = playerById(e.id);
          return '' +
            '<div class="tally-row">' +
              '<span class="tname">' + (p ? esc(p.name) : e.id + ' 号') + '</span>' +
              '<span class="tally-bar"><i style="width:' + Math.round((e.n / max) * 100) + '%"></i></span>' +
              '<span class="tcount">' + e.n + ' 票</span>' +
            '</div>';
        }).join('') +
      '</div>';
  }

  function viewAnnounce() {
    var a = ui.announce;
    return '' +
      '<div class="announce ' + a.kind + '" data-act="dismissAnnounce">' +
        '<div class="ann-icon">' + a.icon + '</div>' +
        '<div class="ann-kicker">' + esc(a.kicker) + '</div>' +
        '<div class="ann-name">' + esc(a.name) + '</div>' +
        '<div class="ann-sub">' + esc(a.sub) + '</div>' +
        '<div class="ann-tip">轻触继续</div>' +
      '</div>';
  }

  /* ------------------------------ 弹层 ------------------------------ */

  function rulesGame() {
    return (S && S.gameType) || ui.createGame || 'killer';
  }

  function viewRules() {
    return rulesGame() === 'avalon' ? viewAvalonRules() : viewKillerRules();
  }

  function viewAvalonRules() {
    return '' +
      '<div class="mask" data-act="closeMask">' +
        '<div class="sheet rules">' +
          '<h3>阿瓦隆 · 玩法</h3>' +
          '<p class="sub2">5–10 人，无主持人。网站发身份、组队、投票、判定胜负，大家线下讨论。</p>' +
          '<h4>身份</h4>' +
          '<p>好人：梅林、派西维尔、忠臣；坏人：刺客、莫甘娜、莫德雷德（7 人起）、爪牙（10 人）。</p>' +
          '<h4>视野</h4>' +
          '<ul>' +
            '<li>梅林看见所有坏人，但看不见莫德雷德。</li>' +
            '<li>派西维尔看见梅林和莫甘娜，分不清谁是谁。</li>' +
            '<li>所有坏人互相看见队友；忠臣没有视野。</li>' +
          '</ul>' +
          '<h4>流程</h4>' +
          '<ul>' +
            '<li>随机队长，队长提名任务人数，全体投票；同意超过半数才发车。</li>' +
            '<li>同一任务连续 5 次流车，坏人直接获胜。</li>' +
            '<li>只有上车的人出任务牌：好人只能成功，坏人可成功或失败；只公布任务成败。</li>' +
            '<li>7–10 人第 4 轮需要 2 张失败牌才算失败。</li>' +
          '</ul>' +
          '<h4>任务人数</h4>' +
          '<p>5 人 2/3/2/3/3；6 人 2/3/4/3/4；7 人 2/3/3/4/4；8 人 3/4/3/4/4；9–10 人 3/4/4/5/5。</p>' +
          '<h4>胜负</h4>' +
          '<ul>' +
            '<li>坏人完成 3 次破坏 → 坏人胜。</li>' +
            '<li>好人完成 3 次任务 → 刺客刺杀；刺中梅林坏人胜，否则好人胜。</li>' +
          '</ul>' +
          '<div class="note">出任务牌是匿名的，网站只公布任务成功或失败，不会暴露谁投了失败。</div>' +
          '<button class="btn primary xl" data-act="closeSheet">知道了</button>' +
        '</div>' +
      '</div>';
  }

  function viewKillerRules() {
    return '' +
      '<div class="mask" data-act="closeMask">' +
        '<div class="sheet rules">' +
          '<h3>笨蛋杀手 · 玩法</h3>' +
          '<p class="sub2">6–8 人，一人一台手机，线上线下一起玩。</p>' +
          '<h4>身份</h4>' +
          '<p>每局 1 个 BOSS、1 个笨蛋杀手，其余全是平民。BOSS 和杀手是反方，平民要找出 BOSS。</p>' +
          '<h4>身份轮换</h4>' +
          '<p>身份按历史次数和空窗期轮换：连续两局没拿到身份的人下一局优先安排，偶尔连续拿身份也会降低概率。击杀目标优先给没被点过、近期没被点过的人。</p>' +
          '<h4>互认</h4>' +
          '<p>BOSS 和杀手会收到同一个随机动作（放鞭炮、贴对联、翘二郎腿……）。平民不知道动作是什么。两人在现场做这个动作对上暗号，就算互认成功。</p>' +
          '<h4>猎杀</h4>' +
          '<ul>' +
            '<li>BOSS 还会收到系统指定的击杀目标，目标只会是平民。</li>' +
            '<li>BOSS 把目标悄悄告诉杀手，杀手在现场直接说出要杀谁，再在手机上确认。</li>' +
            '<li>杀对：目标出局，所有人都会收到播报；杀错：对方平安无事，浪费一颗子弹。</li>' +
            '<li>子弹数 = 需要击杀的人数 + 1：6 人局 2 枪杀 1 人，7 人局 3 枪杀 2 人，8 人局 4 枪杀 3 人。</li>' +
            '<li>子弹打光还没杀够，平民直接获胜。</li>' +
          '</ul>' +
          '<h4>投票</h4>' +
          '<ul>' +
            '<li>杀够人数后进入最终投票，活着的平民和 BOSS 各一票，杀手没有投票权。</li>' +
            '<li>不能弃票、不能投自己。</li>' +
            '<li>平票就重投，直到投出结果；连续 3 轮平票，BOSS 获胜。</li>' +
            '<li>投中 BOSS：所有平民 +2 分；否则 BOSS 和杀手各 +3 分。</li>' +
          '</ul>' +
          '<div class="note">出局的玩家不能再发言，也不能投票。积分在同一个房间里跨局累计。</div>' +
          '<button class="btn primary xl" data-act="closeSheet">知道了</button>' +
        '</div>' +
      '</div>';
  }

  function viewRoleSheet() {
    if (!S || !S.me || !S.me.role) return '';
    var me = S.me;
    return '' +
      '<div class="mask" data-act="closeMask">' +
        '<div class="sheet">' +
          roleCard(me, true) +
          '<button class="btn ghost xl" data-act="closeSheet">收起来</button>' +
        '</div>' +
      '</div>';
  }

  /* ------------------------------ 交互 ------------------------------ */

  function selectPick(kind, el) {
    var id = Number(el.dataset.id);
    if (kind === 'kill') ui.killPick = id;
    else ui.votePick = id;

    var parent = el.parentNode;
    if (parent) {
      var cards = parent.querySelectorAll('.pcard');
      for (var i = 0; i < cards.length; i++) {
        cards[i].classList.toggle('sel', cards[i] === el);
      }
    }

    var p = playerById(id);
    var name = p ? p.name : id + ' 号';
    var selector = kind === 'kill' ? '[data-act="confirmKill"]' : '[data-act="confirmVote"]';
    var btn = document.querySelector(selector);
    if (btn) {
      btn.disabled = false;
      btn.textContent = (kind === 'kill' ? '确认击杀 ' : '投给 ') + name;
    }
    vibrate(8);
  }

  var ACTIONS = {
    mode: function (el) {
      ui.mode = el.dataset.mode;
      render();
    },

    enter: function () {
      var nameEl = document.getElementById('nameInput');
      var name = (nameEl ? nameEl.value : ui.name).trim();
      if (!name) return toast('先填个昵称');
      if (name.length > 10) return toast('昵称最多 10 个字');
      ui.name = name;
      saveName(name);
      keepAwake();

      if (ui.mode === 'create') {
        net({ type: 'create', name: name, game: ui.createGame });
      } else {
        var codeEl = document.getElementById('codeInput');
        var code = (codeEl ? codeEl.value : ui.code).replace(/\D/g, '');
        if (code.length !== 4) return toast('房间号是 4 位数字');
        ui.code = code;
        net({ type: 'join', code: code, name: name });
      }
    },

    game: function (el) {
      ui.createGame = el.dataset.game === 'avalon' ? 'avalon' : 'killer';
      render();
    },

    rules: function () {
      ui.rulesOpen = true;
      render();
    },

    revealRole: function () {
      ui.revealed = true;
      sfxReveal();
      render();
    },

    hideRole: function () {
      ui.revealed = false;
      render();
    },

    start: function () {
      net({ type: 'start' });
    },

    ready: function () {
      net({ type: 'ready' });
    },

    openRole: function () {
      ui.roleOpen = true;
      render();
    },

    openKill: function () {
      ui.killOpen = true;
      ui.killPick = null;
      render();
    },

    pickKill: function (el) {
      selectPick('kill', el);
    },

    confirmKill: function () {
      if (!ui.killPick) return;
      var target = ui.killPick;
      ui.killOpen = false;
      ui.killPick = null;
      ui.killSent = true;
      net({ type: 'kill', targetId: target });
      render();
    },

    pickVote: function (el) {
      selectPick('vote', el);
    },

    confirmVote: function () {
      if (!ui.votePick) return;
      var target = ui.votePick;
      ui.votePick = null;
      ui.voteSent = true;
      net({ type: 'vote', targetId: target });
      render();
    },

    toggleMute: function () {
      muted = !muted;
      saveMuted();
      if (!muted) {
        ensureAudio();
        beep(660, 0, 0.1, 'sine', 0.08);
      }
      render();
    },

    dismissAnnounce: function () {
      clearAnnounce();
    },

    copy: function () {
      var link = location.origin + '/?room=' + S.code;
      copyText(link);
    },

    skipOffline: function () {
      net({ type: 'skipOffline' });
    },

    nextRound: function () {
      net({ type: 'nextRound' });
    },

    leave: function () {
      if (!confirm('确定离开房间吗？')) return;
      net({ type: 'leave' });
      saved = null;
      saveSession(null);
      S = null;
      render();
    },

    closeMask: function (el, e) {
      if (e.target !== el) return;
      ui.rulesOpen = false;
      ui.roleOpen = false;
      ui.killOpen = false;
      ui.killPick = null;
      render();
    },

    closeSheet: function () {
      ui.rulesOpen = false;
      ui.roleOpen = false;
      ui.killOpen = false;
      ui.killPick = null;
      render();
    }
  };

  function copyText(text) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () {
        toast('邀请链接已复制');
      }).catch(function () {
        fallbackCopy(text);
      });
      return;
    }
    fallbackCopy(text);
  }

  function fallbackCopy(text) {
    var input = document.createElement('textarea');
    input.value = text;
    input.style.position = 'fixed';
    input.style.opacity = '0';
    document.body.appendChild(input);
    input.select();
    try {
      document.execCommand('copy');
      toast('邀请链接已复制');
    } catch (e) {
      toast('复制失败，手动发一下房间号吧');
    }
    document.body.removeChild(input);
  }

  document.addEventListener('click', function (e) {
    var el = e.target.closest('[data-act]');
    if (!el) return;
    var act = el.dataset.act;
    var fn = ACTIONS[act];
    if (!fn) {
      if (window.AVALON && act.indexOf('av') === 0) {
        e.preventDefault();
        window.AVALON.action(avalonCtx(), act, el);
      }
      return;
    }
    e.preventDefault();
    fn(el, e);
  });

  document.addEventListener('input', function (e) {
    if (e.target.id === 'nameInput') {
      ui.name = e.target.value;
    }
    if (e.target.id === 'codeInput') {
      var digits = e.target.value.replace(/\D/g, '').slice(0, 4);
      if (e.target.value !== digits) e.target.value = digits;
      ui.code = digits;
    }
  });

  document.addEventListener('keydown', function (e) {
    if (e.key !== 'Enter') return;
    if (e.target.id === 'nameInput' || e.target.id === 'codeInput') {
      e.preventDefault();
      ACTIONS.enter();
    }
  });

  /* ------------------------------ 测试钩子 ------------------------------ */

  window.__sk = {
    get state() { return S; },
    get ui() { return ui; },
    get profile() { return ui.profile; }
  };

  /* ------------------------------ 启动 ------------------------------ */

  (function boot() {
    var params = new URLSearchParams(location.search);
    var roomParam = params.get('room');
    if (roomParam && /^\d{4}$/.test(roomParam)) {
      ui.mode = 'join';
      ui.code = roomParam;
    }
    connect();
  })();
})();

































