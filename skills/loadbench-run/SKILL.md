---
name: loadbench-run
description: 执行 LoadBench 压测并解读结果。当用户要"跑压测 / 开始压测 / 试跑 / 看结果 / 看报告 / 停止压测"时使用。配合 loadtest_run(构建镜像、start、stop、stats、list)与 loadtest_task dry_run。
---

# 执行与结果解读(LoadBench run)

把 ready 任务跑起来,并看懂实时指标与报告。**执行参数、生产确认都按下面规矩来。**

## 执行流程

0. **Harness 预检**:遇到工具缺失、权限失败、容器异常或 skill 不可用时,先调用 `loadtest_doctor`;按返回的 blockers 修复,**不得改成让用户手工执行本地命令**。

1. **确认任务 ready**:`loadtest_task action=list` 看状态;非 ready 的先 `action=dry_run` 过闸。
2. **首次需构建镜像**:`loadtest_run action=build_image`(只跑一次;之后 start 会自检镜像存在与否)。
3. **收集参数——必须用 `ask_user_question` 工具(硬规约)**:用户已经明确给出的参数直接采用,不重复确认;只对缺失且影响执行的参数提问。一次调用带齐相关问题,每个问题给可点选选项,**禁止用纯文本列表提问**。标准卡片:
   - 环境(options 来自 `loadtest_env action=list`,生产环境标注"需界面批准";若用户已指定或只有单个非生产环境,不再询问)
   - 模式:vu(虚拟用户)/ rps(每秒请求数)
   - 加压方式:stair(阶梯)/ const(恒定)/ burst(突发)
   - 峰值与时长:给 2-3 组推荐组合选项(如 "peak=10 · 2m(探路)"、"peak=50 · 5m"、"自定义-请在补充里说明");用户已给峰值/时长则跳过该问题
   - 发压方式:单机 / 分布式(选项列出机器池里 test 通过的机器,来自 `loadtest_machine action=list`;用户没提分布式时默认单机,不追问)
   任务 defaults 里的值作为推荐项放在选项首位并标注"(默认)"。
   **不让用户在本地终端执行启动、停止、查日志等命令**;这些由你调用 loadtest_* 或文件工具完成。
4. **start**:`loadtest_run action=start`,返回 runId 与 status=running。
   - 返回里的 `run_dir` 就是这一轮的独立产物目录(绝对路径),**在回复里明确告诉用户**:原始 CSV / report.md / run.json 都在该目录,可直接打开查看;
   - 若返回 `approval_required`(生产环境):执行计划已落为 `awaiting_approval`,**告诉用户到右侧「执行记录·报告」里亲自点「批准执行」**,你无权代批准,也不要重复 start;
   - 若返回 `RUN_ACTIVE`:同工程已有执行在跑,先 stop 或等结束;
   - 若返回 `PRECHECK_FAILED`:把 missing 项(镜像版本/分片数据行数不足)解释给用户。
5. **实时看**:`loadtest_run action=stats`(按 type,name 分组的 RPS/延迟分位/失败)。
6. **停止**:`loadtest_run action=stop`(对待批准的执行调用 stop = 取消)。
7. **读报告**:`loadtest_report action=get`,拿概要与各指标组(含自定义指标、时间序列)做解读。

## 数据量提醒的适用边界(避免误报)

只有接口参数声明了 `strategy: "partitioned"`(分片独占)时,才需要"行数 ≥ 并发数"——`start` 会自己做这项预检,你不用提前警告。`random` / `sequential` 策略是复用取值,**任意并发都没有数据量瓶颈**,不要对行数少发警告(比如 2 个视频随机复用完全正常)。

## 指标口径

- `groups[]` 每个元素是(类型, 名称):HTTP 接口的 type 是方法(GET/POST),WS/异步自定义上报的 type 是脚本里 `report_metric` 的第一个参数。**这就是"协议无关"的分组。**
- 重点看:失败数(failures>0 要立刻看失败明细)、P95/P99(尾延迟)、总 RPS。

## 解读与提醒

- 失败率高:先看错误类型(timeout/503/连接拒绝),对应下游超时、服务过载、连接池耗尽,分别提示用户查对应服务或降并发。
- 尾延迟高(P99 ≫ P95):提示存在慢请求或资源争抢。
- 压测结束或停止后,提醒用户到「执行记录」看报告(报告落盘 `runs/<id>/report.md`,可让你读取分析);`loadtest_report action=get` 返回的 `run.dir` 是产物目录绝对路径,`run.artifacts` 是文件清单,一并告知用户。
