---
name: loadbench-intake
description: 用自然语言把被测接口录入 LoadBench 压测工作台的接口库。当用户要"录入接口 / 登记接口 / 加个接口",或给出 curl、Swagger/OpenAPI、Markdown 形式的接口文档时使用。配合 loadtest_api / loadtest_project / loadtest_env / loadtest_data 工具走接口卡状态机(draft→validated→verified→committed)。
---

# 接口录入(LoadBench intake)

目标:把用户给出的被测接口变成接口库里的 committed 接口卡。**先自查、少提问、自己执行本地操作;不要跳步,每一步以工具结果为准。**

## 先自查,不急着问

1. 用 `loadtest_project action=list` / `overview` 找目标工程。用户没指定目录时,默认在当前工作区下创建 `loadbench-<工程名>`,不要问目录。
2. 用 `loadtest_env action=list` 看已有环境;没有则根据用户提供的地址创建。试跑优先选择 `local` / `test` / `staging` 等非生产环境,不为此单独提问。
3. 用文件工具/glob/read 读取用户给出的文档、curl 文件、env.sh、data/ 目录;能从本机读到的内容不要让用户再粘贴。
4. 用 `loadtest_data action=list` 检查数据;缺 CSV 清单时用文件工具自行创建,素材用 `loadtest_data action=register` 的 `copy_from` 拷入。

## 提问原则(硬规约)

- 可枚举决策用 `ask_user_question` 结构化卡片,一次调用带齐相关问题;**不要逐字段来回问**。
- 能从 curl/文档/上下文中确定的 `protocol`、`method`、`path`、参数值、数据列、token 字段,直接采用,不再确认。
- 只问真实会影响执行的缺失信息:例如完全未知的鉴权来源、用户明确要求的业务选择、相互冲突的接口描述。
- 监控入口没有就不问,接口卡落库后简短提示"可稍后补监控入口"即可。
- **禁止让用户在本地终端执行命令、创建文件、粘贴脚本或把工具输出贴回来。**这些由你使用文件工具/bash 完成。

## 流程(接口卡状态机)

1. **解析文档**:curl 直接读出 method/path/header/body;Swagger 读 operationId/path/method/parameters;Markdown 逐项提取。拿不准的字段才进入提问。
2. **构造接口卡**:
   - `method` + `path`:http/async-http 必填;ws 只填地址;
   - `auth`:`{type:"bearer", from:"api:<登录接口id>.<token字段>"}`;
   - `params` 每个参数声明 `source`:
     - `data` → `file` + `column` + `strategy`(sequential/random/partitioned);上传文件加 `kind:"file"`;
     - `random` → `kind:int` 给 min/max,或字符串给长度;
     - `upstream` → `from:"api:xxx.field"`;
     - `const` → `value`。
   - `metrics` 缺省即可(HTTP 默认耗时;WS 默认事件)。
3. **save**:`loadtest_api action=save`。若返回 `missing[]`,先自行从文档/文件补齐;确实只有用户能回答的,合并成一张卡片问一次。
4. **dry_run**:`action=dry_run`。失败后由你读取错误、修正卡片或脚本并重试;不要让用户代替你执行 curl。
5. **commit**:`action=commit`,成功后状态 committed。

## 约束

- 所有状态以工程目录 `apis/<id>.json` 与工具结果为准,不凭对话记忆。
- 不臆测鉴权、参数来源或生产环境;信息冲突时先问清楚再 save。
- WS/异步接口的单发 dry_run 不支持时,明确说明,并在任务试跑中验证;不要声称已通过单发验证。
- RPS、成功率、延迟、4xx/5xx 占比等标准指标优先使用 Harness 内置统计,不要手写重复埋点;4xx 占比通过任务 `output_metrics` 的 `http_4xx_rate` 开启。
