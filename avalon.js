'use strict';

const crypto = require('crypto');

const CONFIG = {
  5: {
    good: ['merlin', 'percival', 'loyal'],
    evil: ['assassin', 'morgana'],
    teams: [2, 3, 2, 3, 3]
  },
  6: {
    good: ['merlin', 'percival', 'loyal', 'loyal'],
    evil: ['assassin', 'morgana'],
    teams: [2, 3, 4, 3, 4]
  },
  7: {
    good: ['merlin', 'percival', 'loyal', 'loyal'],
    evil: ['assassin', 'morgana', 'mordred'],
    teams: [2, 3, 3, 4, 4]
  },
  8: {
    good: ['merlin', 'percival', 'loyal', 'loyal', 'loyal'],
    evil: ['assassin', 'morgana', 'mordred'],
    teams: [3, 4, 3, 4, 4]
  },
  9: {
    good: ['merlin', 'percival', 'loyal', 'loyal', 'loyal', 'loyal'],
    evil: ['assassin', 'morgana', 'mordred'],
    teams: [3, 4, 4, 5, 5]
  },
  10: {
    good: ['merlin', 'percival', 'loyal', 'loyal', 'loyal', 'loyal'],
    evil: ['assassin', 'morgana', 'mordred', 'minion'],
    teams: [3, 4, 4, 5, 5]
  }
};

const ROLES = {
  merlin: { name: '梅林', icon: '🧙', faction: 'good' },
  percival: { name: '派西维尔', icon: '👁️', faction: 'good' },
  loyal: { name: '忠臣', icon: '🛡️', faction: 'good' },
  assassin: { name: '刺客', icon: '🗡️', faction: 'evil' },
  morgana: { name: '莫甘娜', icon: '🕯️', faction: 'evil' },
  mordred: { name: '莫德雷德', icon: '🖤', faction: 'evil' },
  minion: { name: '爪牙', icon: '👹', faction: 'evil' }
};

const WIN_POINTS = 3;
const MIN_PLAYERS = 5;
const MAX_PLAYERS = 10;
const MAX_REJECTS = 5;

function shuffle(list) {
  const arr = list.slice();
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    const t = arr[i];
    arr[i] = arr[j];
    arr[j] = t;
  }
  return arr;
}

function byId(room, id) {
  return room.players.find((p) => p.id === id) || null;
}

function nameOf(room, id) {
  const p = byId(room, id);
  return p ? p.name : '?';
}

function addLog(room, text, kind) {
  room.game.log.push({ id: crypto.randomUUID(), text, kind: kind || 'info', at: Date.now() });
  if (room.game.log.length > 80) room.game.log.shift();
}

function nextId(room, id) {
  const ids = room.players.map((p) => p.id).sort((a, b) => a - b);
  const i = ids.indexOf(id);
  return ids[(i + 1) % ids.length];
}

function requiredFails(n, questIndex) {
  return questIndex === 3 && n >= 7 ? 2 : 1;
}

function isEvil(role) {
  return ROLES[role].faction === 'evil';
}

function visionFor(room, player) {
  if (player.role === 'merlin') {
    return room.players.filter((p) => isEvil(p.role) && p.role !== 'mordred').map((p) => p.id);
  }
  if (player.role === 'percival') {
    return room.players.filter((p) => p.role === 'merlin' || p.role === 'morgana').map((p) => p.id);
  }
  if (isEvil(player.role)) {
    return room.players.filter((p) => isEvil(p.role) && p.id !== player.id).map((p) => p.id);
  }
  return [];
}

function begin(room) {
  const n = room.players.length;
  const cfg = CONFIG[n];
  if (!cfg) throw new Error('unsupported player count');

  room.round += 1;
  const roles = shuffle(cfg.good.concat(cfg.evil));
  room.players.forEach((p, i) => {
    p.role = roles[i];
    p.alive = true;
    p.ready = false;
  });

  const assassin = room.players.find((p) => p.role === 'assassin');
  room.phase = 'avReveal';
  room.game = {
    id: crypto.randomUUID(),
    round: room.round,
    questIndex: 0,
    teamSizes: cfg.teams.slice(),
    leaderId: null,
    rejects: 0,
    team: [],
    votes: {},
    voteRevealed: false,
    questVotes: {},
    questResults: [],
    successes: 0,
    fails: 0,
    assassinId: assassin ? assassin.id : null,
    log: [],
    lastVote: null,
    lastQuest: null,
    result: null
  };

  addLog(room, `阿瓦隆 ${n} 人局开始：好人 ${cfg.good.length} 人，坏人 ${cfg.evil.length} 人`, 'system');
  addLog(room, '看完身份后点确认，全部确认后随机产生第一位队长', 'system');
}

