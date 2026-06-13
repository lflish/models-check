"""core.py - 模型连通性测试核心逻辑(供 Web 后端复用)"""

import asyncio
import os
import time
from dataclasses import dataclass, asdict

import httpx

from pricing import calc_cost

KNOWN_PROVIDERS = {
    "ANTHROPIC": {
        "key_vars": ["ANTHROPIC_AUTH_TOKEN", "ANTHROPIC_API_KEY"],
        "url_var": "ANTHROPIC_BASE_URL",
        "default_url": None,
    },
    "OPENAI": {
        "key_vars": ["OPENAI_API_KEY"],
        "url_var": "OPENAI_BASE_URL",
        "default_url": "https://api.openai.com/v1",
    },
    "PPINFRA": {
        "key_vars": ["PPINFRA_API_KEY"],
        "url_var": "PPINFRA_BASE_URL",
        "default_url": "https://api.ppinfra.com/v3/openai",
    },
}

SKIP_MODEL_KEYWORDS = ["embedding", "tts", "whisper", "dall-e", "moderation", "bge-", "rerank"]


@dataclass
class Provider:
    name: str
    base_url: str
    api_key: str

    def normalized_url(self) -> str:
        url = self.base_url.rstrip("/")
        if not url.endswith("/v1"):
            url += "/v1"
        return url


@dataclass
class TestResult:
    model: str
    status: str  # "ok", "fail", "timeout"
    latency: float = 0.0
    error: str = ""
    prompt_tokens: int = 0
    completion_tokens: int = 0
    total_tokens: int = 0
    cost: float | None = None
    priced: bool = False

    def to_dict(self) -> dict:
        return asdict(self)


def discover_env_providers() -> list[Provider]:
    """从环境变量自动发现 provider"""
    providers = []
    seen = set()

    for name, config in KNOWN_PROVIDERS.items():
        api_key = next((os.environ.get(v) for v in config["key_vars"] if os.environ.get(v)), None)
        if not api_key:
            continue
        base_url = os.environ.get(config["url_var"], config["default_url"])
        if not base_url:
            continue
        providers.append(Provider(name=name, base_url=base_url, api_key=api_key))
        seen.add(name)

    for key, value in os.environ.items():
        if not key.endswith("_API_KEY"):
            continue
        prefix = key.removesuffix("_API_KEY")
        if prefix in seen:
            continue
        base_url = os.environ.get(f"{prefix}_BASE_URL")
        if not base_url:
            continue
        providers.append(Provider(name=prefix, base_url=base_url, api_key=value))
        seen.add(prefix)

    return providers


async def fetch_models(client: httpx.AsyncClient, provider: Provider) -> list[dict]:
    """拉取模型列表"""
    url = f"{provider.normalized_url()}/models"
    headers = {"Authorization": f"Bearer {provider.api_key}"}
    resp = await client.get(url, headers=headers, timeout=30)
    resp.raise_for_status()
    return resp.json().get("data", [])


def filter_models(
    models: list[dict], keywords: list[str] | None, show_all: bool
) -> list[dict]:
    """过滤模型列表"""
    result = []
    for m in models:
        model_id = m.get("id", "")
        if keywords:
            if not any(kw.lower() in model_id.lower() for kw in keywords):
                continue
        if not show_all and not keywords:
            endpoints = m.get("config", {}).get("endpoints", [])
            if endpoints and "chat/completions" not in endpoints:
                continue
            if any(kw in model_id.lower() for kw in SKIP_MODEL_KEYWORDS):
                continue
        result.append(m)
    return result


async def test_model(
    client: httpx.AsyncClient,
    provider: Provider,
    model_id: str,
    timeout: float,
    price_overrides: dict | None = None,
) -> TestResult:
    """测试单个模型连通性,记录 token 消耗与费用"""
    url = f"{provider.normalized_url()}/chat/completions"
    headers = {
        "Authorization": f"Bearer {provider.api_key}",
        "Content-Type": "application/json",
    }
    payload = {
        "model": model_id,
        "messages": [{"role": "user", "content": "hi"}],
        "max_tokens": 16,
    }

    start = time.time()
    try:
        resp = await client.post(url, headers=headers, json=payload, timeout=timeout)
        latency = time.time() - start
        if resp.status_code == 200:
            data = resp.json()
            usage = data.get("usage", {}) or {}
            pt = usage.get("prompt_tokens", 0) or 0
            ct = usage.get("completion_tokens", 0) or 0
            tt = usage.get("total_tokens", pt + ct) or (pt + ct)
            cost, priced = calc_cost(model_id, pt, ct, price_overrides)
            return TestResult(
                model=model_id, status="ok", latency=latency,
                prompt_tokens=pt, completion_tokens=ct, total_tokens=tt,
                cost=cost, priced=priced,
            )
        error_msg = resp.text[:120]
        try:
            err = resp.json().get("error", {})
            error_msg = (err.get("message") or error_msg)[:120]
        except Exception:
            pass
        return TestResult(
            model=model_id, status="fail", latency=latency,
            error=f"{resp.status_code} {error_msg}",
        )
    except httpx.TimeoutException:
        return TestResult(model=model_id, status="timeout", latency=timeout, error="timeout")
    except Exception as e:
        return TestResult(
            model=model_id, status="fail", latency=time.time() - start, error=str(e)[:120]
        )
