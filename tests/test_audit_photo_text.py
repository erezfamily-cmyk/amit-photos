"""Selection and report logic of the photo text audit; no network, no model calls."""
import json
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))
sys.path.insert(0, str(ROOT / "src"))

import audit_photo_text as apt  # noqa: E402


def png_bytes(w, h):
    import io
    from PIL import Image
    buf = io.BytesIO()
    Image.new("RGB", (w, h), (200, 100, 50)).save(buf, format="PNG")
    return buf.getvalue()


def photo(pid, title, category="ישראל", description="יש"):
    return {"id": pid, "title": title, "category": category, "description": description,
            "thumbnail": f"/photos/thumb/{pid}.webp"}


def test_category_name_as_title_is_weak():
    photos = [photo("a", "ישראל"), photo("b", "בעלי חיים", "פרחים וצמחים"),
              photo("c", "בעלי חיים", "בעלי חיים"), photo("d", "שקיעה בים המלח")]
    weak = apt.weak_photos(photos)
    assert weak["a"] == ["title is only a category name"]
    assert "b" in weak and "c" in weak
    assert "d" not in weak


def test_title_shared_by_many_photos_is_weak_but_a_pair_is_not():
    photos = [photo(str(i), "טחנת רוח הולנדית", "הולנד") for i in range(4)]
    photos += [photo("x", "גשר עתיק"), photo("y", "גשר עתיק")]
    weak = apt.weak_photos(photos)
    assert weak["0"] == ["title shared by 4 photos"]
    assert "x" not in weak and "y" not in weak


def test_missing_description_and_audit_mismatch_are_reasons():
    photos = [photo("a", "נהר בפירנצה", description=""), photo("b", "גשר אבן")]
    weak = apt.weak_photos(photos, audit={"b": {"title_fits": False}})
    assert weak["a"] == ["no description"]
    assert weak["b"] == ["title does not match the picture"]


def test_third_party_ids_accepts_list_or_dict_and_missing_file(tmp_path):
    f = tmp_path / "tpa.json"
    f.write_text(json.dumps({"ids": ["a", {"id": "b"}]}))
    assert apt.third_party_ids(f) == {"a", "b"}
    f.write_text(json.dumps(["c"]))
    assert apt.third_party_ids(f) == {"c"}
    assert apt.third_party_ids(tmp_path / "missing.json") == set()


def test_parse_json_tolerates_surrounding_text():
    assert apt.parse_json('{"a": 1}') == {"a": 1}
    assert apt.parse_json('Here:\n{"a": 2}\nthanks') == {"a": 2}


def test_markdown_escapes_cells_and_says_nothing_was_written():
    p = photo("a", "כותרת | עם <b>", description="")
    report = {
        "summary": {"audited": 1, "skipped_third_party": 0, "title_mismatch": 0,
                    "category_mismatch": 1, "proposals": 1, "errors": 0},
        "audit": [{"id": "a", "title_fits": True, "category_fits": False, "place_move": True,
                   "suggested_category": "איטליה", "note": "Ponte Vecchio"}],
        "missing_thumbnails": ["a"],
        "proposals": [{"id": "a", "reasons": ["no description"], "title_he": "גשר | ישן",
                       "title_en": "Old <Bridge>", "description_he": "ד", "description_en": "d"}],
        "errors": [],
    }
    md = apt.render_markdown(report, {"a": p})
    assert "דבר לא נכתב לאתר" in md
    assert "&#124;" in md and "<b>" not in md and "&lt;Bridge&gt;" in md
    assert 'src="https://amitphotos.com/photos/thumb/a.webp"' in md
    for line in md.splitlines():
        if line.startswith("| <a"):
            assert line.count(" | ") == 4  # 5 columns, no cell broke the table


def test_requests_use_current_models_and_structured_output(monkeypatch):
    calls = []

    class FakeMessages:
        def create(self, **body):
            calls.append(body)
            return {"stop_reason": "end_turn", "content": [{"type": "thinking", "thinking": ""},
                    {"type": "text", "text": '{"title_fits": true, "category_fits": true, '
                                             '"suggested_category": "", "note": "ok"}'}]}

    class FakeClient:
        messages = FakeMessages()

    class FakeSession:
        def get(self, url, timeout):
            class R:
                content = png_bytes(3000, 2000)
                status_code = 200
                headers = {"content-type": "image/png"}
                def raise_for_status(self):
                    pass
            return R()

    verdict = apt.audit_one(FakeClient(), FakeSession(), photo("a", "ישראל"), {"ישראל"})
    assert verdict["title_fits"] is True
    body = calls[0]
    assert body["model"] == "claude-haiku-5-5"
    assert body["output_config"]["format"]["type"] == "json_schema"
    assert body["output_config"]["effort"] == "low"
    assert "temperature" not in body and "fallbacks" not in body.get("extra_body", {})


def test_category_flags_count_only_moves_between_places():
    cats = {"ספרד ואנדורה", "איטליה", "גרמניה", "פרחים וצמחים"}
    flag = {"category_fits": False}
    assert apt.place_move({**flag, "suggested_category": "איטליה"}, photo("a", "t", "ספרד ואנדורה"), cats)
    assert not apt.place_move({**flag, "suggested_category": "פרחים וצמחים"}, photo("a", "t", "גרמניה"), cats)
    assert not apt.place_move({**flag, "suggested_category": "דובאי"}, photo("a", "t", "גרמניה"), cats)  # not a category
    assert not apt.place_move({**flag, "suggested_category": "גרמניה"}, photo("a", "t", "גרמניה"), cats)
    assert not apt.place_move({"category_fits": True, "suggested_category": "איטליה"}, photo("a", "t", "גרמניה"), cats)


def test_large_images_are_scaled_down_to_jpeg():
    import io
    from PIL import Image
    out = apt.image_bytes(png_bytes(6000, 3000))
    img = Image.open(io.BytesIO(out))
    assert img.format == "JPEG" and max(img.size) == apt.MAX_SIDE


def test_missing_thumbnail_is_its_own_error():
    class R:
        status_code = 404
    class S:
        def get(self, url, timeout):
            return R()
    import pytest
    with pytest.raises(apt.ThumbMissing):
        apt.image_block(photo("a", "t"), S())
