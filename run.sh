#!/usr/bin/env bash
# 启动 Model Check 网页版
set -e
cd "$(dirname "$0")"

if [ ! -d ".venv" ]; then
  python3 -m venv .venv
  .venv/bin/pip install -q -r requirements.txt
fi

PORT="${1:-8765}"
HOST="${2:-0.0.0.0}"
echo "Model Check 网页版启动中: http://${HOST}:${PORT}  (本机访问: http://127.0.0.1:${PORT})"
echo "注意: 绑定 0.0.0.0 后局域网可访问, 服务无认证且 SQLite 明文存 API key, 请仅在可信网络使用"
cd backend
exec ../.venv/bin/python -m uvicorn app:app --host "${HOST}" --port "${PORT}"
