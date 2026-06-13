#!/usr/bin/env python3
"""model_check - 批量测试 LLM 模型连通性"""

import argparse
import asyncio
import json
import os
import sys
import time
from dataclasses import dataclass, field

import httpx
from rich.console import Console
from rich.progress import Progress, SpinnerColumn, TextColumn, BarColumn, TaskID
from rich.table import Table

console = Console()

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
        "default_url": None,
    },
}

SKIP_MODEL_KEYWORDS = ["embedding", "tts", "whisper", "dall-e", "moderation", "bge-"]


@dataclass
class Provider:
    name: str
    base_url: str
    api_key: str


@dataclass
class TestResult:
    model: str
    status: str  # "ok", "fail", "timeout"
    latency: float = 0.0
    error: str = ""


def discover_providers() -> list[Provider]:
    """从环境变量自动发现 API provider 配置"""
    providers = []

    for name, config in KNOWN_PROVIDERS.items():
        api_key = None
        for key_var in config["key_vars"]:
            api_key = os.environ.get(key_var)
            if api_key:
                break
        if not api_key:
            continue

        base_url = os.environ.get(config["url_var"], config["default_url"])
        if not base_url:
            continue

        base_url = base_url.rstrip("/")
        if not base_url.endswith("/v1"):
            base_url += "/v1"

        providers.append(Provider(name=name, base_url=base_url, api_key=api_key))

    # 通用扫描：匹配 *_API_KEY + *_BASE_URL
    seen_prefixes = {name for name in KNOWN_PROVIDERS}
    for key, value in os.environ.items():
        if not key.endswith("_API_KEY"):
            continue
        prefix = key.removesuffix("_API_KEY")
        if prefix in seen_prefixes:
            continue
        url_var = f"{prefix}_BASE_URL"
        base_url = os.environ.get(url_var)
        if not base_url:
            continue
        base_url = base_url.rstrip("/")
        if not base_url.endswith("/v1"):
            base_url += "/v1"
        providers.append(Provider(name=prefix, base_url=base_url, api_key=value))
        seen_prefixes.add(prefix)

    return providers


async def fetch_models(client: httpx.AsyncClient, provider: Provider) -> list[dict]:
    """拉取模型列表"""
    url = f"{provider.base_url}/models"
    headers = {"Authorization": f"Bearer {provider.api_key}"}

    resp = await client.get(url, headers=headers, timeout=30)
    resp.raise_for_status()
    data = resp.json()
    return data.get("data", [])


def filter_models(models: list[dict], filter_keywords: list[str] | None, show_all: bool) -> list[dict]:
    """过滤模型列表"""
    result = []
    for m in models:
        model_id = m.get("id", "")

        # 关键词过滤
        if filter_keywords:
            if not any(kw.lower() in model_id.lower() for kw in filter_keywords):
                continue

        if not show_all and not filter_keywords:
            # 跳过非 chat 类型
            endpoints = m.get("config", {}).get("endpoints", [])
            if endpoints and "chat/completions" not in endpoints:
                continue
            # 跳过已知非 chat 模型
            if any(kw in model_id.lower() for kw in SKIP_MODEL_KEYWORDS):
                continue

        result.append(m)

    return result


async def test_model(
    client: httpx.AsyncClient, provider: Provider, model_id: str, timeout: float
) -> TestResult:
    """测试单个模型连通性"""
    url = f"{provider.base_url}/chat/completions"
    headers = {"Authorization": f"Bearer {provider.api_key}", "Content-Type": "application/json"}
    payload = {
        "model": model_id,
        "messages": [{"role": "user", "content": "hi"}],
        "max_tokens": 1,
    }

    start = time.time()
    try:
        resp = await client.post(url, headers=headers, json=payload, timeout=timeout)
        latency = time.time() - start
        if resp.status_code == 200:
            return TestResult(model=model_id, status="ok", latency=latency)
        else:
            error_msg = resp.text[:100]
            try:
                err_json = resp.json()
                error_msg = err_json.get("error", {}).get("message", error_msg)[:80]
            except Exception:
                pass
            return TestResult(
                model=model_id, status="fail", latency=latency,
                error=f"{resp.status_code} {error_msg}"
            )
    except httpx.TimeoutException:
        return TestResult(model=model_id, status="timeout", latency=timeout, error="timeout")
    except Exception as e:
        latency = time.time() - start
        return TestResult(model=model_id, status="fail", latency=latency, error=str(e)[:80])


async def run_tests(
    provider: Provider, models: list[dict], concurrency: int, timeout: float
) -> list[TestResult]:
    """并发测试所有模型"""
    semaphore = asyncio.Semaphore(concurrency)
    results: list[TestResult] = []

    async with httpx.AsyncClient() as client:
        async def _test(model_id: str, progress: Progress, task_id: TaskID):
            async with semaphore:
                result = await test_model(client, provider, model_id, timeout)
                results.append(result)
                progress.advance(task_id)

        model_ids = [m.get("id", "") for m in models if m.get("id")]

        with Progress(
            SpinnerColumn(),
            TextColumn("[progress.description]{task.description}"),
            BarColumn(),
            TextColumn("{task.completed}/{task.total}"),
            console=console,
        ) as progress:
            task_id = progress.add_task(
                f"[cyan]Testing {provider.name}...", total=len(model_ids)
            )
            tasks = [_test(mid, progress, task_id) for mid in model_ids]
            await asyncio.gather(*tasks)

    results.sort(key=lambda r: ({"ok": 0, "fail": 1, "timeout": 2}[r.status], r.model))
    return results


