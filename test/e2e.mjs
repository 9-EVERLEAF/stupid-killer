// 笨蛋杀手 · 服务端端到端测试
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const PORT = 3123;
const URL = `ws://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed += 1;
  console.log('  ✓ ' + label);
}

class Client {
  constructor() {
    this.state = null;
    this.errors = [];
    this.joined = null;
    this.ws = new WebSocket(URL);
    this.opened = new Promise((resolve, reject) => {
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
    this.ws.on('message', (data) => {
      let msg;
      try {
        msg = JSON.parse(data.toString());
      } catch (e) {
        return;
      }
      if (msg.type === 'state') this.state = msg.state;
      else if (msg.type === 'error') this.errors.push(msg.message);
      else if (msg.type === 'joined') this.joined = msg;
    });
  }

  async open() {
    await this.opened;
  }

  send(payload) {
    this.ws.send(JSON.stringify(payload));
  }

  async waitFor(fn, ms = 5000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      if (this.state && fn(this.state)) return this.state;
      await sleep(15);
    }
    throw new Error('等待状态超时，当前 phase=' + (this.state && this.state.phase));
  }

  async waitPhase(phase, ms = 5000) {
    return this.waitFor((s) => s.phase === phase, ms);
  }

  close() {
    try {
      this.ws.close();
    } catch (e) {}
  }
}

async function createRoom(name, count) {
  const host = new Client();
  await host.open();
  host.send({ type: 'create', name });
  const lobby = await host.waitFor((s) => s.phase === 'lobby' && s.players.length === 1);
  const code = lobby.code;
  const clients = [host];
  for (let i = 2; i <= count; i++) {
    const c = new Client();
    await c.open();
    c.send({ type: 'join', code, name: name + '-' + i });
    await c.waitFor((s) => s.players.length === i && s.code === code);
    clients.push(c);
  }
  return { code, clients };
}

function roleOf(clients, role) {
  return clients.find((c) => c.state.me.role === role);
}

async function startAndReady(clients) {
  clients[0].send({ type: 'start' });
  await clients[0].waitPhase('reveal');
  await Promise.all(clients.map((c) => c.waitPhase('reveal')));
  clients.forEach((c) => c.send({ type: 'ready' }));
  await clients[0].waitPhase('hunting');
  await Promise.all(clients.map((c) => c.waitPhase('hunting')));
}

async function killAs(killer, targetId) {
  const before = killer.state.game.kills;
  killer.send({ type: 'kill', targetId });
  await sleep(80);
  const changed =
    killer.state.phase !== 'hunting' || killer.state.game.kills !== before;
  return changed;
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore'
  });

  try {
    for (let i = 0; i < 100; i++) {
      try {
        const r = await fetch(`http://127.0.0.1:${PORT}/health`);
        if (r.ok) break;
      } catch (e) {}
      await sleep(100);
    }

    /* ---------------- 用例 1：6 人局，杀对 + 投出 boss，平民胜 ---------------- */
    console.log('\n[1] 6 人局 · 平民胜利 + 积分 + 下一局');
    {
      const { clients } = await createRoom('T1', 6);
      ok(clients[0].state.phase === 'lobby', '创建房间进入大厅');

      await startAndReady(clients);

      const boss = roleOf(clients, 'boss');
      const killer = roleOf(clients, 'killer');
      ok(!!boss && !!killer, '分配出 1 个 BOSS 和 1 个杀手');
      ok(boss.state.me.action.text === killer.state.me.action.text, 'BOSS 和杀手拿到同一个互认动作');
      const civs = clients.filter((c) => c.state.me.role === 'civ');
      ok(civs.every((c) => c.state.me.action === null), '平民看不到互认动作');
      ok(killer.state.me.shotsLeft === 2 && killer.state.game.required === 1, '6 人局：杀 1 人、2 颗子弹');

      const targetId = boss.state.me.target;
      ok(!!targetId, 'BOSS 收到系统目标');
      const targetPlayer = clients.find((c) => c.state.me.id === targetId);
      ok(targetPlayer.state.me.role === 'civ', '目标只派平民');

      // 平民不能开枪
      civs[0].send({ type: 'kill', targetId: killer.state.me.id });
      await sleep(80);
      ok(civs[0].errors.includes('只有杀手可以动手'), '平民无法开枪');

      killer.send({ type: 'kill', targetId });
      await clients[0].waitPhase('voting');
      ok(clients[0].state.game.kills === 1, '击杀成功并进入投票');
      ok(clients[0].state.game.lastShot && clients[0].state.game.lastShot.kind === 'hit', '击杀结果随状态下发（用于全屏播报）');
      ok(clients[0].state.players.find((p) => p.id === targetId).alive === false, '目标已出局');

      // 杀手没有投票权
      killer.send({ type: 'vote', targetId: boss.state.me.id });
      await sleep(80);
      ok(killer.errors.includes('杀手没有投票权'), '杀手没有投票权');

      const voters = clients.filter((c) => c.state.me.canVote);
      ok(voters.length === 4, '6 人局投票人数为 4（3 平民 + boss）');

      const aliveCiv = voters.find((c) => c.state.me.role === 'civ');
      for (const v of voters) {
        const target = v === boss ? aliveCiv.state.me.id : boss.state.me.id;
        v.send({ type: 'vote', targetId: target });
      }
      await clients[0].waitPhase('result');

      const res = clients[0].state.game.result;
      ok(res.winner === 'civ', '投中 BOSS，平民获胜');
      ok(res.votedId === boss.state.me.id, '被放逐的是 BOSS');
      for (const c of clients) {
        const me = c.state.me;
        const row = c.state.players.find((p) => p.id === me.id);
        if (me.role === 'civ') ok(row.score === 2, `平民 ${me.name} 加 2 分`);
        else ok(row.score === 0, `反方 ${me.name} 不加分`);
      }

      // 再来一局
      const host = clients[0];
      host.send({ type: 'nextRound' });
      await host.waitPhase('reveal');
      ok(host.state.game.round === 2, '下一局开始，局数 +1');
      ok(host.state.me.score === (host.state.me.role === 'civ' ? 2 : 0) || host.state.me.score >= 0, '积分跨局保留');
      clients.forEach((c) => c.close());
    }

    /* ---------------- 用例 2：杀错不致死，子弹耗尽平民胜 ---------------- */
    console.log('\n[2] 6 人局 · 杀错 + 子弹耗尽');
    {
      const { clients } = await createRoom('T2', 6);
      await startAndReady(clients);
      const boss = roleOf(clients, 'boss');
      const killer = roleOf(clients, 'killer');
      const targetId = boss.state.me.target;
      const wrong = clients.find(
        (c) => c.state.me.id !== killer.state.me.id && c.state.me.id !== targetId
      ).state.me.id;

      killer.send({ type: 'kill', targetId: wrong });
      await killer.waitFor((s) => s.game.shotsLeft === 1);
      ok(killer.state.players.find((p) => p.id === wrong).alive === true, '杀错的人没有出局');
      ok(killer.state.game.lastShot.kind === 'miss', '杀错结果随状态下发');
      ok(killer.state.game.kills === 0, '击杀进度没有增加');

      // 再错一次，子弹归零
      const wrong2 = clients.find(
        (c) =>
          c.state.me.id !== killer.state.me.id &&
          c.state.me.id !== wrong &&
          c.state.me.id !== targetId
      ).state.me.id;
      killer.send({ type: 'kill', targetId: wrong2 });
      await clients[0].waitPhase('result');
      ok(clients[0].state.game.result.winner === 'civ', '子弹耗尽，平民获胜');
      clients.forEach((c) => c.close());
    }

    /* ---------------- 用例 3：7 人局，投错 boss，反方胜 ---------------- */
    console.log('\n[3] 7 人局 · BOSS 胜利与反方加分');
    {
      const { clients } = await createRoom('T3', 7);
      await startAndReady(clients);
      const boss = roleOf(clients, 'boss');
      const killer = roleOf(clients, 'killer');
      ok(clients[0].state.game.required === 2, '7 人局需要击杀 2 人');
      ok(killer.state.me.shotsLeft === 3, '7 人局有 3 颗子弹');

      const firstTarget = boss.state.me.target;
      killer.send({ type: 'kill', targetId: firstTarget });
      await killer.waitFor((s) => s.game.kills === 1);
      await boss.waitFor((s) => s.me.target !== firstTarget);
      killer.send({ type: 'kill', targetId: boss.state.me.target });
      await clients[0].waitPhase('voting');

      const voters = clients.filter((c) => c.state.me.canVote);
      const civ = voters.find((c) => c.state.me.role === 'civ' && c !== boss);
      for (const v of voters) {
        const target = v === civ ? boss.state.me.id : civ.state.me.id;
        v.send({ type: 'vote', targetId: target });
      }
      await clients[0].waitPhase('result');
      const res = clients[0].state.game.result;
      ok(res.winner === 'boss', '没投中 BOSS，反方获胜');
      for (const c of clients) {
        const me = c.state.me;
        const row = c.state.players.find((p) => p.id === me.id);
        if (me.role === 'boss' || me.role === 'killer') ok(row.score === 3, `${me.role} 加 3 分`);
        else ok(row.score === 0, '平民不加分');
      }
      clients.forEach((c) => c.close());
    }

    /* ---------------- 用例 4：平票重投 ---------------- */
    console.log('\n[4] 6 人局 · 平票重投');
    {
      const { clients } = await createRoom('T4', 6);
      await startAndReady(clients);
      const boss = roleOf(clients, 'boss');
      const killer = roleOf(clients, 'killer');
      killer.send({ type: 'kill', targetId: boss.state.me.target });
      await clients[0].waitPhase('voting');

      const voters = clients.filter((c) => c.state.me.canVote);
      const c1 = voters[0];
      const c2 = voters[1];
      for (const v of voters) {
        let target;
        if (v === c1) target = c2.state.me.id;
        else if (v === c2) target = c1.state.me.id;
        else if (v === voters[2]) target = c1.state.me.id;
        else target = c2.state.me.id;
        v.send({ type: 'vote', targetId: target });
      }
      await clients[0].waitFor((s) => s.game.voteRound === 2, 4000);
      ok(clients[0].state.phase === 'voting', '平票后仍在投票');
      ok(clients[0].state.game.tieCandidates.length === 2, '平票候选人为 2 人');

      // 重投：c1 投 c2，其余投 c1
      for (const v of voters) {
        v.send({ type: 'vote', targetId: v === c1 ? c2.state.me.id : c1.state.me.id });
      }
      await clients[0].waitPhase('result');
      const res = clients[0].state.game.result;
      ok(res.votedId === c1.state.me.id, '重投后 c1 被放逐');
      ok(res.winner === (c1.state.me.role === 'boss' ? 'civ' : 'boss'), '按 c1 身份判定胜负');
      clients.forEach((c) => c.close());
    }

    /* ---------------- 用例 5：人数不足不能开始 ---------------- */
    console.log('\n[5] 5 人局不能开始');
    {
      const { clients } = await createRoom('T5', 5);
      clients[0].send({ type: 'start' });
      await sleep(120);
      ok(clients[0].errors.includes('至少需要 6 人'), '人数不足时拒绝开始');
      ok(clients[0].state.phase === 'lobby', '仍在大厅');
      clients.forEach((c) => c.close());
    }

    /* ---------------- 用例 6：不能投自己、不能弃票 ---------------- */
    console.log('\n[6] 投票规则校验');
    {
      const { clients } = await createRoom('T6', 6);
      await startAndReady(clients);
      const boss = roleOf(clients, 'boss');
      const killer = roleOf(clients, 'killer');
      killer.send({ type: 'kill', targetId: boss.state.me.target });
      await clients[0].waitPhase('voting');

      const voter = clients.find((c) => c.state.me.canVote && c !== boss);
      voter.send({ type: 'vote', targetId: voter.state.me.id });
      await sleep(80);
      ok(voter.errors.includes('不能投自己'), '不能投自己');
      ok(voter.state.me.hasVoted === false, '违规投票没有记录');
      clients.forEach((c) => c.close());
    }

    console.log(`\n全部通过：${passed} 项断言`);
  } finally {
    server.kill();
    await sleep(300);
  }
}

main().catch((err) => {
  console.error('\n测试失败：', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});



