'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { WebSocketServer } = require('ws');
const avalon = require('./avalon');

const PORT = Number(process.env.PORT) || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');

const MIN_PLAYERS = 6;
const MAX_PLAYERS = 8;
const MAX_VOTE_ROUNDS = 3;
const ROOM_TTL_MS = 8 * 60 * 60 * 1000;

const ACTIONS = [
  { emoji: '🧨', text: '放鞭炮' },
  { emoji: '🏮', text: '贴对联' },
  { emoji: '🦵', text: '翘二郎腿' },
  { emoji: '✌️', text: '比耶' },
  { emoji: '👃', text: '摸鼻子' },
  { emoji: '😉', text: '眨左眼' },
  { emoji: '👏', text: '连拍三下手' },
  { emoji: '🤫', text: '食指放嘴边' },
  { emoji: '💃', text: '原地转一圈' },
  { emoji: '🥢', text: '假装夹菜' },
  { emoji: '📸', text: '假装自拍' },
  { emoji: '🫡', text: '敬个礼' },
  { emoji: '🤌', text: '搓搓手指' },
  { emoji: '🐟', text: '学鱼嘴' },
  { emoji: '🎤', text: '假装拿麦克风' },
  { emoji: '☂️', text: '假装撑伞' },
  { emoji: '💇', text: '捋一下头发' },
  { emoji: '🕺', text: '抖两下肩膀' },
  { emoji: '👞', text: '跺一下脚' },
  { emoji: '🍵', text: '假装喝茶' },
  { emoji: '🪑', text: '拍一下椅子' },
  { emoji: '📞', text: '假装接电话' }
];

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json'
};

const rooms = new Map();

/* ---------------------------------- 工具 ---------------------------------- */

function randInt(max) {
  return Math.floor(Math.random() * max);
}

function pick(list) {
  return list[randInt(list.length)];
}

function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = randInt(i + 1);
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

function weightedPick(list, weightFn, excludeIds) {
  const excluded = excludeIds || [];
  const pool = list.filter((p) => excluded.indexOf(p.id) < 0);
  if (!pool.length) return null;
  const weights = pool.map((p) => Math.max(0.001, weightFn(p)));
  const total = weights.reduce((a, b) => a + b, 0);
  let r = Math.random() * total;
  for (let i = 0; i < pool.length; i++) {
    r -= weights[i];
    if (r <= 0) return pool[i];
  }
  return pool[pool.length - 1];
}

function makeCode() {
  for (let i = 0; i < 800; i++) {
    const code = String(1000 + randInt(9000));
    if (!rooms.has(code)) return code;
  }
  return String(Date.now()).slice(-4);
}

function cleanName(raw) {
  if (typeof raw !== 'string') return '';
  return raw.replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 10);
}

function byId(room, id) {
  return room.players.find((p) => p.id === id) || null;
}

function send(ws, payload) {
  if (!ws || ws.readyState !== 1) return;
  try {
    ws.send(JSON.stringify(payload));
  } catch (e) {
    /* ignore */
  }
}

function fail(ws, message) {
  send(ws, { type: 'error', message });
}

function addLog(room, text, kind) {
  if (!room.game) return;
  const entry = { id: crypto.randomUUID(), text, kind: kind || 'info', at: Date.now() };
  room.game.log.push(entry);
  if (room.game.log.length > 60) room.game.log.shift();
}

function newPlayer(room, name) {
  const id = room.players.reduce((max, p) => Math.max(max, p.id), 0) + 1;
  return {
    id,
    name,
    token: crypto.randomUUID(),
    role: null,
    alive: true,
    score: 0,
    ready: false,
    connected: true,
    ws: null,
    bossCount: 0,
    killerCount: 0,
    targetCount: 0,
    dryRounds: 0,
    lastSpecialRound: 0,
    lastTargetRound: 0
  };
}

/* --------------------------------- 静态服务 -------------------------------- */