def print_results(provider: Provider, results: list[TestResult]):
    """打印结果表格"""
    table = Table(title=f"Provider: {provider.name} ({provider.base_url})")
    table.add_column("Model", style="bold", max_width=50)
    table.add_column("Status", justify="center", width=10)
    table.add_column("Latency", justify="right", width=10)
    table.add_column("Error", max_width=50)

    for r in results:
        if r.status == "ok":
            status = "[green]✓ OK[/green]"
            latency = f"{r.latency:.2f}s"
        elif r.status == "timeout":
            status = "[yellow]⚠ TIMEOUT[/yellow]"
            latency = f">{r.latency:.0f}s"
        else:
            status = "[red]✗ FAIL[/red]"
            latency = f"{r.latency:.2f}s" if r.latency > 0 else "--"

        table.add_row(r.model, status, latency, r.error[:50] if r.error else "")

    console.print(table)

    ok = sum(1 for r in results if r.status == "ok")
    fail = sum(1 for r in results if r.status == "fail")
    timeout = sum(1 for r in results if r.status == "timeout")
    total = len(results)
    console.print(
        f"\n  Summary: [green]{ok}[/green]/{total} OK | "
        f"[red]{fail}[/red] FAILED | [yellow]{timeout}[/yellow] TIMEOUT\n"
    )


def print_model_list(provider: Provider, models: list[dict]):
    """只列出模型不测试"""
    table = Table(title=f"Models: {provider.name} ({provider.base_url})")
    table.add_column("#", justify="right", width=5)
    table.add_column("Model ID", style="bold")
    table.add_column("Type", width=15)

    for i, m in enumerate(models, 1):
        model_id = m.get("id", "")
        model_type = m.get("config", {}).get("model_type", m.get("object", ""))
        table.add_row(str(i), model_id, model_type)

    console.print(table)
    console.print(f"\n  Total: {len(models)} models\n")


async def main():
    parser = argparse.ArgumentParser(description="批量测试 LLM 模型连通性")
    parser.add_argument("--base-url", help="手动指定 base URL")
    parser.add_argument("--api-key", help="手动指定 API key")
    parser.add_argument("--filter", help="按关键词过滤模型（逗号分隔）", default=None)
    parser.add_argument("--list-only", action="store_true", help="只列出模型不测试")
    parser.add_argument("--all", action="store_true", help="测试所有模型（不过滤）")
    parser.add_argument("--json", action="store_true", help="JSON 格式输出")
    parser.add_argument("--concurrency", type=int, default=5, help="并发数（默认5）")
    parser.add_argument("--timeout", type=float, default=30, help="超时秒数（默认30）")
    args = parser.parse_args()

    # 确定 provider 列表
    if args.base_url and args.api_key:
        providers = [Provider(name="CLI", base_url=args.base_url.rstrip("/"), api_key=args.api_key)]
    elif args.base_url or args.api_key:
        console.print("[red]--base-url 和 --api-key 必须同时指定[/red]")
        sys.exit(1)
    else:
        providers = discover_providers()

    if not providers:
        console.print("[red]未发现任何 API 配置。请设置环境变量或使用 --base-url --api-key[/red]")
        sys.exit(1)

    console.print(f"[bold]发现 {len(providers)} 个 provider: {', '.join(p.name for p in providers)}[/bold]\n")

    filter_keywords = [kw.strip() for kw in args.filter.split(",")] if args.filter else None
    all_results = {}

    async with httpx.AsyncClient() as client:
        for provider in providers:
            try:
                models = await fetch_models(client, provider)
            except Exception as e:
                console.print(f"[red]{provider.name}: 拉取模型列表失败 - {e}[/red]\n")
                continue

            models = filter_models(models, filter_keywords, args.all)

            if not models:
                console.print(f"[yellow]{provider.name}: 无匹配模型[/yellow]\n")
                continue

            if args.list_only:
                print_model_list(provider, models)
                continue

            console.print(f"[bold]{provider.name}[/bold]: 测试 {len(models)} 个模型\n")
            results = await run_tests(provider, models, args.concurrency, args.timeout)
            all_results[provider.name] = results

            if args.json:
                continue
            print_results(provider, results)

    if args.json and all_results:
        output = {}
        for name, results in all_results.items():
            output[name] = [
                {"model": r.model, "status": r.status, "latency": round(r.latency, 3), "error": r.error}
                for r in results
            ]
        print(json.dumps(output, indent=2, ensure_ascii=False))


if __name__ == "__main__":
    asyncio.run(main())
