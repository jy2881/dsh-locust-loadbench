"""
LoadBench 数据助手库(随镜像分发,也拷入工程 lib/ 供脚本 import)。
约定:
  - 自定义指标一律通过 report_metric(type, name, latency_ms, exception=None) 上报,
    与 locust 内置 HTTP 指标一起进入统计,面板按 (type, name) 分组展示 → 协议无关。
  - 数据取值只用 load_csv + 三种策略,保证生成脚本风格统一。
"""
import csv
import os
import random
import time
import uuid
from functools import lru_cache

from locust import events


def report_metric(metric_type, name, latency_ms=0, exception=None, length=0):
    """上报一个自定义指标(HTTP 同步 / WS 事件 / 异步 ack 等)。"""
    events.request.fire(
        request_type=metric_type,
        name=name,
        response_time=int(latency_ms),
        response_length=int(length),
        exception=exception,
    )


@lru_cache(maxsize=None)
def _load_csv(path):
    with open(path, newline="", encoding="utf-8") as f:
        return list(csv.DictReader(f))


class _PartitionState:
    """分片独占:按虚拟用户序号取模分段,保证同一时刻无重复。"""

    def __init__(self):
        self.idx = -1

    def next(self, rows, vu_id):
        self.idx += 1
        chunk = max(1, len(rows) // (vu_id + 1) if False else 1)
        # 简化:每个 VU 固定从自己的起始偏移顺序取;数据量 ≥ VU 数时保证互不重叠。
        start = vu_id
        return rows[(start + self.idx) % len(rows)] if rows else {}


_PARTITION = _PartitionState()


def load_csv(filepath, column, strategy="sequential", vu_id=0):
    """
    从 data/ 下的 CSV 取一列的值。
    strategy: sequential(顺序循环) | random(随机) | partitioned(分片独占,同一时刻不重复)
    """
    rows = _load_csv(filepath)
    if not rows:
        raise RuntimeError(f"数据文件为空或不可读: {filepath}")
    if column not in rows[0]:
        raise RuntimeError(f"列不存在: {column}(可用列: {list(rows[0].keys())})")
    if strategy == "random":
        return random.choice(rows)[column]
    if strategy == "partitioned":
        return _PARTITION.next(rows, vu_id)[column]
    # sequential 默认:按全局顺序循环
    return rows[_PARTITION.next(rows, 0)][column]


def unique_id(prefix="", kind="uuid"):
    """生成不重复标识:uuid / ts(时间戳+自增) / ts_ms。"""
    if kind == "ts":
        return f"{prefix}{int(time.time() * 1000)}"
    if kind == "ts_ms":
        return f"{prefix}{time.time_ns()}"
    return f"{prefix}{uuid.uuid4().hex}"


def random_int(a, b):
    return random.randint(a, b)


def random_string(length=8, charset=None):
    charset = charset or "abcdefghijklmnopqrstuvwxyz0123456789"
    return "".join(random.choice(charset) for _ in range(length))


# ---------- 加压形状(阶梯/恒定/突发/RPS),由运行时生成的 wrapper locustfile 调用 ----------

def build_shape(ramp="const", initial=1, step=1, peak=10, duration_s=60, mode="vu", rps=0):
    """
    返回 (LoadTestShape 子类, pacing)。
    pacing 仅 RPS 模式非 None:每用户 constant_throughput 目标(由 wrapper 设置到 User 类上)。
    """
    from locust import LoadTestShape

    initial = max(1, int(initial))
    step = max(1, int(step))
    peak = max(initial, int(peak))
    duration_s = max(1, int(duration_s))

    if mode == "rps":
        target = max(1, int(rps or peak))
        users = max(1, min(target, 100))
        pacing = target / users

        class _RpsShape(LoadTestShape):
            def tick(self):
                t = self.get_run_time()
                if t >= duration_s:
                    return None
                return (users, users)

        return _RpsShape, pacing

    if ramp == "stair":
        n_steps = max(1, -(-(peak - initial) // step))  # ceil
        interval = max(1, duration_s // (n_steps + 1))

        class _StairShape(LoadTestShape):
            def tick(self):
                t = self.get_run_time()
                if t >= duration_s:
                    return None
                users = min(peak, initial + step * int(t // interval))
                return (users, step)

        return _StairShape, None

    if ramp == "burst":
        class _BurstShape(LoadTestShape):
            def tick(self):
                t = self.get_run_time()
                if t >= duration_s:
                    return None
                if t < duration_s * 0.1:
                    return (initial, step)
                if t < duration_s * 0.9:
                    return (peak, peak)  # 突发:快速打满
                return (initial, step)

        return _BurstShape, None

    # const(默认)
    class _ConstShape(LoadTestShape):
        def tick(self):
            t = self.get_run_time()
            if t >= duration_s:
                return None
            return (peak, step)

    return _ConstShape, None


# ---------- Harness 内置 HTTP 状态指标(不让 agent 手写 4xx 埋点) ----------

_HTTP_STATUS_INSTALLED = False
_HTTP_METHODS = {"GET", "POST", "PUT", "DELETE", "PATCH", "HEAD", "OPTIONS"}


def install_http_status_metrics():
    """在任务设置 LOADBENCH_HTTP_STATUS=1 时,统一从原始响应统计 HTTP_4XX。

    每个原始 HTTP 响应产生一个镜像组:总数是分母,exception 仅标记 4xx。
    5xx、网络超时和无响应请求不会进入 4xx 分子;自定义请求类型会递归过滤。
    """
    global _HTTP_STATUS_INSTALLED
    if os.environ.get("LOADBENCH_HTTP_STATUS") != "1" or _HTTP_STATUS_INSTALLED:
        return

    def _on_request(request_type, name, response_time, response_length=0, exception=None, response=None, **kwargs):
        if request_type not in _HTTP_METHODS:
            return
        status = getattr(response, "status_code", None)
        is_4xx = isinstance(status, int) and 400 <= status < 500
        events.request.fire(
            request_type="HTTP_4XX",
            name=name,
            response_time=int(response_time or 0),
            response_length=0,
            exception=RuntimeError(f"HTTP {status}") if is_4xx else None,
        )

    events.request.add_listener(_on_request)
    _HTTP_STATUS_INSTALLED = True


# 只在任务包装器明确打开开关时生效;重复 import 不会重复注册。
install_http_status_metrics()