function serveStatic(req, res) {
  let urlPath;
  try {
    urlPath = decodeURIComponent((req.url || '/').split('?')[0]);
  } catch (e) {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  if (urlPath === '/' || urlPath === '') urlPath = '/index.html';

  const filePath = path.normalize(path.join(PUBLIC_DIR, urlPath));
  if (!filePath.startsWith(PUBLIC_DIR + path.sep) && filePath !== PUBLIC_DIR) {
    res.writeHead(403);
    res.end('Forbidden');
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404');
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    const compressible = ['.html', '.css', '.js', '.json', '.svg'].indexOf(ext) >= 0;
    const acceptsGzip = /\bgzip\b/.test(req.headers['accept-encoding'] || '');

    if (compressible && acceptsGzip) {
      fs.readFile(filePath, (readErr, buf) => {
        if (readErr) {
          res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('500');
          return;
        }
        const gz = zlib.gzipSync(buf, { level: 6 });
        res.writeHead(200, {
          'Content-Type': MIME[ext] || 'application/octet-stream',
          'Cache-Control': 'no-cache',
          'Content-Encoding': 'gzip',
          'Vary': 'Accept-Encoding',
          'Content-Length': gz.length,
          'X-Content-Type-Options': 'nosniff'
        });
        res.end(gz);
      });
      return;
    }

    res.writeHead(200, {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': 'no-cache',
      'X-Content-Type-Options': 'nosniff'
    });
    fs.createReadStream(filePath).pipe(res);
  });
}

const server = http.createServer((req, res) => {
  if (req.url === '/health') {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('ok');
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('Method Not Allowed');
    return;
  }
  serveStatic(req, res);
});

const wss = new WebSocketServer({ server });

/* ------------------------------- 状态与广播 ------------------------------- */

function eligibleVoters(room) {
  return room.players.filter((p) => p.alive && p.role !== 'killer');
}

function voteCandidates(room) {
  const tie = room.game && room.game.tieCandidates;
  return room.players
    .filter((p) => p.alive && (!tie || tie.includes(p.id)))
    .map((p) => p.id);
}

function stateFor(room, p) {
  if (room.gameType === 'avalon') return avalon.stateFor(room, p);
  const g = room.game;
  const revealAll = room.phase === 'result';

  const players = room.players
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((x) => ({
      id: x.id,
      name: x.name,
      alive: x.alive,
      score: x.score,
      connected: x.connected,
      ready: x.ready,
      isHost: x.id === room.hostId,
      role: revealAll ? x.role : null,
      delta: g && g.result && g.result.deltas ? g.result.deltas[x.id] || 0 : 0
    }));

  const voters = eligibleVoters(room);
  const votedCount = g ? Object.keys(g.votes || {}).length : 0;

  return {
    type: 'state',
    state: {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      gameType: 'killer',
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      me: p
        ? {
            id: p.id,
            name: p.name,
            role: p.role,
            alive: p.alive,
            score: p.score,
            ready: p.ready,
            isHost: p.id === room.hostId,
            action:
              g && (p.role === 'boss' || p.role === 'killer') && room.phase !== 'result'
                ? g.action
                : null,
            target:
              g && p.role === 'boss' && (room.phase === 'hunting' || room.phase === 'reveal')
                ? g.targetId
                : null,
            shotsLeft: g && p.role === 'killer' ? g.shotsLeft : null,
            canVote: room.phase === 'voting' && voters.some((v) => v.id === p.id),
            hasVoted: !!(g && g.votes && g.votes[p.id]),
            vote: g && g.votes ? g.votes[p.id] || null : null
          }
        : null,
      players,
      game: g
        ? {
            id: g.id,
            round: g.round,
            required: g.required,
            kills: g.kills,
            shots: g.shots,
            shotsLeft: g.shotsLeft,
            log: g.log,
            voteRound: g.voteRound,
            tieCandidates: g.tieCandidates,
            votedCount,
            voterCount: voters.length,
            lastShot: g.lastShot || null,
            result: g.result
          }
        : null
    }
  };
}

function broadcast(room) {
  room.lastActivity = Date.now();
  room.players.forEach((p) => {
    if (p.connected && p.ws) send(p.ws, stateFor(room, p));
  });
}

function findRoomBySocket(ws) {
  if (!ws.meta) return null;
  const room = rooms.get(ws.meta.code);
  if (!room) return null;
  const player = byId(room, ws.meta.pid);
  if (!player) return null;
  return { room, player };
}

/* --------------------------------- 游戏流程 -------------------------------- */