function ready(room, player) {
  if (room.phase !== 'avReveal') return '现在不能确认身份';
  player.ready = true;
  if (room.players.every((p) => p.ready)) {
    room.game.leaderId = room.players[Math.floor(Math.random() * room.players.length)].id;
    room.phase = 'avTeam';
    addLog(room, `全部确认，${nameOf(room, room.game.leaderId)} 成为第一任队长`, 'system');
    addLog(room, `第 1 轮任务需要 ${room.game.teamSizes[0]} 人上车`, 'system');
  }
  return null;
}

function handle(room, player, msg) {
  const g = room.game;
  if (!g) return '游戏还没开始';

  if (msg.type === 'avReady') return ready(room, player);

  if (msg.type === 'avTeam') {
    if (room.phase !== 'avTeam') return '现在不能提名';
    if (g.leaderId !== player.id) return '只有队长可以提名';
    const size = g.teamSizes[g.questIndex];
    const ids = Array.isArray(msg.team) ? msg.team.map(Number) : [];
    const unique = ids.filter((id, i) => ids.indexOf(id) === i);
    if (unique.length !== size) return `需要选择 ${size} 名队员`;
    if (!unique.every((id) => byId(room, id))) return '队员不存在';
    g.team = unique;
    g.votes = {};
    g.voteRevealed = false;
    g.lastVote = null;
    room.phase = 'avVote';
    addLog(room, `队长 ${player.name} 提名：${unique.map((id) => nameOf(room, id)).join('、')}`, 'system');
    return null;
  }

  if (msg.type === 'avVote') {
    if (room.phase !== 'avVote') return '现在不能投票';
    if (player.id in g.votes) return '你已经投过票了';
    g.votes[player.id] = !!msg.approve;
    if (Object.keys(g.votes).length >= room.players.length) resolveVote(room);
    return null;
  }

  if (msg.type === 'avQuest') {
    if (room.phase !== 'avQuest') return '现在不能执行任务';
    if (g.team.indexOf(player.id) < 0) return '你不在车上';
    if (player.id in g.questVotes) return '你已经出过任务牌';
    if (ROLES[player.role].faction === 'good' && msg.card !== 'success') {
      return '好人只能出成功';
    }
    if (msg.card !== 'success' && msg.card !== 'fail') return '任务牌无效';
    g.questVotes[player.id] = msg.card;
    if (g.team.every((id) => id in g.questVotes)) resolveQuest(room);
    return null;
  }

  if (msg.type === 'avAssassinate') {
    if (room.phase !== 'avAssassinate') return '现在不是刺杀阶段';
    if (player.id !== g.assassinId) return '只有刺客可以刺杀';
    const target = byId(room, msg.targetId);
    if (!target) return '目标不存在';
    const merlin = room.players.find((p) => p.role === 'merlin');
    const hit = merlin && target.id === merlin.id;
    addLog(
      room,
      `刺客刺杀了 ${target.name}，${hit ? '命中了梅林！' : '没有刺中梅林'}`,
      hit ? 'bad' : 'good'
    );
    finish(room, hit ? 'evil' : 'good', hit ? 'assassin' : 'miss');
    return null;
  }

  return '未知操作';
}

function resolveVote(room) {
  const g = room.game;
  const n = room.players.length;
  const approvals = Object.keys(g.votes).filter((id) => g.votes[id]).length;
  const rejects = n - approvals;
  const approved = approvals * 2 > n;

  g.voteRevealed = true;
  g.lastVote = { approvals, rejects, approved };

  if (approved) {
    room.phase = 'avQuest';
    g.questVotes = {};
    g.lastQuest = null;
    addLog(room, `组队通过（${approvals} 同意 / ${rejects} 反对），上车玩家开始执行任务`, 'good');
    return;
  }

  g.rejects += 1;
  addLog(room, `组队被否决（${approvals} 同意 / ${rejects} 反对），第 ${g.rejects} 次流车`, 'miss');

  if (g.rejects >= MAX_REJECTS) {
    addLog(room, '同一任务连续 5 次流车，坏人获胜', 'bad');
    finish(room, 'evil', 'rejects');
    return;
  }

  g.leaderId = nextId(room, g.leaderId);
  g.team = [];
  g.votes = {};
  g.voteRevealed = false;
  room.phase = 'avTeam';
  addLog(room, `${nameOf(room, g.leaderId)} 成为新队长`, 'system');
}

