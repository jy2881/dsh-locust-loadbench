# Locust 压测助手 (LoadBench 压测工作台)

在 DSH 右侧栏提供接口压测工作台,配合「压测助手」preset 与三个内置 skill,用自然语言完成:录入接口 → 编排任务 → 试跑 → 执行(单机/分布式)→ 报告。

## 功能

- **面板六视图**:概览(压测前置准备,可展开)/ 接口 / 任务 / 执行记录·报告(概要+时间序列图+产物目录)/ 环境·数据 / 发压机;
- **数据与环境元信息**:卡片展开显示绝对路径(可一键复制)、所在机器、修改时间、CSV 行数/列/前几行预览;图片与视频直接内联预览(走只读路由 `/loadbench/file`,仅白名单类型、仅 `data/` 与 `runs/`、防越界);面板全部 HTTP 路由(`/loadbench/api`、`/loadbench/file`)均接入 DSH 宿主路由准入(`connection.requestRejection` / `connection.admit`,校验 Host/Origin 与登录态,异常按 403 关闭;无该服务的老宿主回退回环地址围栏);
- **执行产物目录**:每轮执行一个独立目录 `runs/<时间戳>/`,报告页显示绝对路径、远端目录(分布式)与文件清单(原始 CSV / report.md / run.json);`start`、`stop`、`report` 工具返回 `run_dir`,agent 会明确告知用户产物位置;
- **agent 工具**:`loadtest_project` `loadtest_env` `loadtest_api` `loadtest_task` `loadtest_run` `loadtest_data` `loadtest_report` `loadtest_machine` `loadtest_doctor`;
- **状态机闸门**:接口卡 draft→validated→verified→committed;任务 draft→generated→ready(试跑四重校验:连通/失败率/指标/数据规则);执行为硬闸门(仅 ready 可执行,同工程同时仅一个 running);
- **加压方式**:恒定 / 阶梯 / 突发(LoadTestShape 生成);并发(VU)与 RPS 两种模式;
- **分布式**:本机 master + SSH worker;NAT 场景支持 master 也跑远端(master_machine);镜像一键分发;
- **生产保护**:生产环境执行进入 awaiting_approval,必须由用户在面板亲自「批准执行」,agent 无权代批;
- **数据**:CSV 登记/行数校验;分片独占策略自动预检"行数 ≥ 并发数"。
- **Harness 防线**:`loadtest_doctor` 预检工具/skill/Docker/工程目录,缺能力明确报 blockers,不降级为手工执行;标准 HTTP 指标与 4xx 占比由 runner 统一从原始响应采集;`tests/` 提供零/非零 4xx、5xx/超时、重复统计与指标缺失回归用例,以及面板 `/loadbench/api`、`/loadbench/file` 路由契约测试(预览白名单、Range、越界拦截)。

## 使用

1. 右侧栏 ＋ 打开「压测工作台」;新会话选择「压测助手」preset;
2. 对话:录入接口(贴 curl/Swagger/Markdown)→ 新建任务(描述编排)→ 试跑 → 开始压测;
3. 面板看实时曲线与报告;报告同时落盘 `runs/<id>/report.md`。

## 依赖与限制

- 需要本机 Docker(构建 loadbench-runner 镜像);分布式需要 worker 机器 SSH 可达且已分发镜像;
- WS 接口的单发 dry_run 暂不支持(在任务试跑中验证);
- 试跑固定 1 VU / 15s。