function pickTarget(room) {
  const g = room.game;
  const civs = room.players.filter((p) => p.alive && p.role === 'civ');
  if (!civs.length) return null;

  let pool = civs.filter((p) => g.targetHistory.indexOf(p.id) < 0);
  if (!pool.length) pool = civs;

  const target = weightedPick(pool, (p) => {
    let w = 1 / (1 + p.targetCount * 1.1);
    if (p.lastTargetRound === room.round - 1) w *= 0.4;
    if (p.targetCount === 0) w *= 1.5;
    return w;
  });
  if (!target) return null;

  target.targetCount += 1;
  target.lastTargetRound = room.round;
  g.targetHistory.push(target.id);
  return target.id;
}

function specialWeight(p, kind, round) {
  const count = kind === 'boss' ? p.bossCount : p.killerCount;
  let w = 1 / (1 + count * 1.2);
  w *= 1 + (p.dryRounds || 0) * 1.1;
  if (p.lastSpecialRound === round - 1) w *= 0.3;
  return w;
}

function beginGame(room) {
  const n = room.players.length;
  const required = n - 5;

  room.round += 1;
  const round = room.round;

  const forced = room.players
    .filter((p) => (p.dryRounds || 0) >= 2)
    .sort((a, b) => (b.dryRounds || 0) - (a.dryRounds || 0));

  let boss = forced[0] || null;
  let killer = forced[1] || null;

  if (!boss) {
    boss = weightedPick(room.players, (p) => specialWeight(p, 'boss', round));
  }
  if (!killer) {
    killer = weightedPick(
      room.players,
      (p) => specialWeight(p, 'killer', round),
      boss ? [boss.id] : []
    );
  }

  room.players.forEach((p) => {
    p.role = p.id === boss.id ? 'boss' : p.id === killer.id ? 'killer' : 'civ';
    p.alive = true;
    p.ready = false;
    if (p.id === boss.id || p.id === killer.id) p.dryRounds = 0;
    else p.dryRounds = (p.dryRounds || 0) + 1;
  });
  boss.bossCount += 1;
  boss.lastSpecialRound = round;
  killer.killerCount += 1;
  killer.lastSpecialRound = round;

  room.phase = 'reveal';
  room.game = {
    id: crypto.randomUUID(),
    round,
    required,
    shots: required + 1,
    shotsLeft: required + 1,
    kills: 0,
    targetId: null,
    votes: {},
    voteRound: 1,
    tieCandidates: null,
    action: pick(ACTIONS),
    log: [],
    lastShot: null,
    targetHistory: [],
    result: null
  };
  room.game.targetId = pickTarget(room);

  addLog(
    room,
    `第 ${room.round} 局开始：${n} 人局，杀手需要击杀 ${required} 人，共 ${required + 1} 颗子弹`,
    'system'
  );
}

function startVoting(room) {
  room.phase = 'voting';
  room.game.votes = {};
  room.game.voteRound = 1;
  room.game.tieCandidates = null;
  addLog(room, '目标全部完成，进入最终投票', 'system');
  addLog(room, '活着的平民和 BOSS 各有一票，杀手没有投票权', 'system');
}

function finishGame(room, winner, votedId, tally) {
  const deltas = {};
  room.players.forEach((p) => {
    if (winner === 'civ' && p.role === 'civ') {
      p.score += 2;
      deltas[p.id] = 2;
    } else if (winner === 'boss' && (p.role === 'boss' || p.role === 'killer')) {
      p.score += 3;
      deltas[p.id] = 3;
    }
  });

  room.phase = 'result';
  room.game.result = {
    winner,
    votedId: votedId || null,
    tally: tally || {},
    deltas
  };

  if (winner === 'civ') {
    addLog(room, '平民胜利！所有平民 +2 分', 'good');
  } else {
    addLog(room, 'BOSS 胜利！BOSS 和杀手各 +3 分', 'bad');
  }
}

function resolveVotes(room) {
  const g = room.game;
  const counts = {};
  Object.keys(g.votes).forEach((voterId) => {
    const targetId = g.votes[voterId];
    if (!targetId) return;
    counts[targetId] = (counts[targetId] || 0) + 1;
  });

  const entries = Object.keys(counts).map((id) => ({ id: Number(id), n: counts[id] }));
  let max = 0;
  entries.forEach((e) => {
    if (e.n > max) max = e.n;
  });
  const leaders = entries.filter((e) => e.n === max).map((e) => e.id);

  if (!leaders.length) {
    addLog(room, '没有人完成投票，本轮作废', 'bad');
    finishGame(room, 'boss', null, counts);
    return;
  }

  if (leaders.length === 1) {
    const voted = byId(room, leaders[0]);
    const winner = voted && voted.role === 'boss' ? 'civ' : 'boss';
    addLog(room, `投票结果：${voted ? voted.name : '?'} 被放逐`, 'system');
    finishGame(room, winner, leaders[0], counts);
    return;
  }

  const names = leaders.map((id) => (byId(room, id) || {}).name || '?').join('、');
  if (g.voteRound >= MAX_VOTE_ROUNDS) {
    addLog(room, `连续 ${g.voteRound} 轮平票（${names}），无人被放逐`, 'bad');
    finishGame(room, 'boss', null, counts);
    return;
  }

  g.voteRound += 1;
  g.tieCandidates = leaders;
  g.votes = {};
  addLog(room, `平票：${names}，重新投票（第 ${g.voteRound} 轮）`, 'system');
}

