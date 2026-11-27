// 笨蛋杀手 · 边界场景测试（8 人局、容错、重连、房主转移、离开）
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PORT = 3124;
const URL = `ws://127.0.0.1:${PORT}`;
const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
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
    throw new Error('等待状态超时，phase=' + (this.state && this.state.phase));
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
  const clients = [host];
  for (let i = 2; i <= count; i++) {
    const c = new Client();
    await c.open();
    c.send({ type: 'join', code: lobby.code, name: name + '-' + i });
    await c.waitFor((s) => s.players.length === i);
    clients.push(c);
  }
  return { code: lobby.code, clients };
}

function byRole(clients, role) {
  return clients.find((c) => c.state.me.role === role);
}

async function startAndReady(clients) {
  clients[0].send({ type: 'start' });
  await clients[0].waitFor((s) => s.phase === 'reveal');
  clients.forEach((c) => c.send({ type: 'ready' }));
  await clients[0].waitFor((s) => s.phase === 'hunting');
}

async function killTarget(boss, killer) {
  const target = boss.state.me.target;
  const prev = killer.state.game.kills;
  killer.send({ type: 'kill', targetId: target });
  await killer.waitFor((s) => s.game.kills === prev + 1 || s.phase !== 'hunting');
  await boss.waitFor((s) => s.phase !== 'hunting' || s.me.target !== target);
  return target;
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

    /* -------- 8 人局：杀 3 人、4 颗子弹、6 个平民 -------- */
    console.log('\n[A] 8 人局 · 三次击杀 + 投出 BOSS');
    {
      const { clients } = await createRoom('A', 8);
      await startAndReady(clients);
      ok(clients[0].state.game.required === 3, '8 人局需要击杀 3 人');
      ok(byRole(clients, 'killer').state.me.shotsLeft === 4, '8 人局有 4 颗子弹');

      const boss = byRole(clients, 'boss');
      const killer = byRole(clients, 'killer');
      for (let i = 0; i < 3; i++) {
        await killTarget(boss, killer);
        if (i < 2) await boss.waitFor((s) => s.phase === 'hunting');
      }
      await clients[0].waitFor((s) => s.phase === 'voting');
      ok(clients[0].state.players.filter((p) => p.alive).length === 5, '8 人局杀完后剩 5 人');
      ok(clients[0].state.game.voterCount === 4, '8 人局有 4 名投票人');

      const voters = clients.filter((c) => c.state.me.canVote);
      const aliveCiv = clients.find((c) => c.state.me.alive && c.state.me.role === 'civ');
      for (const v of voters) {
        v.send({ type: 'vote', targetId: v === boss ? aliveCiv.state.me.id : boss.state.me.id });
      }
      await clients[0].waitFor((s) => s.phase === 'result');
      ok(clients[0].state.game.result.winner === 'civ', '8 人局平民获胜');
      const civs = clients.filter((c) => c.state.me.role === 'civ');
      ok(civs.length === 6, '8 人局有 6 个平民');
      ok(civs.every((c) => c.state.players.find((p) => p.id === c.state.me.id).score === 2), '所有平民（含出局）都 +2');
      clients.forEach((c) => c.close());
    }

    /* -------- 8 人局：错一枪后仍能完成 -------- */
    console.log('\n[B] 8 人局 · 容错一枪后杀完');
    {
      const { clients } = await createRoom('B', 8);
      await startAndReady(clients);
      const boss = byRole(clients, 'boss');
      const killer = byRole(clients, 'killer');
      const target = boss.state.me.target;
      const wrong = clients.find(
        (c) => c.state.me.id !== killer.state.me.id && c.state.me.id !== target
      ).state.me.id;

      killer.send({ type: 'kill', targetId: wrong });
      await killer.waitFor((s) => s.game.shotsLeft === 3);
      ok(killer.state.players.find((p) => p.id === wrong).alive === true, '错杀目标存活');

      for (let i = 0; i < 3; i++) {
        await killTarget(boss, killer);
        if (i < 2) await boss.waitFor((s) => s.phase === 'hunting');
      }
      await clients[0].waitFor((s) => s.phase === 'voting');
      ok(clients[0].state.game.kills === 3, '错一枪后仍完成 3 次击杀');
      ok(clients[0].state.game.shotsLeft === 0, '子弹刚好用完');
      clients.forEach((c) => c.close());
    }

    /* -------- 断线重连 / 房主转移 -------- */
    console.log('\n[C] 断线重连与房主转移');
    {
      const { clients } = await createRoom('C', 6);
      await startAndReady(clients);
      const host = clients[0];
      const hostRole = host.state.me.role;
      const hostToken = host.joined.token;
      const hostId = host.state.me.id;

      host.close();
      await sleep(300);

      const other = clients[1].state;
      ok(other.hostId !== hostId, '房主离开后自动转移');
      ok(clients[1].state.me.isHost === true || clients.some((c) => c.state.me.isHost), '有人接任房主');

      const back = new Client();
      await back.open();
      back.send({ type: 'reconnect', code: host.state.code, token: hostToken });
      await back.waitFor((s) => s.me && s.me.id === hostId);
      ok(back.state.me.role === hostRole, '重连后角色保持不变');
      ok(back.state.phase === 'hunting', '重连回到当前阶段');
      ok(back.state.me.isHost === false, '重连后不再是房主');

      // 重连的人仍然可以行动
      const boss = byRole([back, ...clients.slice(1)], 'boss');
      const killer = byRole([back, ...clients.slice(1)], 'killer');
      ok(!!boss && !!killer, '重连后仍能识别双方');

      clients.slice(1).forEach((c) => c.close());
      back.close();
    }

    /* -------- 大厅离开 -------- */
    console.log('\n[D] 大厅离开房间');
    {
      const { clients } = await createRoom('D', 6);
      const leaver = clients[5];
      leaver.send({ type: 'leave' });
      await clients[0].waitFor((s) => s.players.length === 5);
      ok(clients[0].state.players.length === 5, '离开后人数减少');
      ok(leaver.errors.length === 0, '离开没有报错');
      clients.forEach((c) => c.close());
    }

    console.log(`\n边界测试通过：${passed} 项断言`);
  } finally {
    server.kill();
    await sleep(300);
  }
}

main().catch((err) => {
  console.error('\n边界测试失败：', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});

