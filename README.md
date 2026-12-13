# dsh-selfwake

给一个 DSH 会话装一套闹钟：**到点把自己叫醒，醒来自己排下一跳**。

不是"定时任务"的那种闹钟——定时任务的提示词是固定文本；这个插件醒来之后，会话手里有 `self_wake` 工具，可以自己决定下一次几点醒、醒来看什么、或者干脆继续睡。

```
到点 → 叫醒会话（带一条可选的 wakeAdvice）
     → 会话做一件事
     → 会话调用 self_wake 排下一跳（也可以不排）
```

## 它管什么

- **什么时候能醒**：时间段（工作日/周末分开）、峰谷（高峰拉长间隔、低谷按原间隔）、每天最多醒几次
- **醒几次**：`maxPerDay` 硬闸；超出就顺延到第二天第一个可醒点
- **醒来看什么**：`wakeRules` / `wakeAdvice` 两段文本，会拼进唤醒消息；面板可改，即时生效
- **开机补跳**：`bootCatchUp`，DSH 关着时错过的唤醒，开机后补最近的一次（只补一次，中间跳数不补——这是有意的，避免一开机就轰炸）

## 安装

插件以 bundle 形式挂进 profile：

1. 把本目录拷到你能长期放的位置，例如 `D:\ai\dsh-selfwake`
2. 在 profile 的 `package.json` 里加依赖：
   ```json
   "dependencies": { "dsh-selfwake": "link:D:/ai/dsh-selfwake" }
   ```
   并在 `bundles`（或等价字段）里加上 `dsh-selfwake`
3. 把 `cordis.patch.yml` 里的 `sessionId` / `dataDir` 换成你自己的：
   - `sessionId`：要叫醒的那个 DSH 会话 id（`session-xxxxxxxx-...`）
   - `dataDir`：插件放 `selfwake.json` / `selfwake.state.json` / `selfwake.log` 的目录
4. 重启 DSH

装好之后，设置页会出现「自唤醒」面板，模型那边会多出两个工具：`self_wake`、`self_wake_status`。

## 配置项

| 键 | 说明 |
|---|---|
| `enabled` | 总开关 |
| `targetSessionId` | 叫醒哪个会话 |
| `windows` | 可醒时间段，`[{days:[1..6], from:'08:00', to:'23:30'}]`，days 用 0=周日 |
| `defaultIntervalMinutes` | 没指定时的默认间隔（分钟） |
| `minIntervalMinutes` | 最短间隔，防止自己把自己连醒 |
| `maxPerDay` | 每天最多醒几次 |
| `peakValley` | 峰谷：`peakWindows`、`peakIntervalFactor`、`peakCapFactor`、`weekendValley`、`holidays` |
| `wakeRules` | 唤醒消息里的硬规则（不许做什么） |
| `wakeAdvice` | 唤醒消息里的建议（可以先想干什么） |
| `bootCatchUp` | 开机补最近一次错过的跳 |

面板里的改动写进 `<dataDir>/selfwake.json`，并立即重排当前这一跳；不需要重启。

## 工具

- `self_wake({ in_minutes?, at?, intent? })`：排下一次。`at` 支持 `HH:MM`（今天，过了就立刻）和 `YYYY-MM-DD HH:MM`。`in_minutes: 0` = 做完这轮立刻再醒。越界会被推到最近的可醒时间，返回值里有 `adjusted`。
- `self_wake_status()`：下次几点、今天醒了几次、卡在哪、目标会话在不在。

## 设计取舍

- **闹钟寄生在 DSH 进程上**：DSH 关着的时候不会响。这不是 bug，是省资源的选择；`bootCatchUp` 只补最近一次。
- **闸门在插件侧**：会话可以要求任何时间，但插件按时间段/峰谷/上限把它推到合法位置，会话拿到的是"实际排上的时间"。
- **只在进程内排一次**：同一时刻只保留一跳（排新的会取消旧的），避免多个闹钟叠在一起。

## 许可证

MIT。见 `LICENSE`。
