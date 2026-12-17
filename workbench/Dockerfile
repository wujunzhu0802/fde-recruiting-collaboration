# 招聘协同工作台 — 从仓库根目录构建：
#   docker build -f workbench/Dockerfile -t fsg-recruiting-workbench .
#   docker run -d -p 8000:8000 -v fsg-wb:/app/runtime --name fsg-wb fsg-recruiting-workbench
FROM python:3.11-slim
ENV PYTHONUNBUFFERED=1 PYTHONDONTWRITEBYTECODE=1 PORT=8000 WB_DB=/app/runtime/workbench.sqlite3
WORKDIR /app
COPY workbench/requirements.txt .
RUN pip install --no-cache-dir -r requirements.txt
COPY src/ ./src/
COPY workbench/ ./workbench/
RUN mkdir -p /app/runtime
EXPOSE 8000
CMD ["python", "-m", "workbench.start"]