/* --------------------------------- 消息处理 -------------------------------- */

function attach(ws, room, player) {
  if (player.ws && player.ws !== ws) {
    try {
      player.ws.close();
    } catch (e) {
      /* ignore */
    }
  }
  ws.meta = { code: room.code, pid: player.id };
  player.ws = ws;
  player.connected = true;
  player.token = player.token || crypto.randomUUID();
  room.lastActivity = Date.now();
}

function handleMessage(ws, raw) {
  let msg;
  try {
    msg = JSON.parse(raw.toString());
  } catch (e) {
    return fail(ws, '消息格式错误');
  }
  if (!msg || typeof msg.type !== 'string') return fail(ws, '消息格式错误');

  try {
    switch (msg.type) {
      case 'create':
        return handleCreate(ws, msg.name, msg.token, msg.game);
      case 'join':
        return handleJoin(ws, msg.code, msg.name, msg.token);
      case 'reconnect':
        return handleReconnect(ws, msg.code, msg.token);
      case 'start':
        return handleStart(ws);
      case 'ready':
        return handleReady(ws);
      case 'avReady':
      case 'avTeam':
      case 'avVote':
      case 'avQuest':
      case 'avAssassinate':
        return handleAvalon(ws, msg);
      case 'kill':
        return handleKill(ws, Number(msg.targetId));
      case 'vote':
        return handleVote(ws, Number(msg.targetId));
      case 'skipOffline':
        return handleSkipOffline(ws);
      case 'nextRound':
        return handleNextRound(ws);
      case 'leave':
        return handleLeave(ws);
      default:
        return fail(ws, '未知操作');
    }
  } catch (e) {
    console.error('handler error', e);
    fail(ws, '服务器处理出错，请重试');
  }
}

function handleCreate(ws, rawName, token, game) {
  const name = cleanName(rawName);
  if (!name) return fail(ws, '请输入昵称');
  const gameType = game === 'avalon' ? 'avalon' : 'killer';

  const code = makeCode();
  const room = {
    code,
    hostId: 0,
    phase: 'lobby',
    gameType,
    players: [],
    game: null,
    round: 0,
    lastActivity: Date.now()
  };
  rooms.set(code, room);

  const player = newPlayer(room, name);
  if (token) player.token = token;
  room.players.push(player);
  room.hostId = player.id;
  attach(ws, room, player);
  broadcast(room);
  send(ws, {
    type: 'joined',
    code: room.code,
    token: player.token,
    playerId: player.id,
    isHost: true
  });
}

function handleJoin(ws, rawCode, rawName, token) {
  if (ws.meta) return fail(ws, '你已经在房间里了');
  const code = String(rawCode || '').trim();
  const name = cleanName(rawName);
  if (!name) return fail(ws, '请输入昵称');

  const room = rooms.get(code);
  if (!room) return fail(ws, '房间不存在，检查一下房间号');
  if (room.phase !== 'lobby') return fail(ws, '游戏已经开始了');
  const maxPlayers = room.gameType === 'avalon' ? avalon.MAX_PLAYERS : MAX_PLAYERS;
  if (room.players.length >= maxPlayers) {
    return fail(ws, `房间满了（最多 ${maxPlayers} 人）`);
  }
  if (room.players.some((p) => p.name === name)) return fail(ws, '这个昵称已经有人用了');

  const player = newPlayer(room, name);
  if (token) player.token = token;
  room.players.push(player);
  attach(ws, room, player);
  broadcast(room);
  send(ws, {
    type: 'joined',
    code: room.code,
    token: player.token,
    playerId: player.id,
    isHost: false
  });
}

