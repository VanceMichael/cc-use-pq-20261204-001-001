# 非遗小舞台场务服务

给展演场务提供日程候选、实际进退场、提示办理和对外场次公告。示例为虚构资料，时间字段均为 Unix 秒。Node.js 22 提供 HTTP 和 SQLite。用已锁定的 npm 依赖构建。

```sh
npm run build
npm start
npm test
npm run acceptance
```

默认监听 `127.0.0.1:4000`，可用 `HOST` 和 `PORT` 修改。正式数据库由 `STAGE_DB` 指定，默认 `var/stage.sqlite3`。初次读取 `STAGE_REGISTRY` 所指的 JSON 名录，未设时使用 `examples/registry.json`。已有数据库要求启动名录相同。通过 `STAGE_KEYS_JSON` 配置值守编号及各自至少 24 字符的独立随机密钥，不设时只有公开接口可用。部署在公网入口时由运行方提供 TLS。密钥只在请求头中传递，服务不需要第三方接口。

## 公开查询

- `GET /programme` 返回现行日程，可用 `revision` 查看旧版。
- `GET /notices?after=0&limit=20` 返回公告游标。接收方按序拉取。
- `GET /now` 返回现场或即将开始的场次状态。
- `GET /health` 验证存档已载入。

## 值守办理

值守头包含 `X-Stage-Actor` 与 `Authorization: Bearer <密钥>`。写入走 `POST /ops/commands`，请求体为 `{request, expected, type, target, args}`。请求编号由操作人员生成，同一人用完全相同的请求重试会得到原回执。不同请求使用最新期望修订；版本竞争失败后读取当前状态再办理。提交时刻取服务器时钟。候选、公开日程、现场状态和事件分别可查，命令落账和事件写入使用同一事务。

- 编排员用 `propose` 给出 `id,title,base,slots`，值班负责人用 `activate` 选定候选。舞台、入口、设备撤换、场务窗口都会核对。共享资源的相接预约使用半开时间区间，已经开门的场次锁定当时版本。
- 负责人用 `open` 引用当前日程与场次。入场人员在 `headcount` 记进出；数量不足或关门时的拒绝也有回执。
- `check` 确认当前场次的人员、舞台、观众区及设备。`attest` 由内容负责人和操作员分别按冻结的节目版本与素材包留证，必要时可 `withdraw`。条件齐后使用 `start`。
- 操作员按各提示的前置和时点用 `cue` 处理。故障通过 `trouble` 和 `repair` 记录。关键提示未执行且对应设备发生故障时会暂停。修复记录后还要复验设备，才可以 `resume`。负责人可用 `hold` 主动暂停。
- 演出中段原投影不可恢复时，负责人在实际中断点办理接续替代，而不是把当前场次整表换成备版（已开门场次的槽位指纹冻结，整表换版会被 `run-pinned` 拒绝，已亮灯、已播放画面与观众所见版本都不会被改写）。`continuation`（别名 `substitute`、`continuation-propose`、`continue`）以 `{id,edition,title,transition,links,equipment,replaces,note}` 提交候选：`edition` 是已登记的备用节目版本（备用素材包）；`links` 逐条写明新段提示依赖哪些**已真实执行的旧提示**（`afterOld`，未执行则候选不可启用）与新段内前件（`afterNew`）；`replaces` 写明不可重演的旧动作（如原叠影）由哪条新提示等价补足；`equipment` 绑定新段设备。候选回执与 `/ops/continuation?id=` 的 `review` 给出 `retained`（仍承担后续前件的旧段）、`supplements`（必须由新提示补足的部分）和每台新设备的 `earliestReadyAt`、占用区间与下一场预约承诺；与下一场**已不可撤回**资源（已开门、布置窗口已开始或交接已被另一班组接收）的半开区间相交时列为 `next-resource-locked` 阻断项，仅已发布排期的相接给出警告。
- 备用素材包用 `continue-attest`（负责人 content、本场操作员 technician，按候选的 `pack/edition` 留空台与内容证据）和 `continue-withdraw` 核定；备用投影的复验仍走 `check {kind:'device',key:<设备>}`（候选或已启用方案绑定的设备均可确认），确认期间若被新 `trouble` 置失效，`continue-adopt`（别名 `continuation-adopt`、`continue-activate`、`substitute-adopt`）会按当时真实状态拒绝并保持暂停；修复、复验后可启用同一候选，也可改提另一候选。启用成功后场次仍为 `held`，`resume` 按新段关键提示与设备复验开门，并以恢复时刻作为新段时点原点；新段 `cue` 记录带 `segment:'new'`，旧段执行原样保留且旧提示在启用后封存（再办返回 `segment-sealed`）。新段关键提示全部办结后 `end complete` 方可正常结束；旧段未办关键提示仍在旧段查询中如实保留。启用会向公告流写一条 `schedule-change`，公开 `/programme` 与 `/now` 对**当前最新版**叠加已启用方案的实际节目说明（`name` 改为备用版本标签并附 `scheduledName` 与 `continuation`）；`candidate` 候选只存在于值守接口，永不进入公开状态。
- 中断点核定的口述过渡可用 `continue-transition`（`{id,title,body,cue?}`，`cue` 须为新段 narration 提示）单独留凭据；候选自带的 `transition` 在启用时自动落为过渡记录。
- 后台可分别回读三段事实：`GET /ops/old-segment?slot=`（真实执行过的旧段、中断记录、旧版提示与执行行）、`GET /ops/transition?slot=`（核定的过渡）、`GET /ops/new-segment?slot=`（已启用新段的提示、执行与分析），`GET /ops/segments?slot=` 一次返回三者，`GET /ops/continuation?slot=` 列全部候选及其实时核定，`GET /ops/substitution` 为同义入口。
- `end` 区分正常办结和提前终止，进入清场。实际退场全部登记且达到清场最短时长后，可 `clear`。后续设备仍有实际拆装缓冲。场次交接通过 `handoff` 及另一班组的 `receive` 决定接收凭据。
- 观察员可用 `ack` 确认自己的公告游标。值守界面可通过 `/ops/overview`、`/ops/forecast`、`/ops/turn`、`/ops/candidate`、`/ops/events` 及 `/ops/receipts` 查询现场和对外进展。

`npm run acceptance` 使用真实 HTTP 和独立临时 SQLite，执行一份含两场的合成日程，沿开场、故障、暂停、修复、清场及服务重开复查记录。相关输入结构可参见 `examples/registry.json` 与 `tests/acceptance.ts`。

`tests/continuation.test.ts`（随 `npm test` 运行）用 `examples/continuation-registry.json` 复演中段替代：原叠影投影机不可恢复、备用背幕机同时承诺给下一场，覆盖候选分析（保留前件/补足/设备可用时刻/不可撤回承诺）、确认期复验失效后沿修复路线恢复、候选不公开、整表换版被冻结、三段分别查询、重开恢复与等价后半段办结。
