"""app.py - FastAPI 后端: 供应商管理 / 模型列表 / 流式测试 / 历史 / 定价"""

import asyncio
import json
from pathlib import Path

import httpx
from fastapi import FastAPI, HTTPException
from fastapi.responses import StreamingResponse, FileResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel

import storage
from core import Provider, fetch_models, filter_models, test_model
from pricing import BUILTIN_PRICING

app = FastAPI(title="Model Check")

STATIC_DIR = Path(__file__).parent.parent / "frontend"


@app.on_event("startup")
def _startup():
    storage.init_db()
    storage.sync_env_providers()


# ---------------- models ----------------

class ProviderIn(BaseModel):
    name: str
    base_url: str
    api_key: str


class PriceIn(BaseModel):
    model: str
    input_price: float
    output_price: float


class TestRequest(BaseModel):
    provider_name: str
    filter_kw: str = ""
    show_all: bool = False
    concurrency: int = 5
    timeout: float = 30


# ---------------- provider endpoints ----------------

@app.get("/api/providers")
def get_providers():
    providers = storage.list_providers()
    # 脱敏 api_key,只显示前后几位
    for p in providers:
        key = p["api_key"]
        p["api_key_masked"] = (key[:6] + "..." + key[-4:]) if len(key) > 12 else "***"
        del p["api_key"]
    return providers


@app.post("/api/providers")
def add_provider(p: ProviderIn):
    storage.upsert_provider(p.name, p.base_url, p.api_key, source="manual")
    return {"ok": True}


@app.delete("/api/providers/{name}")
def remove_provider(name: str):
    storage.delete_provider(name)
    return {"ok": True}


# ---------------- model list ----------------

@app.get("/api/models/{provider_name}")
async def get_models(provider_name: str, filter_kw: str = "", show_all: bool = False):
    prov = _find_provider(provider_name)
    keywords = [k.strip() for k in filter_kw.split(",") if k.strip()] or None
    async with httpx.AsyncClient() as client:
        try:
            models = await fetch_models(client, prov)
        except Exception as e:
            raise HTTPException(status_code=502, detail=f"拉取模型失败: {e}")
    models = filter_models(models, keywords, show_all)
    return [
        {
            "id": m.get("id", ""),
            "type": m.get("config", {}).get("model_type", m.get("object", "")),
        }
        for m in models
    ]


# ---------------- pricing ----------------

@app.get("/api/pricing")
def get_pricing():
    return storage.list_price_overrides()


@app.get("/api/pricing/builtin")
def get_builtin_pricing():
    """内置官方定价表(只读参考)"""
    return [
        {"model": model, "input_price": p[0], "output_price": p[1]}
        for model, p in BUILTIN_PRICING.items()
    ]


@app.post("/api/pricing")
def set_pricing(p: PriceIn):
    storage.set_price_override(p.model, p.input_price, p.output_price)
    return {"ok": True}


@app.delete("/api/pricing/{model:path}")
def remove_pricing(model: str):
    storage.delete_price_override(model)
    return {"ok": True}


# ---------------- streaming test ----------------

@app.post("/api/test")
async def run_test(req: TestRequest):
    prov = _find_provider(req.provider_name)
    keywords = [k.strip() for k in req.filter_kw.split(",") if k.strip()] or None
    overrides = storage.list_price_overrides()

    async def event_stream():
        async with httpx.AsyncClient() as client:
            try:
                models = await fetch_models(client, prov)
            except Exception as e:
                yield _sse({"type": "error", "message": f"拉取模型失败: {e}"})
                return
            models = filter_models(models, keywords, req.show_all)
            model_ids = [m.get("id", "") for m in models if m.get("id")]

            yield _sse({"type": "start", "total": len(model_ids)})

            sem = asyncio.Semaphore(req.concurrency)
            results = []
            queue: asyncio.Queue = asyncio.Queue()

            async def worker(mid: str):
                async with sem:
                    r = await test_model(client, prov, mid, req.timeout, overrides)
                    await queue.put(r)

            tasks = [asyncio.create_task(worker(mid)) for mid in model_ids]

            for _ in range(len(model_ids)):
                r = await queue.get()
                results.append(r)
                yield _sse({"type": "result", "result": r.to_dict()})

            await asyncio.gather(*tasks)

            run_id = storage.save_run(
                req.provider_name, req.filter_kw, [r.to_dict() for r in results]
            )
            ok = sum(1 for r in results if r.status == "ok")
            fail = sum(1 for r in results if r.status == "fail")
            timeout = sum(1 for r in results if r.status == "timeout")
            total_cost = sum(r.cost or 0 for r in results)
            total_tokens = sum(r.total_tokens or 0 for r in results)
            yield _sse({
                "type": "done", "run_id": run_id, "ok": ok, "fail": fail,
                "timeout": timeout, "total": len(results),
                "total_cost": total_cost, "total_tokens": total_tokens,
            })

    return StreamingResponse(event_stream(), media_type="text/event-stream")


# ---------------- history ----------------

@app.get("/api/runs")
def get_runs(limit: int = 50):
    return storage.list_runs(limit)


@app.get("/api/runs/{run_id}")
def get_run_detail(run_id: int):
    run = storage.get_run(run_id)
    if not run:
        raise HTTPException(status_code=404, detail="run not found")
    return run


@app.delete("/api/runs/{run_id}")
def remove_run(run_id: int):
    storage.delete_run(run_id)
    return {"ok": True}


# ---------------- helpers ----------------

def _find_provider(name: str) -> Provider:
    for p in storage.list_providers():
        if p["name"] == name:
            return Provider(name=p["name"], base_url=p["base_url"], api_key=p["api_key"])
    raise HTTPException(status_code=404, detail=f"provider {name} not found")


def _sse(data: dict) -> str:
    return f"data: {json.dumps(data, ensure_ascii=False)}\n\n"


# ---------------- static frontend ----------------

@app.get("/")
def index():
    return FileResponse(STATIC_DIR / "index.html")


app.mount("/static", StaticFiles(directory=STATIC_DIR), name="static")
