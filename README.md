# 笨蛋杀手

6–8 人、一人一台手机的线上线下结合社交推理游戏。网页版，带房间号、私发身份、互认动作、击杀判定、投票结算和跨局积分。

## 规则（当前实现）

- **身份**：每局 1 个 BOSS、1 个笨蛋杀手，其余全是平民。
- **互认**：BOSS 和杀手会收到同一个随机互认动作（放鞭炮、贴对联、翘二郎腿、比耶……），平民看不到。两人在现场做这个动作对上暗号。
- **目标**：系统指定击杀目标（只会是平民），和身份、动作一起私发给 BOSS。BOSS 想办法把目标告诉杀手。
- **击杀**：杀手在现场直接说出要杀谁，再在自己手机上确认。系统判定并**向所有人公布结果**。
  - 杀对：目标出局，进度 +1，BOSS 收到下一个目标；
  - 杀错：对方平安无事，浪费一颗子弹，可以继续参与游戏和投票。
- **子弹**：需要击杀人数 + 1。6 人局 2 枪杀 1 人，7 人局 3 枪杀 2 人，8 人局 4 枪杀 3 人。
- **投票**：杀够人数后，活着的平民和 BOSS 各一票，杀手没有投票权；不能弃票、不能投自己。平票重投（最多 3 轮，仍平票则 BOSS 胜）。
- **胜负**：投中 BOSS → 平民胜，所有平民 +2 分（含已出局）；否则 BOSS 胜，BOSS 和杀手各 +3 分；子弹耗尽没杀够 → 平民胜。
- **积分**：同一房间跨局累计，房主可以随时开下一局。

## 本地运行

```bash
cd stupid-killer
npm install
npm start
```

打开 <http://localhost:3000>。创建房间后，把房间号和链接发给其他人，6 人即可开始（最多 8 人）。

同一 Wi-Fi 下联机：让别人访问 `http://你的内网IP:3000`（用 `ipconfig` 查 IPv4）。Windows 第一次可能会弹防火墙提示，选允许；如果连不上，检查是否在同一网段、防火墙是否放行了 Node。

## 部署到 Render（免费）

1. 把 `stupid-killer` 目录推到 GitHub 仓库。
2. 打开 <https://dashboard.render.com>，注册/登录。
3. **New → Web Service**，连接这个仓库。
4. 设置：
   - Language: `Node`
   - Build Command: `npm install --omit=dev`
   - Start Command: `npm start`
   - Instance Type: `Free`
   - Region: `Singapore`
5. Create Web Service，等 2–3 分钟，拿到 `https://xxx.onrender.com`。

也可以直接用仓库里的 `render.yaml`：**New → Blueprint**，选中仓库即可，配置会自动填好。

**免费实例注意**：15 分钟没人访问会休眠，下一次打开要等 30–60 秒冷启动；之后正常。房间数据存在内存里，服务重启会清空。

## 项目结构

```
stupid-killer/
├── server.js           # HTTP + WebSocket 服务、房间与规则判定
├── public/
│   ├── index.html
│   ├── style.css
│   └── app.js          # 单页客户端
├── test/
│   ├── e2e.mjs         # 服务端端到端测试（6/7/8 人局、杀错、平票、积分）
│   ├── edge.mjs        # 边界场景（8 人局容错、断线重连、房主转移、离开）
│   ├── client.mjs      # jsdom 六人全流程联调
│   └── restart.mjs     # 服务重启后客户端自动回首页
├── render.yaml
└── Dockerfile
```

## 测试

```bash
npm test              # 服务端 43 + 边界 18 项断言
npm run test:client   # 6 个真实页面跑完一整局（16 项断言）
node test/restart.mjs # 服务重启后的恢复（4 项断言）
```

## 已知限制

- 房间只存在内存里，服务重启 / 免费实例休眠后房间消失。
- 投票要求所有有票的玩家都投完；有人掉线时房主可以点“跳过离线玩家”。
- 3 轮平票仍无法分出结果时判 BOSS 获胜（规则里没写死，可按需要改 `server.js` 的 `MAX_VOTE_ROUNDS`）。
- 没有观战模式；出局玩家留在页面里看结果，但不能投票。




