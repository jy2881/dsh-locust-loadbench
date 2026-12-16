# LoadBench 压测 runner 镜像:Locust + 数据助手。
# 脚本与数据通过挂载工程目录进入容器,不打进镜像;改 helpers 需重建,改脚本无需。
FROM python:3.12-slim

RUN pip install --no-cache-dir locust==2.32.0

COPY loadbench_helpers.py /opt/loadbench/loadbench_helpers.py

ENV PYTHONPATH=/opt/loadbench
WORKDIR /work
ENTRYPOINT ["locust"]
