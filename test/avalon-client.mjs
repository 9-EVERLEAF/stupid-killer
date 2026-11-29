// 阿瓦隆客户端全流程（jsdom）：建房、身份视野、组队、投票、任务、刺杀、结算
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const require = createRequire(import.meta.url);
const PROJECT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { JSDOM } = require('jsdom');

const PORT = 3133;
const BASE = `http://127.0.0.1:${PORT}`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let passed = 0;
function ok(cond, label) {
  if (!cond) throw new Error('断言失败: ' + label);
  passed += 1;
  console.log('  ✓ ' + label);
}

async function waitFor(fn, label, ms = 12000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const v = await fn();
      if (v) return;
    } catch (e) {}
    await sleep(30);
  }
  throw new Error('等待超时: ' + label);
}

const views = [];

function click(win, selector) {
  const el = win.document.querySelector(selector);
  if (!el) throw new Error('找不到元素 ' + selector);
  el.click();
}

async function openPlayer(name, roomParam) {
  const url = roomParam ? `${BASE}/?room=${roomParam}` : `${BASE}/`;
  const dom = await JSDOM.fromURL(url, {
    runScripts: 'dangerously',
    resources: 'usable',
    pretendToBeVisual: true
  });
  const win = dom.window;
  views.push(dom);
  await waitFor(() => win.__sk && win.document.getElementById('nameInput'), '首页 ' + name);
  const input = win.document.getElementById('nameInput');
  input.value = name;
  input.dispatchEvent(new win.Event('input', { bubbles: true }));
  return win;
}

function state(win) {
  return win.__sk && win.__sk.state;
}

async function main() {
  const server = spawn(process.execPath, ['server.js'], {
    cwd: PROJECT_DIR,
    env: { ...process.env, PORT: String(PORT) },
    stdio: 'ignore'
  });

  try {
    await waitFor(async () => {
      try {
        const r = await fetch(`${BASE}/health`);
        return r.ok;
      } catch (e) {
        return false;
      }
    }, '服务端启动');

    console.log('\n[阿瓦隆客户端] 5 人全流程');

    const host = await openPlayer('阿明');
    click(host, '[data-act="game"][data-game="avalon"]');
    await waitFor(() => host.document.querySelector('[data-act="enter"]'), '选择阿瓦隆');
    click(host, '[data-act="enter"]');
    await waitFor(() => state(host) && state(host).phase === 'lobby', '房主进入阿瓦隆大厅');
    ok(state(host).gameType === 'avalon', '房间类型是阿瓦隆');
    ok(host.document.body.textContent.includes('阿瓦隆'), '大厅显示阿瓦隆');

    const code = state(host).code;
    const wins = [host];
    for (const name of ['小红', '阿强', '小美', '大熊']) {
      const w = await openPlayer(name, code);
      click(w, '[data-act="enter"]');
      await waitFor(() => state(w) && state(w).phase === 'lobby', name + ' 加入');
      wins.push(w);
    }

    await waitFor(() => state(host).players.length === 5, '凑齐 5 人');
    click(host, '[data-act="start"]');
    await waitFor(() => wins.every((w) => state(w).phase === 'avReveal'), '进入发身份');

    ok(host.document.querySelector('.hidden-card'), '身份默认盖着');
    for (const w of wins) {
      click(w, '[data-act="avShowRole"]');
      await waitFor(() => w.document.querySelector('[data-act="avReady"]'), '翻开身份');
    }

    const merlin = wins.find((w) => state(w).me.role === 'merlin');
    const percival = wins.find((w) => state(w).me.role === 'percival');
    const loyal = wins.find((w) => state(w).me.role === 'loyal');
    const assassin = wins.find((w) => state(w).me.role === 'assassin');

    ok(merlin.document.body.textContent.includes('你看到的坏人'), '梅林看到坏人视野');
    ok(percival.document.body.textContent.includes('其中一个是梅林'), '派西维尔看到两人');
    ok(loyal.document.body.textContent.includes('你没有视野'), '忠臣没有视野');
    ok(assassin.document.body.textContent.includes('你的队友'), '坏人看到队友');

    for (const w of wins) click(w, '[data-act="avReady"]');
    await waitFor(() => wins.every((w) => state(w).phase === 'avTeam'), '进入组队');

    for (let q = 0; q < 3; q++) {
      const leader = wins.find((w) => state(w).me.canNominate);
      const size = state(leader).av.teamSize;
      const ids = wins.slice(0, size).map((w) => state(w).me.id);
      for (const id of ids) {
        click(leader, `[data-act="avPick"][data-id="${id}"]`);
      }
      click(leader, '[data-act="avSubmitTeam"]');
      await waitFor(() => wins.every((w) => state(w).phase === 'avVote'), '进入投票');
      if (q === 0) {
        ok(
          wins.every((w) => {
            const yes = w.document.querySelector('[data-act="avVote"][data-approve="1"]');
            const no = w.document.querySelector('[data-act="avVote"][data-approve="0"]');
            return yes && no && yes.classList.contains('heal') && no.classList.contains('danger');
          }),
          '同意/反对按钮有明确的颜色样式'
        );
      }

      for (const w of wins) {
        click(w, '[data-act="avVote"][data-approve="1"]');
      }
      await waitFor(() => wins.every((w) => state(w).phase === 'avQuest'), '队伍通过');

      const team = state(wins[0]).av.team;
      for (const w of wins) {
        if (team.includes(state(w).me.id)) {
          click(w, '[data-act="avQuest"][data-card="success"]');
        }
      }
      await waitFor(
        () => wins.every((w) => ['avTeam', 'avAssassinate', 'avResult'].includes(state(w).phase)),
        '任务结算'
      );
    }

    await waitFor(() => wins.every((w) => state(w).phase === 'avAssassinate'), '进入刺杀');
    const killer = wins.find((w) => state(w).me.canAssassinate);
    ok(!!killer, '刺客可以刺杀');
    ok(wins.every((w) => w !== killer || w.document.body.textContent.includes('选择刺杀目标')), '刺客看到选择界面');

    click(killer, `[data-act="avTarget"][data-id="${state(merlin).me.id}"]`);
    click(killer, '[data-act="avAssassinate"]');
    await waitFor(() => wins.every((w) => state(w).phase === 'avResult'), '结算');

    ok(wins.every((w) => w.document.body.textContent.includes('坏人胜利')), '页面显示坏人胜利');
    ok(wins.every((w) => w.document.body.textContent.includes('身份揭晓')), '结算揭晓身份');
    ok(state(host).av.result.reason === 'assassin', '结算原因是刺杀');

    const evilProfile = JSON.parse(killer.localStorage.getItem('sk-profile') || '{}');
    ok(evilProfile.games && evilProfile.games.avalon === 3, '坏人累计积分 +3');
    const goodProfile = JSON.parse(merlin.localStorage.getItem('sk-profile') || '{}');
    ok(!goodProfile.games || !goodProfile.games.avalon, '好人没有加分');

    console.log(`\n阿瓦隆客户端测试通过：${passed} 项断言`);
  } finally {
    server.kill();
    views.forEach((dom) => {
      try {
        dom.window.close();
      } catch (e) {}
    });
    await sleep(300);
  }
}

main()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error('\n阿瓦隆客户端测试失败：', err.message);
    console.error(err.stack);
    process.exit(1);
  });



