"""pricing.py - 模型官方定价表 + 费用计算

价格单位: 美元 / 每百万 token (USD per 1M tokens)
数据来源: 各厂商官方定价页 (2026-06)
匹配逻辑: 按模型名做归一化子串匹配,匹配不上返回 None(未知)
"""

# (input_price, output_price) per 1M tokens, USD
BUILTIN_PRICING = {
    # ---- Anthropic Claude ----
    "claude-opus-4": (15.0, 75.0),
    "claude-opus-4-5": (5.0, 25.0),
    "claude-opus-4-6": (5.0, 25.0),
    "claude-opus-4-7": (5.0, 25.0),
    "claude-opus-4-8": (5.0, 25.0),
    "claude-sonnet-4": (3.0, 15.0),
    "claude-sonnet-4-5": (3.0, 15.0),
    "claude-sonnet-4-6": (3.0, 15.0),
    "claude-haiku-4-5": (1.0, 5.0),
    "claude-haiku-4": (1.0, 5.0),
    "claude-3-5-sonnet": (3.0, 15.0),
    "claude-3-5-haiku": (0.8, 4.0),
    "claude-3-opus": (15.0, 75.0),
    "claude-3-haiku": (0.25, 1.25),
    # ---- OpenAI ----
    "gpt-5.5": (1.25, 10.0),
    "gpt-5": (1.25, 10.0),
    "gpt-4.1": (2.0, 8.0),
    "gpt-4.1-mini": (0.4, 1.6),
    "gpt-4.1-nano": (0.1, 0.4),
    "gpt-4o": (2.5, 10.0),
    "gpt-4o-mini": (0.15, 0.6),
    "o3": (2.0, 8.0),
    "o3-mini": (1.1, 4.4),
    "o1": (15.0, 60.0),
    "o1-mini": (1.1, 4.4),
    # ---- Google Gemini ----
    "gemini-3.1-pro": (1.25, 10.0),
    "gemini-3-pro": (1.25, 10.0),
    "gemini-2.5-pro": (1.25, 10.0),
    "gemini-2.5-flash": (0.3, 2.5),
    "gemini-2.0-flash": (0.1, 0.4),
    "gemini-1.5-pro": (1.25, 5.0),
    "gemini-1.5-flash": (0.075, 0.3),
    # ---- DeepSeek ----
    "deepseek-v4": (0.27, 1.1),
    "deepseek-v3": (0.27, 1.1),
    "deepseek-chat": (0.27, 1.1),
    "deepseek-r1": (0.55, 2.19),
    "deepseek-reasoner": (0.55, 2.19),
    # ---- Moonshot / Kimi ----
    "kimi-k2": (0.6, 2.5),
    "moonshot-v1": (0.84, 0.84),
    # ---- Qwen ----
    "qwen-max": (1.6, 6.4),
    "qwen-plus": (0.4, 1.2),
    "qwen-turbo": (0.05, 0.2),
}


def normalize_model_name(model_id: str) -> str:
    """去掉常见前缀和后缀,便于匹配定价表"""
    name = model_id.lower()
    # 去掉路由前缀 pa/  claude-  vendor/
    if "/" in name:
        name = name.split("/")[-1]
    # 去掉日期后缀 -20250514 和路由后缀 -dd -hs -r -ppinfra -1m
    return name


def match_pricing(model_id: str, overrides: dict | None = None) -> tuple[float, float] | None:
    """返回 (input_price, output_price) per 1M tokens, 匹配不上返回 None

    overrides: 用户自定义价格 {model_id: [input, output]},优先级最高,精确匹配
    """
    if overrides:
        # 精确匹配优先
        if model_id in overrides:
            p = overrides[model_id]
            return (p[0], p[1])

    name = normalize_model_name(model_id)

    # 按最长 key 优先匹配,避免 claude-opus-4 抢了 claude-opus-4-6 的匹配
    best = None
    best_len = 0
    for key, price in BUILTIN_PRICING.items():
        if key in name and len(key) > best_len:
            best = price
            best_len = len(key)
    return best


def calc_cost(
    model_id: str,
    prompt_tokens: int,
    completion_tokens: int,
    overrides: dict | None = None,
) -> tuple[float | None, bool]:
    """计算单次请求费用(美元),返回 (cost, priced)

    priced=False 表示没匹配到定价,cost 为 None
    """
    pricing = match_pricing(model_id, overrides)
    if pricing is None:
        return None, False
    input_price, output_price = pricing
    cost = (prompt_tokens / 1_000_000) * input_price + (
        completion_tokens / 1_000_000
    ) * output_price
    return cost, True