function handleReconnect(ws, rawCode, token) {
  const code = String(rawCode || '').trim();
  const room = rooms.get(code);
  if (!room || !token) return fail(ws, '找不到原来的房间');
  const player = room.players.find((p) => p.token === token);
  if (!player) return fail(ws, '找不到原来的房间');

  attach(ws, room, player);
  broadcast(room);
  send(ws, {
    type: 'joined',
    code: room.code,
    token: player.token,
    playerId: player.id,
    isHost: player.id === room.hostId
  });
}

function handleStart(ws) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  if (room.hostId !== player.id) return fail(ws, '只有房主可以开始');
  if (room.phase !== 'lobby') return fail(ws, '现在不能开始');

  const min = room.gameType === 'avalon' ? avalon.MIN_PLAYERS : MIN_PLAYERS;
  const max = room.gameType === 'avalon' ? avalon.MAX_PLAYERS : MAX_PLAYERS;
  if (room.players.length < min) return fail(ws, `至少需要 ${min} 人`);
  if (room.players.length > max) return fail(ws, `最多 ${max} 人`);
  if (!room.players.every((p) => p.connected)) return fail(ws, '有玩家掉线了，等他们回来再开始');

  if (room.gameType === 'avalon') avalon.begin(room);
  else beginGame(room);
  broadcast(room);
}

function handleAvalon(ws, msg) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  if (room.gameType !== 'avalon') return fail(ws, '这个房间不是阿瓦隆');
  const err = avalon.handle(room, player, msg);
  if (err) return fail(ws, err);
  broadcast(room);
}

function handleReady(ws) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  if (room.gameType !== 'killer') return fail(ws, '这个房间不是笨蛋杀手');
  if (room.phase !== 'reveal') return;
  player.ready = true;

  const allReady = room.players.every((p) => p.ready);
  if (allReady) {
    room.phase = 'hunting';
    addLog(room, '所有身份已确认，开始互认与猎杀', 'system');
  }
  broadcast(room);
}

function handleKill(ws, targetId) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  const g = room.game;

  if (room.phase !== 'hunting' || !g) return fail(ws, '现在不能杀人');
  if (player.role !== 'killer') return fail(ws, '只有杀手可以动手');
  if (!player.alive) return fail(ws, '你已经出局了');

  const target = byId(room, targetId);
  if (!target || !target.alive) return fail(ws, '这个玩家不在场上');
  if (target.id === player.id) return fail(ws, '不能杀自己');

  const correct = target.id === g.targetId;
  g.shotsLeft -= 1;

  if (correct) {
    target.alive = false;
    g.kills += 1;
    addLog(
      room,
      `杀手击杀了 ${target.name}，目标 ${g.kills}/${g.required}，还剩 ${g.shotsLeft} 颗子弹`,
      'hit'
    );
    if (g.kills >= g.required) {
      startVoting(room);
    } else if (g.shotsLeft <= 0) {
      addLog(room, '子弹耗尽，杀手没能完成目标', 'bad');
      finishGame(room, 'civ', null, {});
    } else {
      g.targetId = pickTarget(room);
    }
  } else {
    addLog(
      room,
      `杀手杀错了：${target.name} 平安无事，还剩 ${g.shotsLeft} 颗子弹`,
      'miss'
    );
    if (g.shotsLeft <= 0) {
      addLog(room, '子弹耗尽，杀手没能完成目标', 'bad');
      finishGame(room, 'civ', null, {});
    }
  }

  g.lastShot = {
    kind: correct ? 'hit' : 'miss',
    targetId: target.id,
    name: target.name,
    kills: g.kills,
    required: g.required,
    shotsLeft: g.shotsLeft,
    at: Date.now()
  };

  broadcast(room);
}

function handleVote(ws, targetId) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  const g = room.game;

  if (room.phase !== 'voting' || !g) return fail(ws, '现在不是投票时间');
  if (!player.alive) return fail(ws, '出局的人不能投票');
  if (player.role === 'killer') return fail(ws, '杀手没有投票权');
  if (g.votes[player.id]) return fail(ws, '你已经投过票了');

  const candidates = voteCandidates(room);
  if (!candidates.includes(targetId)) return fail(ws, '不能投这个人');
  if (targetId === player.id) return fail(ws, '不能投自己');

  g.votes[player.id] = targetId;
  const voters = eligibleVoters(room);
  const done = voters.every((v) => g.votes[v.id]);
  if (done) resolveVotes(room);

  broadcast(room);
}