function resolveQuest(room) {
  const g = room.game;
  const fails = g.team.filter((id) => g.questVotes[id] === 'fail').length;
  const required = requiredFails(room.players.length, g.questIndex);
  const success = fails < required;

  g.questResults.push(success ? 'success' : 'fail');
  g.lastQuest = { index: g.questIndex, success };
  if (success) g.successes += 1;
  else g.fails += 1;

  addLog(
    room,
    `第 ${g.questIndex + 1} 轮任务${success ? '成功' : '失败'}`,
    success ? 'good' : 'bad'
  );

  if (g.fails >= 3) {
    addLog(room, '坏人完成了 3 次破坏，直接获胜', 'bad');
    finish(room, 'evil', 'quests');
    return;
  }
  if (g.successes >= 3) {
    room.phase = 'avAssassinate';
    addLog(room, '好人完成了 3 次任务，进入刺杀阶段', 'system');
    addLog(room, '刺客请选择要刺杀的人', 'system');
    return;
  }

  g.questIndex += 1;
  g.rejects = 0;
  g.leaderId = nextId(room, g.leaderId);
  g.team = [];
  g.votes = {};
  g.voteRevealed = false;
  g.questVotes = {};
  room.phase = 'avTeam';
  addLog(
    room,
    `第 ${g.questIndex + 1} 轮任务，需要 ${g.teamSizes[g.questIndex]} 人，${nameOf(room, g.leaderId)} 是队长`,
    'system'
  );
}

function finish(room, winner, reason) {
  const deltas = {};
  room.players.forEach((p) => {
    const good = !isEvil(p.role);
    if ((winner === 'good' && good) || (winner === 'evil' && !good)) {
      p.score += WIN_POINTS;
      deltas[p.id] = WIN_POINTS;
    }
  });

  const merlin = room.players.find((p) => p.role === 'merlin');
  room.phase = 'avResult';
  room.game.result = {
    winner,
    reason,
    deltas,
    merlinId: merlin ? merlin.id : null
  };
  addLog(room, winner === 'good' ? '好人胜利！' : '坏人胜利！', winner === 'good' ? 'good' : 'bad');
}

function stateFor(room, p) {
  const g = room.game;
  const reveal = room.phase === 'avResult';
  const n = room.players.length;
  const teamSize = g ? g.teamSizes[g.questIndex] : 0;
  const voteCount = g ? Object.keys(g.votes).length : 0;

  const players = room.players
    .slice()
    .sort((a, b) => a.id - b.id)
    .map((x) => ({
      id: x.id,
      name: x.name,
      alive: true,
      connected: x.connected,
      ready: x.ready,
      isHost: x.id === room.hostId,
      score: x.score,
      role: reveal ? x.role : null,
      delta: g && g.result && g.result.deltas ? g.result.deltas[x.id] || 0 : 0
    }));

  const me = p
    ? {
        id: p.id,
        name: p.name,
        role: p.role,
        faction: p.role ? ROLES[p.role].faction : null,
        vision: p.role ? visionFor(room, p) : [],
        ready: p.ready,
        score: p.score,
        isHost: p.id === room.hostId,
        isLeader: !!g && g.leaderId === p.id,
        isAssassin: !!g && g.assassinId === p.id,
        hasVoted: !!g && p.id in g.votes,
        hasQuestVoted: !!g && p.id in g.questVotes,
        canNominate: room.phase === 'avTeam' && !!g && g.leaderId === p.id,
        canVote: room.phase === 'avVote' && !!g && !(p.id in g.votes),
        canQuest:
          room.phase === 'avQuest' && !!g && g.team.indexOf(p.id) >= 0 && !(p.id in g.questVotes),
        canAssassinate: room.phase === 'avAssassinate' && !!g && g.assassinId === p.id
      }
    : null;

  return {
    type: 'state',
    state: {
      code: room.code,
      phase: room.phase,
      hostId: room.hostId,
      gameType: 'avalon',
      minPlayers: MIN_PLAYERS,
      maxPlayers: MAX_PLAYERS,
      me,
      players,
      game: g
        ? { id: g.id, round: g.round, log: g.log, result: g.result }
        : null,
      av: g
        ? {
            round: g.round,
            questIndex: g.questIndex,
            teamSize,
            teamSizes: g.teamSizes,
            leaderId: g.leaderId,
            rejects: g.rejects,
            maxRejects: MAX_REJECTS,
            team: g.team,
            teamNames: g.team.map((id) => nameOf(room, id)),
            voteCount,
            voterCount: n,
            voteRevealed: g.voteRevealed,
            votes: g.voteRevealed ? g.votes : null,
            questResults: g.questResults,
            successes: g.successes,
            fails: g.fails,
            lastVote: g.lastVote,
            lastQuest: g.lastQuest,
            log: g.log,
            result: g.result
          }
        : null
    }
  };
}

module.exports = {
  CONFIG,
  ROLES,
  MIN_PLAYERS,
  MAX_PLAYERS,
  begin,
  handle,
  stateFor,
  requiredFails
};


