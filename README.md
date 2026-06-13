# Model Check

批量测试 LLM 模型连通性 + Token 消耗 + 费用测算。支持终端版和网页版。

## 网页版（推荐）

```bash
./run.sh              # 默认端口 8765
./run.sh 9000         # 指定端口
```

打开 http://127.0.0.1:8765

### 功能

- **连通性测试**：自动从环境变量发现供应商，按关键词筛选模型（如只测 claude / gpt），并发逐个测试，流式实时展示结果。
- **多供应商管理**：环境变量自动导入 + 网页手动增删改，配置存 SQLite (`data/model_check.db`)。
- **Token / 费用**：每次测试记录 prompt/completion token，按定价表算钱。
- **定价**：内置 Claude/GPT/Gemini/DeepSeek 等官方定价参考表（可搜索、可一键填入），匹配不上的自定义模型名可手动补价。
- **历史**：每次测试结果持久化，可查看详情、对比费用趋势。

### 环境变量自动发现

自动识别以下配对：
- `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_API_KEY` + `ANTHROPIC_BASE_URL`
- `OPENAI_API_KEY` + `OPENAI_BASE_URL`
- `PPINFRA_API_KEY` + `PPINFRA_BASE_URL`
- 通用：任意 `XXX_API_KEY` + `XXX_BASE_URL`

所有 API 统一按 OpenAI 兼容格式（`/v1/models` + `/v1/chat/completions`）处理。

## 终端版

```bash
.venv/bin/python model_check.py --filter claude   # 测所有 Claude 模型
.venv/bin/python model_check.py --list-only       # 只列模型
.venv/bin/python model_check.py --json            # JSON 输出
.venv/bin/python model_check.py --base-url https://xxx/v1 --api-key sk-xxx
```

## 结构

```
backend/
  app.py        # FastAPI 后端
  core.py       # 测试核心逻辑（供终端版和网页版复用）
  pricing.py    # 官方定价表 + 费用计算
  storage.py    # SQLite 持久化
frontend/
  index.html, app.js, style.css   # 单页前端（无构建步骤）
model_check.py  # 终端版
run.sh          # 网页版启动脚本
```
