// 身份与击杀目标的轮换公平性测试
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const PORT = 3130;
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

  async waitFor(fn, ms = 6000) {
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
  await host.waitFor((s) => s.phase === 'lobby' && s.players.length === 1);
  const code = host.state.code;
  const clients = [host];
  for (let i = 2; i <= count; i++) {
    const c = new Client();
    await c.open();
    c.send({ type: 'join', code, name: name + '-' + i });
    await c.waitFor((s) => s.players.length === i);
    clients.push(c);
  }
  return clients;
}

function roleOf(clients, role) {
  return clients.find((c) => c.state.me.role === role);
}

async function startRound(clients, first) {
  const host = clients[0];
  if (first) host.send({ type: 'start' });
  else host.send({ type: 'nextRound' });
  await host.waitFor((s) => s.phase === 'reveal');
  clients.forEach((c) => c.send({ type: 'ready' }));
  await host.waitFor((s) => s.phase === 'hunting');
}

async function playToResult(clients) {
  const boss = roleOf(clients, 'boss');
  const killer = roleOf(clients, 'killer');
  const target = boss.state.me.target;
  killer.send({ type: 'kill', targetId: target });
  await clients[0].waitFor((s) => s.phase === 'voting');

  const voters = clients.filter((c) => c.state.me.canVote);
  const aliveCivs = clients.filter((c) => c.state.me.alive && c.state.me.role === 'civ');
  const voteTarget = aliveCivs[0];
  const alternative = aliveCivs[1];

  for (const v of voters) {
    const tid =
      v.state.me.id === voteTarget.state.me.id
        ? alternative.state.me.id
        : voteTarget.state.me.id;
    v.send({ type: 'vote', targetId: tid });
  }
  await clients[0].waitFor((s) => s.phase === 'result');
  return { boss: boss.state.me.id, killer: killer.state.me.id, target };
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

    console.log('\n[A] 6 人局连开 8 局 · 身份与目标轮换');
    {
      const clients = await createRoom('轮换', 6);
      const games = [];

      for (let g = 0; g < 8; g++) {
        await startRound(clients, g === 0);
        const boss = roleOf(clients, 'boss');
        const killer = roleOf(clients, 'killer');
        const target = boss.state.me.target;
        ok(boss.state.me.id !== killer.state.me.id, `第 ${g + 1} 局 BOSS 与杀手不是同一人`);
        const result = await playToResult(clients);
        games.push(result);
      }

      const ids = clients.map((c) => c.state.me.id);
      const roleGames = {};
      ids.forEach((id) => {
        roleGames[id] = [];
      });
      games.forEach((g, i) => {
        roleGames[g.boss].push(i);
        roleGames[g.killer].push(i);
      });

      for (const id of ids) {
        const list = roleGames[id];
        ok(list.length > 0, `${id} 号在 8 局内拿到过身份`);
        ok(list[0] <= 3, `${id} 号第一次拿身份没有拖太久`);
        for (let k = 1; k < list.length; k++) {
          ok(list[k] - list[k - 1] - 1 <= 3, `${id} 号两次身份之间最多空 3 局`);
        }
        const tail = games.length - 1 - list[list.length - 1];
        ok(tail <= 3, `${id} 号最后一次之后最多空 3 局`);
      }

      const specialCount = {};
      games.forEach((g) => {
        specialCount[g.boss] = (specialCount[g.boss] || 0) + 1;
        specialCount[g.killer] = (specialCount[g.killer] || 0) + 1;
      });
      const targetCount = {};
      games.forEach((g) => {
        targetCount[g.target] = (targetCount[g.target] || 0) + 1;
      });
      console.log('  8 局身份分布:', JSON.stringify(specialCount));
      console.log('  8 局目标分布:', JSON.stringify(targetCount));

      clients.forEach((c) => c.close());
    }

    console.log('\n[B] 7 人局 · 同一局内目标不重复');
    {
      const clients = await createRoom('目标', 7);
      await startRound(clients, true);
      const boss = roleOf(clients, 'boss');
      const killer = roleOf(clients, 'killer');
      const first = boss.state.me.target;
      killer.send({ type: 'kill', targetId: first });
      await killer.waitFor((s) => s.game.kills === 1);
      await boss.waitFor((s) => s.me.target !== first);
      const second = boss.state.me.target;
      ok(second !== first, '同一局第二个目标不是同一个人');
      ok(second !== null, '第二个目标已下发');
      clients.forEach((c) => c.close());
    }

    console.log(`\n公平性测试通过：${passed} 项断言`);
  } finally {
    server.kill();
    await sleep(300);
  }
}

main().catch((err) => {
  console.error('\n公平性测试失败：', err.message);
  console.error(err.stack);
  process.exitCode = 1;
});

