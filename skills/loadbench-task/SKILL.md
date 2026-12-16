---
name: loadbench-task
description: 把已录入的接口编排成压测任务并生成 Locust 脚本。当用户要"新建任务 / 编排压测 / 把 A 和 B 串起来压 / 混压"时使用。配合 loadtest_task 走任务状态机(draft→generated→ready),脚本写在 tasks/<id>/locustfile.py。
---

# 任务编排与脚本生成(LoadBench task)

把接口库里的接口编排成可执行的 Locust 任务。**脚本由你生成并写入文件;不让用户复制脚本到终端。少提问,能从上下文确定的直接做。**

## 先自查

- 用 `loadtest_project action=overview`、`loadtest_api action=list`、`loadtest_env action=list`、`loadtest_data action=list` 获取工程、接口、环境和数据现状。
- 任务 id 可依据编排自动命名(如 `task-images-cpu`);工程目录、脚本路径、试跑环境不需要向用户询问。试跑默认选 local/test/staging 等非生产环境。
- 数据文件和素材缺失时,用文件工具/loadtest_data 自行创建、登记、拷贝;不要问用户"请把文件放进 data/"这类可由你完成的操作。

## 流程(任务状态机)

1. **create**:`loadtest_task action=create`,给任务 id、编排的自然语言描述、`apis`、`flow`(serial/parallel/mixed)、`data_rules`。
   **同时声明两类指标信息**:
   - `metrics`:统计对象(哪些接口/事件),元素 `{type,name}`,例如 `{type:"POST",name:"/api/process/images"}`、`{type:"EVENT",name:"video_done"}`。名称必须与脚本 `name=` 或 `report_metric` 完全一致;
   - `output_metrics`:每个统计对象输出的指标维度,缺省使用完整标准集 `rps、request_count、success_rate、failure_rate、avg_latency、p50_latency、p95_latency、p99_latency`。不要把接口路径写进 `output_metrics`。
   ```json
   {
     "metrics":[
       {"type":"POST","name":"/api/auth/login"},
       {"type":"POST","name":"/api/process/images"},
       {"type":"EVENT","name":"video_done"}
     ],
     "output_metrics":["rps","request_count","success_rate","failure_rate","avg_latency","p50_latency","p95_latency","p99_latency"]
   }
   ```
   HTTP 类型也可用 `HTTP` 作通配类型。没有显式声明 `metrics` 时,系统会从脚本 `name=` 和 `report_metric` 自动推断,但动态名称必须显式声明。
   **错误占比类指标要与成功率区分**:`HTTP_4XX` 是错误占比指标,不是成功指标。需要 4xx 占比时,在 `output_metrics` 加入 `http_4xx_rate`,Harness 会自动监听原始响应并生成 `HTTP_4XX` 组;只有 400–499 才进入错误分子,2xx/5xx/无响应不计入。不要在脚本里手写重复的 4xx 埋点,报告应展示 `4xx 数 / 总请求数` 和 `4xx占比`,不能把它显示成“成功率”。
   **只有编排存在实质歧义时才用 `ask_user_question` 确认**:例如用户没说串行还是并行、混压权重会明显改变结果。一次卡片问完;用户已说明的不要重复问。
2. **写脚本**到 `tasks/<id>/locustfile.py`,使用文件工具完成。约定:
   - 每个接口一个函数;串行按顺序调用,并行用权重 `@task(n)` 或概率分支;token 等依赖存到 `self`;
   - 自定义指标统一 `report_metric(type, name, latency_ms)`:HTTP 同步用内置指标;异步 ack 用 `EVENT`;WS 事件用 `WS`;
   - 数据取值走 `load_csv(file, column, strategy)` 或 `unique_id(prefix, kind)`;同一时刻不重复用 `partitioned`;
   - 失败抛清晰异常,进入失败明细。
3. **mark_generated**:`loadtest_task action=mark_generated`。
4. **dry_run**:`loadtest_task action=dry_run`(1 VU,15s)。失败时由你读取 failures/stderr/stdout、修改脚本并重试,直到 ready;不要把修复步骤交给用户。
   返回的 `metric_check` 必须 `ok:true`,且 `declared` 中的指标都能在实测 `observed` 中找到。缺少指标时,优先修正脚本的稳定 `name=` 或 `report_metric` 上报点,再重新试跑;不要用"脚本大概会输出"代替实测。

## 脚本模板(HTTP 串行示例)

```python
from locust import HttpUser, task, between
from loadbench_helpers import report_metric, load_csv, unique_id

class Chain(HttpUser):
    wait_time = between(0.3, 0.8)

    def on_start(self):
        r = self.client.post("/v1/login", json={"mobile": load_csv("users.csv", "mobile", "partitioned", self._id)})
        self.token = r.json().get("token")

    @task
    def order(self):
        r = self.client.post("/v1/order", json={"token": self.token, "order_id": unique_id("o", "ts_ms")})
        report_metric("EVENT", "order_ack", r.elapsed.total_seconds() * 1000)
```

> 注:locust 的 `HttpUser` 没有内置 `self._id`;分片独占的 vu_id 无法取得时,使用脚本内可靠的 VU 编号方案,不要假装已分片。

## 约束

- 只生成工程目录 `tasks/<id>/locustfile.py` 及必要的数据/素材文件,不改无关文件。
- 生成后必须 mark_generated + dry_run,不直接宣称 ready。
- 用户手工改过脚本(hash 变化)后,再次修改前提醒"该脚本含人工改动"。
- 不让用户执行 mkdir/cat/curl/ssh 等本地命令;这些由你完成。
