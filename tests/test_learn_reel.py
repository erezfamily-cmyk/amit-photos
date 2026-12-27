import importlib.util
import json
import sys
from datetime import datetime
from pathlib import Path

import pytest

SKILL = Path(__file__).resolve().parents[1] / ".claude/skills/learn-reel"


def load(name):
    spec = importlib.util.spec_from_file_location(f"learn_reel_{name}", SKILL / "scripts" / f"{name}.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


EXAMPLES = sorted((SKILL / "examples").glob("*.json"))


@pytest.mark.parametrize("path", EXAMPLES, ids=lambda p: p.stem)
def test_posts_send_people_to_the_same_photo(path):
    spec = json.loads(path.read_text(encoding="utf-8"))
    instagram, facebook = load("captions").build(spec)
    assert facebook.splitlines()[-1].startswith(f"https://amitphotos.com/learn/{spec['photo_id']}?utm_source=facebook")
    assert "http" not in instagram and "בקישור בביו" in instagram
    assert spec["title"] in instagram and spec["title"] in facebook
    assert instagram.count("#") <= 8


def test_caption_with_its_own_link_is_refused():
    spec = json.loads(EXAMPLES[0].read_text(encoding="utf-8"))
    spec["caption"]["body"] += " https://example.com"
    with pytest.raises(ValueError):
        load("captions").build(spec)


def test_photo_id_from_link_or_id():
    parse = load("fetch_analysis").photo_id_from
    assert parse("https://amitphotos.com/learn/abc_DEF-123?utm_source=x") == "abc_DEF-123"
    assert parse("abc_DEF-123") == "abc_DEF-123"
    with pytest.raises(ValueError):
        parse("https://example.com/learn/abc_DEF-123")


def make_work(tmp_path):
    (tmp_path / "reel.mp4").write_bytes(b"video")
    (tmp_path / "instagram.txt").write_text("a", encoding="utf-8")
    (tmp_path / "facebook.txt").write_text("b", encoding="utf-8")
    (tmp_path / "reel.json").write_text(EXAMPLES[0].read_text(encoding="utf-8"), encoding="utf-8")
    return tmp_path


def test_publish_stops_when_anything_changed_after_approval(tmp_path, monkeypatch):
    publish, work = load("publish"), make_work(tmp_path)
    monkeypatch.setattr(publish, "gh", lambda *a, **k: pytest.fail("contacted GitHub"))
    code = publish.approval_code(work)
    (work / "facebook.txt").write_text("changed", encoding="utf-8")
    monkeypatch.setattr(sys, "argv", ["publish.py", str(work), "--approved", code])
    with pytest.raises(SystemExit, match="changed since"):
        publish.main()


def test_publish_does_not_post_twice(tmp_path, monkeypatch):
    publish, work = load("publish"), make_work(tmp_path)
    monkeypatch.setattr(publish, "gh", lambda *a, **k: pytest.fail("contacted GitHub"))
    (work / "published.json").write_text("{}")
    monkeypatch.setattr(sys, "argv", ["publish.py", str(work), "--approved", publish.approval_code(work)])
    with pytest.raises(SystemExit, match="Already sent"):
        publish.main()


def test_handoff_names_the_page_and_a_failed_network():
    spec = json.loads(EXAMPLES[0].read_text(encoding="utf-8"))
    text = load("publish").handoff(spec, datetime(2026, 12, 27, 20, 0), {"facebook": "123"})
    assert f"https://amitphotos.com/learn/{spec['photo_id']}" in text
    assert "watch/?v=123" in text and "אינסטגרם: לא פורסם" in text
