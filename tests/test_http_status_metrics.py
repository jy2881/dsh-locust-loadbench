"""LoadBench Harness HTTP 状态指标的黄金测试。

验证:4xx 才进入错误分子;2xx/5xx/无响应不计入;自定义指标不会递归触发。
"""
import os

os.environ["LOADBENCH_HTTP_STATUS"] = "1"

from locust import events
import loadbench_helpers as helpers


class FakeResponse:
    def __init__(self, status_code):
        self.status_code = status_code


captured = []
events.request.add_listener(lambda **kwargs: captured.append(kwargs))

for status in (200, 404, 500, None):
    events.request.fire(
        request_type="POST",
        name="/api/test",
        response_time=10,
        response_length=0,
        exception=None,
        response=FakeResponse(status),
    )

# 只观察 Harness 自动生成的镜像组,排除原始 POST 事件。
ratio = [x for x in captured if x.get("request_type") == "HTTP_4XX"]
assert len(ratio) == 4, f"应产生 4 个镜像事件,实际 {len(ratio)}"
assert ratio[0]["exception"] is None, "200 不应计为 4xx"
assert ratio[1]["exception"] is not None, "404 应计为 4xx"
assert ratio[2]["exception"] is None, "500 不应混入 4xx"
assert ratio[3]["exception"] is None, "无响应/超时不应混入 4xx"

# 自定义指标事件不会递归产生新的镜像组。
events.request.fire(
    request_type="EVENT",
    name="custom",
    response_time=1,
    response_length=0,
    exception=None,
)
assert len([x for x in captured if x.get("request_type") == "HTTP_4XX"]) == 4

print("http_status_metrics: PASS")
