import sys
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import MagicMock

import pytest

sys.path.insert(0, str(Path(__file__).parent.parent / "src"))
import claude_api


def reply(*blocks, stop_reason="end_turn", stop_details=None):
    return SimpleNamespace(content=list(blocks), stop_reason=stop_reason, stop_details=stop_details)


def test_text_skips_thinking_blocks_that_now_open_a_reply():
    msg = reply(SimpleNamespace(type="thinking", thinking=""), SimpleNamespace(type="text", text="  כיתוב  "))
    assert claude_api.text(msg) == "כיתוב"


def test_text_reads_parsed_json_from_direct_http_calls():
    assert claude_api.text({"content": [{"type": "thinking", "thinking": ""}, {"type": "text", "text": "{}"}]}) == "{}"


def test_text_raises_on_refusal_instead_of_returning_an_empty_caption():
    msg = reply(stop_reason="refusal", stop_details=SimpleNamespace(category="general_harms"))
    with pytest.raises(claude_api.ClaudeReplyError, match="general_harms"):
        claude_api.text(msg)


def test_text_raises_when_thinking_used_the_whole_budget():
    with pytest.raises(claude_api.ClaudeReplyError):
        claude_api.text(reply(SimpleNamespace(type="thinking", thinking=""), stop_reason="max_tokens"))


def test_create_adds_thinking_room_effort_and_fallback_for_opus():
    client = MagicMock()
    claude_api.create(client, model=claude_api.MODEL, max_tokens=30, temperature=0.7,
                      messages=[{"role": "user", "content": "x"}])
    kwargs = client.messages.create.call_args.kwargs
    assert kwargs["model"] == "claude-opus-5-5"
    assert kwargs["max_tokens"] == 30 + claude_api.THINKING_ROOM
    assert kwargs["output_config"] == {"effort": "medium"}
    assert "temperature" not in kwargs
    assert kwargs["extra_headers"] == {"anthropic-beta": claude_api.FALLBACK_BETA}
    assert kwargs["extra_body"] == {"fallbacks": "default"}
    assert "tool_choice" not in kwargs and "thinking" not in kwargs


def test_create_uses_low_effort_and_no_fallback_for_haiku():
    client = MagicMock()
    claude_api.create(client, model=claude_api.MODEL_FAST, max_tokens=200, messages=[])
    kwargs = client.messages.create.call_args.kwargs
    assert kwargs["output_config"] == {"effort": "low"}
    assert "extra_body" not in kwargs and "extra_headers" not in kwargs


def test_large_budgets_are_kept_and_small_ones_capped_for_non_streaming():
    assert claude_api.request_body(max_tokens=20000, messages=[])["max_tokens"] == 20000
    assert claude_api.request_body(max_tokens=12000, messages=[])["max_tokens"] == claude_api.NON_STREAMING_CAP


def test_no_script_still_names_a_retired_model_or_reads_content_zero():
    src = Path(__file__).parent.parent / "src"
    for path in src.glob("*.py"):
        if path.name == "claude_api.py":
            continue
        code = path.read_text(encoding="utf-8")
        for old in ("claude-opus-4-8", "claude-sonnet-4-6", "claude-haiku-4-5"):
            assert old not in code, f"{path.name} still uses {old}"
        assert ".content[0].text" not in code and '["content"][0]["text"]' not in code, path.name