function handleSkipOffline(ws) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  if (room.hostId !== player.id) return fail(ws, '只有房主可以操作');
  if (room.gameType !== 'killer') return fail(ws, '阿瓦隆暂不支持跳过');
  if (room.phase !== 'voting' && room.phase !== 'reveal') return fail(ws, '现在不能跳过');

  if (room.phase === 'reveal') {
    room.players.forEach((p) => {
      if (!p.connected) p.ready = true;
    });
    if (room.players.every((p) => p.ready)) {
      room.phase = 'hunting';
      addLog(room, '所有身份已确认，开始互认与猎杀', 'system');
    }
    broadcast(room);
    return;
  }

  const voters = eligibleVoters(room);
  let skipped = 0;
  voters.forEach((v) => {
    if (!v.connected && !room.game.votes[v.id]) {
      room.game.votes[v.id] = null;
      skipped += 1;
    }
  });
  if (skipped) addLog(room, `${skipped} 位离线玩家被跳过`, 'system');

  if (voters.every((v) => v.id in room.game.votes)) resolveVotes(room);
  broadcast(room);
}

function handleNextRound(ws) {
  const ref = findRoomBySocket(ws);
  if (!ref) return fail(ws, '你不在房间里');
  const { room, player } = ref;
  if (room.hostId !== player.id) return fail(ws, '只有房主可以开始下一局');
  if (room.phase !== 'result' && room.phase !== 'avResult') return fail(ws, '这一局还没结束');

  const min = room.gameType === 'avalon' ? avalon.MIN_PLAYERS : MIN_PLAYERS;
  if (room.players.length < min) return fail(ws, `至少需要 ${min} 人`);
  if (!room.players.every((p) => p.connected)) return fail(ws, '有玩家掉线了');

  if (room.gameType === 'avalon') avalon.begin(room);
  else beginGame(room);
  broadcast(room);
}

function handleLeave(ws) {
  const ref = findRoomBySocket(ws);
  if (!ref) return;
  const { room, player } = ref;
  if (room.phase !== 'lobby' && room.phase !== 'result' && room.phase !== 'avResult') {
    return fail(ws, '游戏进行中不能离开');
  }
  room.players = room.players.filter((p) => p.id !== player.id);
  ws.meta = null;
  if (room.hostId === player.id) {
    const next = room.players.find((p) => p.connected && p.ws);
    room.hostId = next ? next.id : 0;
  }
  if (!room.players.length) {
    rooms.delete(room.code);
  } else {
    broadcast(room);
  }
  send(ws, { type: 'left' });
}

/* -------------------------------- 连接生命周期 ------------------------------- */

function handleClose(ws) {
  const ref = findRoomBySocket(ws);
  if (!ref) return;
  const { room, player } = ref;
  if (player.ws === ws) {
    player.connected = false;
    player.ws = null;
  }
  ws.meta = null;

  if (!player.connected && room.hostId === player.id) {
    const next = room.players.find((p) => p.connected && p.ws && p.id !== player.id);
    if (next) room.hostId = next.id;
  }
  broadcast(room);
}

wss.on('connection', (ws) => {
  ws.isAlive = true;
  ws.on('pong', () => {
    ws.isAlive = true;
  });
  ws.on('message', (raw) => handleMessage(ws, raw));
  ws.on('close', () => handleClose(ws));
  ws.on('error', () => {
    /* ignore */
  });
});

setInterval(() => {
  wss.clients.forEach((ws) => {
    if (ws.isAlive === false) {
      try {
        ws.terminate();
      } catch (e) {
        /* ignore */
      }
      return;
    }
    ws.isAlive = false;
    try {
      ws.ping();
    } catch (e) {
      /* ignore */
    }
  });
}, 30000);

setInterval(() => {
  const now = Date.now();
  rooms.forEach((room, code) => {
    const anyConnected = room.players.some((p) => p.connected);
    if (!anyConnected && now - room.lastActivity > 10 * 60 * 1000) {
      rooms.delete(code);
    } else if (now - room.lastActivity > ROOM_TTL_MS) {
      rooms.delete(code);
    }
  });
}, 60000).unref();

server.listen(PORT, '0.0.0.0', () => {
  console.log(`笨蛋杀手 server listening on http://0.0.0.0:${PORT}`);
});



