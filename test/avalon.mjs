// 阿瓦隆服务端状态机测试
import { spawn } from 'node:child_process';
import { WebSocket } from 'ws';
import { fileURLToPath, pathToFileURL } from 'node:url';
import path from 'node:path';

const PORT = 3132;
const URL = `ws://127.0.0.1:${PORT}`;
const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const avalon = await import(pathToFileURL(path.join(PROJECT_DIR, 'avalon.js')).href).then((m) => m.default);
const { CONFIG, requiredFails } = avalon;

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

async function createAvalon(name, count) {
  const host = new Client();
  await host.open();
  host.send({ type: 'create', name, game: 'avalon' });
  await host.waitFor((s) => s.phase === 'lobby' && s.gameType === 'avalon');
  const code = host.state.code;
  const clients = [host];
  for (let i = 2; i <= count; i++) {
    const c = new Client();
    await c.open();
    c.send({ type: 'join', code, name: name + '-' + i });
    await c.waitFor((s) => s.players.length === i);
    clients.push(c);
  }
  return { code, clients };
}

async function startAvalon(clients) {
  clients[0].send({ type: 'start' });
  await clients[0].waitFor((s) => s.phase === 'avReveal');
  clients.forEach((c) => c.send({ type: 'avReady' }));
  await clients[0].waitFor((s) => s.phase === 'avTeam');
}

function leaderOf(clients) {
  return clients.find((c) => c.state.me.isLeader);
}

async function nominate(clients, team) {
  const leader = leaderOf(clients);
  leader.send({ type: 'avTeam', team });
  await clients[0].waitFor((s) => s.phase === 'avVote');
}

async function voteAll(clients, approve) {
  clients.forEach((c) => c.send({ type: 'avVote', approve }));
  await clients[0].waitFor((s) => s.phase !== 'avVote');
}

