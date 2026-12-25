"""Shared Claude settings for every script: which model, how much it thinks, and reading replies.

Opus 5.5 always thinks (Haiku 5.5 and Sonnet 5.5 do by default). Two things follow:
- a reply can start with a "thinking" block, so text must be read by block type, never content[0];
- thinking counts toward max_tokens, so a budget sized for the reply alone can end before any text.
`create()` handles both: the caller passes the reply budget, and room for thinking is added here.
"""

MODEL = "claude-opus-5-5"        # captions, analyses, reports
MODEL_SONNET = "claude-sonnet-5-5"
MODEL_FAST = "claude-haiku-5-5"  # high-volume tagging and classification

# Opus/Sonnet: if a safety classifier declines, the API retries on the model Anthropic
# recommends for that case inside the same call. Haiku 5.5 has no server-side fallback.
FALLBACK_BETA = "server-side-fallback-2026-07-01"
NO_FALLBACK_MODELS = {MODEL_FAST}

THINKING_ROOM = 6000
NON_STREAMING_CAP = 16000
SAMPLING_PARAMS = ("temperature", "top_p", "top_k")  # rejected by current models


class ClaudeReplyError(RuntimeError):
    """The model declined, or returned no usable text."""


def default_effort(model):
    return "low" if model == MODEL_FAST else "medium"


def request_body(*, model=MODEL, max_tokens, effort=None, **params):
    """Body for a Messages request, for code that calls the HTTP API directly."""
    for name in SAMPLING_PARAMS:
        params.pop(name, None)
    output_config = dict(params.pop("output_config", None) or {})
    output_config["effort"] = effort or output_config.get("effort") or default_effort(model)
    budget = max(max_tokens, min(max_tokens + THINKING_ROOM, NON_STREAMING_CAP))
    return {"model": model, "max_tokens": budget, "output_config": output_config, **params}


def fallback_extras(model):
    """(extra headers, extra body) that turn on server-side fallback where the model supports it."""
    if model in NO_FALLBACK_MODELS:
        return {}, {}
    return {"anthropic-beta": FALLBACK_BETA}, {"fallbacks": "default"}


def create(client, *, model=MODEL, max_tokens, effort=None, **params):
    """client.messages.create with current-model settings. `max_tokens` is the reply budget."""
    extra_headers = dict(params.pop("extra_headers", None) or {})
    extra_body = dict(params.pop("extra_body", None) or {})
    body = request_body(model=model, max_tokens=max_tokens, effort=effort, **params)
    headers, fallback_body = fallback_extras(model)
    extra_headers.update(headers)
    extra_body.update(fallback_body)
    if extra_headers:
        body["extra_headers"] = extra_headers
    if extra_body:
        body["extra_body"] = extra_body
    return client.messages.create(**body)


def _field(obj, name):
    return obj.get(name) if isinstance(obj, dict) else getattr(obj, name, None)


def text(message):
    """All text blocks of a reply (SDK object or parsed JSON), joined and stripped.

    Raises ClaudeReplyError when the model declined or wrote no text."""
    stop_reason = _field(message, "stop_reason")
    if stop_reason == "refusal":
        details = _field(message, "stop_details")
        category = _field(details, "category") if details else None
        raise ClaudeReplyError(f"Claude declined the request (category: {category})")
    parts = []
    for block in _field(message, "content") or []:
        if _field(block, "type") == "text" and isinstance(_field(block, "text"), str):
            parts.append(_field(block, "text"))
    joined = "\n".join(parts).strip()
    if not joined:
        raise ClaudeReplyError(f"Claude returned no text (stop_reason: {stop_reason})")
    return joined
