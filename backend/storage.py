"""storage.py - SQLite 持久化: 供应商配置 / 价格覆盖 / 测试历史"""

import json
import os
import sqlite3
import time
from pathlib import Path

DB_PATH = Path(__file__).parent.parent / "data" / "model_check.db"


def _conn() -> sqlite3.Connection:
    DB_PATH.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    return conn


def init_db():
    with _conn() as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS providers (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT UNIQUE NOT NULL,
                base_url TEXT NOT NULL,
                api_key TEXT NOT NULL,
                source TEXT DEFAULT 'manual',  -- 'env' | 'manual'
                created_at REAL
            );
            CREATE TABLE IF NOT EXISTS price_overrides (
                model TEXT PRIMARY KEY,
                input_price REAL NOT NULL,
                output_price REAL NOT NULL
            );
            CREATE TABLE IF NOT EXISTS runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                created_at REAL,
                provider_name TEXT,
                filter_kw TEXT,
                total INTEGER,
                ok INTEGER,
                fail INTEGER,
                timeout INTEGER,
                total_cost REAL,
                total_tokens INTEGER
            );
            CREATE TABLE IF NOT EXISTS run_results (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                run_id INTEGER,
                model TEXT,
                status TEXT,
                latency REAL,
                error TEXT,
                prompt_tokens INTEGER,
                completion_tokens INTEGER,
                total_tokens INTEGER,
                cost REAL,
                priced INTEGER,
                FOREIGN KEY(run_id) REFERENCES runs(id) ON DELETE CASCADE
            );
            """
        )


# ---------------- providers ----------------

def list_providers() -> list[dict]:
    with _conn() as conn:
        rows = conn.execute("SELECT * FROM providers ORDER BY id").fetchall()
        return [dict(r) for r in rows]


def upsert_provider(name: str, base_url: str, api_key: str, source: str = "manual"):
    with _conn() as conn:
        conn.execute(
            """INSERT INTO providers (name, base_url, api_key, source, created_at)
               VALUES (?, ?, ?, ?, ?)
               ON CONFLICT(name) DO UPDATE SET base_url=excluded.base_url,
                   api_key=excluded.api_key, source=excluded.source""",
            (name, base_url, api_key, source, time.time()),
        )


def delete_provider(name: str):
    with _conn() as conn:
        conn.execute("DELETE FROM providers WHERE name=?", (name,))


def sync_env_providers():
    """把环境变量发现的 provider 导入数据库(不覆盖已存在的同名手动配置)"""
    from core import discover_env_providers

    existing = {p["name"] for p in list_providers()}
    for p in discover_env_providers():
        if p.name not in existing:
            upsert_provider(p.name, p.base_url, p.api_key, source="env")


# ---------------- price overrides ----------------

def list_price_overrides() -> dict:
    with _conn() as conn:
        rows = conn.execute("SELECT * FROM price_overrides").fetchall()
        return {r["model"]: [r["input_price"], r["output_price"]] for r in rows}


def set_price_override(model: str, input_price: float, output_price: float):
    with _conn() as conn:
        conn.execute(
            """INSERT INTO price_overrides (model, input_price, output_price)
               VALUES (?, ?, ?)
               ON CONFLICT(model) DO UPDATE SET input_price=excluded.input_price,
                   output_price=excluded.output_price""",
            (model, input_price, output_price),
        )


def delete_price_override(model: str):
    with _conn() as conn:
        conn.execute("DELETE FROM price_overrides WHERE model=?", (model,))


# ---------------- runs / history ----------------

def save_run(provider_name: str, filter_kw: str, results: list[dict]) -> int:
    ok = sum(1 for r in results if r["status"] == "ok")
    fail = sum(1 for r in results if r["status"] == "fail")
    timeout = sum(1 for r in results if r["status"] == "timeout")
    total_cost = sum(r["cost"] or 0 for r in results)
    total_tokens = sum(r["total_tokens"] or 0 for r in results)

    with _conn() as conn:
        cur = conn.execute(
            """INSERT INTO runs (created_at, provider_name, filter_kw, total, ok,
                   fail, timeout, total_cost, total_tokens)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            (time.time(), provider_name, filter_kw, len(results), ok, fail,
             timeout, total_cost, total_tokens),
        )
        run_id = cur.lastrowid
        conn.executemany(
            """INSERT INTO run_results (run_id, model, status, latency, error,
                   prompt_tokens, completion_tokens, total_tokens, cost, priced)
               VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""",
            [
                (run_id, r["model"], r["status"], r["latency"], r["error"],
                 r["prompt_tokens"], r["completion_tokens"], r["total_tokens"],
                 r["cost"], 1 if r["priced"] else 0)
                for r in results
            ],
        )
        return run_id


def list_runs(limit: int = 50) -> list[dict]:
    with _conn() as conn:
        rows = conn.execute(
            "SELECT * FROM runs ORDER BY id DESC LIMIT ?", (limit,)
        ).fetchall()
        return [dict(r) for r in rows]


def get_run(run_id: int) -> dict | None:
    with _conn() as conn:
        run = conn.execute("SELECT * FROM runs WHERE id=?", (run_id,)).fetchone()
        if not run:
            return None
        results = conn.execute(
            "SELECT * FROM run_results WHERE run_id=? ORDER BY status, model", (run_id,)
        ).fetchall()
        return {"run": dict(run), "results": [dict(r) for r in results]}


def delete_run(run_id: int):
    with _conn() as conn:
        conn.execute("DELETE FROM run_results WHERE run_id=?", (run_id,))
        conn.execute("DELETE FROM runs WHERE id=?", (run_id,))