async function questAll(clients, card) {
  const team = clients[0].state.av.team;
  clients
    .filter((c) => team.includes(c.state.me.id))
    .forEach((c) => c.send({ type: 'avQuest', card }));
  await clients[0].waitFor((s) => s.phase !== 'avQuest');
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

    console.log('\n[A] 配置表');
    {
      ok(CONFIG[5].teams.join(',') === '2,3,2,3,3', '5 人任务人数 2,3,2,3,3');
      ok(CONFIG[8].teams.join(',') === '3,4,3,4,4', '8 人任务人数 3,4,3,4,4');
      ok(CONFIG[10].evil.includes('minion'), '10 人有爪牙');
      ok(CONFIG[7].evil.includes('mordred'), '7 人有莫德雷德');
      ok(!CONFIG[6].evil.includes('mordred'), '6 人没有莫德雷德');
      ok(requiredFails(7, 3) === 2, '7 人第 4 轮需要 2 张失败');
      ok(requiredFails(6, 3) === 1, '6 人第 4 轮只需 1 张失败');
      ok(requiredFails(10, 3) === 2, '10 人第 4 轮需要 2 张失败');
      ok(requiredFails(8, 2) === 1, '第 3 轮只需要 1 张失败');
    }

    console.log('\n[B] 5 人局 · 视野 + 三次任务成功 + 刺杀');
    {
      const { clients } = await createAvalon('阿瓦隆', 5);
      await startAvalon(clients);
      ok(clients[0].state.phase === 'avTeam', '进入组队阶段');
      ok(!!leaderOf(clients), '产生了队长');

      const byRole = (role) => clients.find((c) => c.state.me.role === role);
      const merlin = byRole('merlin');
      const percival = byRole('percival');
      const assassin = byRole('assassin');
      const morgana = byRole('morgana');
      const loyal = byRole('loyal');
      ok(!!merlin && !!percival && !!assassin && !!morgana && !!loyal, '5 人角色齐全');
      ok(merlin.state.me.vision.length === 2, '梅林看到 2 个坏人');
      ok(merlin.state.me.vision.includes(assassin.state.me.id), '梅林看到刺客');
      ok(merlin.state.me.vision.includes(morgana.state.me.id), '梅林看到莫甘娜');
      ok(percival.state.me.vision.length === 2, '派西维尔看到 2 个人');
      ok(
        percival.state.me.vision.includes(merlin.state.me.id) &&
          percival.state.me.vision.includes(morgana.state.me.id),
        '派西维尔看到梅林和莫甘娜'
      );
      ok(loyal.state.me.vision.length === 0, '忠臣没有视野');
      ok(assassin.state.me.vision.includes(morgana.state.me.id), '刺客看到莫甘娜');
      ok(morgana.state.me.vision.includes(assassin.state.me.id), '莫甘娜看到刺客');

      for (let q = 0; q < 3; q++) {
        const size = clients[0].state.av.teamSize;
        const team = clients.slice(0, size).map((c) => c.state.me.id);
        await nominate(clients, team);
        await voteAll(clients, true);
        await clients[0].waitFor((s) => s.phase === 'avQuest');
        await questAll(clients, 'success');
        if (q < 2) {
          await clients[0].waitFor((s) => s.phase === 'avTeam');
        }
      }
      await clients[0].waitFor((s) => s.phase === 'avAssassinate');
      ok(clients[0].state.av.successes === 3, '好人完成 3 次任务');
      ok(!!clients.find((c) => c.state.me.isAssassin), '刺客可以行动');

      const merlinId = clients.find((c) => c.state.me.role === 'merlin').state.me.id;
      const assassinClient = clients.find((c) => c.state.me.isAssassin);
      assassinClient.send({ type: 'avAssassinate', targetId: merlinId });
      await clients[0].waitFor((s) => s.phase === 'avResult');
      ok(clients[0].state.av.result.winner === 'evil', '刺中梅林，坏人获胜');
      ok(clients[0].state.av.result.reason === 'assassin', '结算原因是刺杀');
      const evilWin = clients.filter((c) => c.state.me.role === 'assassin' || c.state.me.role === 'morgana');
      ok(evilWin.every((c) => c.state.players.find((p) => p.id === c.state.me.id).score === 3), '坏人各加 3 分');
      ok(clients[0].state.players.every((p) => !!p.role), '结算揭晓所有角色');
      clients.forEach((c) => c.close());
    }

    console.log('\n[C] 5 人局 · 连续 5 次流车');
    {
      const { clients } = await createAvalon('流车', 5);
      await startAvalon(clients);
      for (let i = 0; i < 5; i++) {
        const size = clients[0].state.av.teamSize;
        const team = clients.slice(0, size).map((c) => c.state.me.id);
        await nominate(clients, team);
        await voteAll(clients, false);
        if (i < 4) await clients[0].waitFor((s) => s.phase === 'avTeam');
      }
      await clients[0].waitFor((s) => s.phase === 'avResult');
      ok(clients[0].state.av.result.winner === 'evil', '5 次流车坏人获胜');
      ok(clients[0].state.av.result.reason === 'rejects', '结算原因是流车');
      clients.forEach((c) => c.close());
    }

    console.log('\n[D] 7 人局 · 梅林看不到莫德雷德');
    {
      const { clients } = await createAvalon('视野', 7);
      await startAvalon(clients);
      const merlin = clients.find((c) => c.state.me.role === 'merlin');
      const mordred = clients.find((c) => c.state.me.role === 'mordred');
      ok(!!merlin && !!mordred, '7 人局有梅林和莫德雷德');
      ok(!merlin.state.me.vision.includes(mordred.state.me.id), '梅林看不到莫德雷德');
      ok(merlin.state.me.vision.length === 2, '7 人局梅林只看到另外两个坏人');
      const evil = clients.find((c) => c.state.me.role === 'assassin');
      ok(evil.state.me.vision.length === 2, '刺客看到另外两个坏人');
      clients.forEach((c) => c.close());
    }

    console.log('\n[E] 10 人局 · 角色配置');
    {
      const { clients } = await createAvalon('十人', 10);
      await startAvalon(clients);
      const counts = {};
      clients.forEach((c) => {
        const r = c.state.me.role;
        counts[r] = (counts[r] || 0) + 1;
      });
      ok(counts.merlin === 1 && counts.percival === 1, '10 人各有 1 个梅林和派西维尔');
      ok(counts.loyal === 4, '10 人有 4 个忠臣');
      ok(counts.assassin === 1 && counts.morgana === 1 && counts.mordred === 1, '10 人有刺客/莫甘娜/莫德雷德');
      ok(counts.minion === 1, '10 人有爪牙');
      ok(clients[0].state.av.teamSize === 3, '10 人第一轮需要 3 人');
      clients.forEach((c) => c.close());
    }
    console.log(`\n阿瓦隆服务端测试通过：${passed} 项断言`);
  } finally {
    server.kill();
    await sleep(300);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n阿瓦隆测试失败：', err.message);
    console.error(err.stack);
    process.exit(1);
  });


