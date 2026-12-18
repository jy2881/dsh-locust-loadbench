# Locust load assistant (dsh-locust-loadbench)

English | [中文](#中文)

A load-testing workbench for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) (DSH), built on top of [Locust](https://locust.io). It lives in the Web GUI's **right sidebar** and pairs with a bundled **「压测助手」agent preset**, so you drive the whole workflow — register APIs → compose tasks → dry-run → execute (single machine or distributed over SSH) → read reports — in natural language, without hand-writing Locust scripts.

## Features

- **Six-panel sidebar workbench** — Overview (pre-flight readiness) / APIs / Tasks / Runs & reports (summary, time-series charts, artifact directory) / Environments & data / Worker machines.
- **Conversation-first API intake** — paste a curl command, Swagger/OpenAPI doc, or Markdown description; the agent turns it into a validated API card through a state machine (`draft → validated → verified → committed`), with single-shot dry runs against the real environment.
- **Task composition with gates** — describe the orchestration in natural language; the agent generates the Locust script, then a 1-VU dry run verifies connectivity, failure rate, metrics and data rules before the task becomes `ready`. Only `ready` tasks can run.
- **Protocol-agnostic metrics** — HTTP sync calls get latency/RPS out of the box; WebSocket and async-HTTP flows report custom metrics through a `report_metric` helper. Built-in HTTP status metrics (e.g. 4xx ratio) are collected from raw responses so silent 4xx-as-success cannot hide.
- **Local & distributed runs** — a pinned Docker runner image (`python:3.12-slim` + Locust 2.32.0) runs locally, or across SSH worker machines with one-command image distribution and remote-master (NAT) support.
- **Isolated run artifacts** — every run gets its own `runs/<timestamp>/` directory with raw CSVs, `run.json` and `report.md`; the report view shows the absolute path (copyable) and file list.
- **Data & environment cards** — absolute paths, host machine, mtime, CSV row/column counts with head preview, and inline image/video preview through a whitelist-guarded read route; all panel HTTP routes go through DSH host route admission (`connection.requestRejection` / `connection.admit`, with a loopback fallback on older hosts).
- **Production guard** — runs against production environments enter `awaiting_approval` and must be approved by the user in the UI; the agent can never approve on its own.

## Install

In DSH, open **Plugins → Discover**, add the market index, search for **Locust 压测助手**, and install. Or install from source:

```sh
dsh plugin add jy2881/dsh-locust-loadbench
```

Then open the right sidebar **＋ → 压测工作台**, and start a session with the **压测助手** preset.

## Requirements

- DSH `^0.2.0-rc.1 || ^0.3.0-rc.1` (Web profile).
- Local **Docker** (the runner image is built once via the `loadtest_run` tool's `build_image` action).
- For distributed runs: SSH-reachable worker machines (passwordless key auth).

## Usage

1. **Create a project** — tell the agent your target and goal; it scaffolds the project directory.
2. **Register APIs** — paste curl / Swagger / Markdown; confirm the generated card; the agent saves, dry-runs and commits it.
3. **Compose a task** — describe serial/parallel/mixed flows and data rules; review the generated Locust script and let the dry run validate it.
4. **Run** — pick environment, concurrency/VU or RPS mode, ramp shape (constant / stair / burst) and duration. Watch live stats; read the report afterwards.

See [docs/DETAIL.md](docs/DETAIL.md) for the full feature list and current limitations.

## Repository layout

| Path | Purpose |
| --- | --- |
| `index.js`, `lib/` | Host plugin: tools, service layer, web routes |
| `client.js` | Sidebar panel (React, no build step) |
| `cordis.patch.yml` | Bundle patch: host plugin row + 压测助手 preset |
| `skills/` | Agent skills: intake / task composition / run & report |
| `docker/` | Runner image definition and in-container helpers |
| `tests/` | Node test runner suites (golden metrics, route contracts) |

## License

[MIT](LICENSE)

---

## 中文

DSH(DeepSeek Harness)右侧栏里的 Locust 压测工作台,配合内置「压测助手」agent preset 使用:用自然语言完成 录入接口 → 编排任务 → 试跑 → 执行(单机/SSH 分布式)→ 报告,全程不需要手写 Locust 脚本。

### 功能一览

- 面板六视图:概览 / 接口 / 任务 / 执行记录·报告(概要+时间序列图+产物目录)/ 环境·数据 / 发压机;
- 接口录入走状态机闸门(draft→validated→verified→committed),任务生成后必须试跑通过四重校验(连通/失败率/指标/数据规则)才可执行;
- 协议无关指标:HTTP 同步调用自带耗时/RPS;WS、异步 HTTP 通过 `report_metric` 上报自定义指标;4xx 占比等状态指标从原始响应统一采集;
- 每次执行独立产物目录 `runs/<时间戳>/`(原始 CSV、run.json、report.md),报告页展示绝对路径与文件清单;
- 数据/环境卡片展示绝对路径(可复制)、所在机器、修改时间,CSV 预览前几行,图片/视频内联预览;面板 HTTP 路由均接入 DSH 宿主路由准入(校验 Host/Origin 与登录态,老宿主回退回环围栏);
- 生产环境执行必须由用户在界面亲自批准,agent 无权代批。

### 安装

在 DSH 的 **插件 → 发现(Discover)** 中搜索「Locust 压测助手」安装,或:

```sh
dsh plugin add jy2881/dsh-locust-loadbench
```

安装后:右侧栏 **＋ → 压测工作台** 打开面板,新会话选择「压测助手」preset 即可开始。需要本机 Docker;分布式压测需要 SSH 可达的 worker 机器。

详细功能与限制见 [docs/DETAIL.md](docs/DETAIL.md)。License: [MIT](LICENSE)。
