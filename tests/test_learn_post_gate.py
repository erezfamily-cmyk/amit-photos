import json
import os

os.environ.setdefault("LEARN_CAROUSEL", "0")  # publish tests never build slides over the network
import sys
import tempfile
import unittest
from unittest import mock

sys.path.insert(0, os.path.join(os.path.dirname(__file__), "..", "src"))

from PIL import Image, ImageDraw  # noqa: E402

import learn_post_gate as gate  # noqa: E402


def wall_with_block(x0, x1, y0=0.05, y1=0.80, size=(600, 400)):
    """Beige wall with one strongly coloured block, like the blue window on a brick wall."""
    image = Image.new("RGB", size, (214, 190, 150))
    ImageDraw.Draw(image).rectangle([x0 * size[0], y0 * size[1], x1 * size[0], y1 * size[1]], fill=(20, 60, 170))
    return image


class CleanLeadTests(unittest.TestCase):
    def test_removes_the_bold_heading_and_cuts_at_a_sentence_end(self):
        html = "<p><strong>סימטריה מרכזית:</strong> החלון במרכז הפריים. הוא בולט מאוד והצבע חזק מאוד ובולט על הקיר העתיק שמסביב לו ואין שם עוד שום דבר אחר בפריים הזה כלל וכלל ועוד המשך ארוך.</p><p>עוד</p>"
        lead = gate.clean_lead(html, limit=60)
        self.assertFalse(lead.startswith("סימטריה מרכזית"))
        self.assertTrue(lead.endswith("."))
        self.assertEqual(lead, "החלון במרכז הפריים.")

    def test_without_a_sentence_end_it_cuts_at_a_word_with_an_ellipsis(self):
        lead = gate.clean_lead("<p>" + "מילה " * 80 + "</p>", limit=40)
        self.assertTrue(lead.endswith("…"))
        self.assertLessEqual(len(lead), 42)


class ExifTests(unittest.TestCase):
    def test_exif_line_has_only_real_fields(self):
        self.assertEqual(gate.format_exif_line({"aperture": 8, "shutter": 0.01, "iso": 200, "focal": 70}), "f/8 · 1/100s · ISO 200 · 70mm")
        self.assertEqual(gate.format_exif_line({"aperture": 2.8}), "f/2.8")
        self.assertIsNone(gate.format_exif_line(None))
        self.assertIsNone(gate.format_exif_line({}))

    def test_camera_values_that_contradict_the_exif_are_reported(self):
        exif = {"aperture": 8, "shutter": 0.01, "iso": 200, "focal": 70}
        wrong = {"aperture": {"value": "f/8.0"}, "shutter": {"value": "1/250s"}, "iso": {"value": "100"}, "focal": {"value": "35mm"}}
        problems = gate.verify_camera(wrong, exif)
        self.assertEqual(len(problems), 3)
        self.assertTrue(any("ISO 100" in p for p in problems))
        self.assertTrue(any("35" in p for p in problems))
        self.assertTrue(any("1/250" in p for p in problems))
        right = {"aperture": {"value": "f/8.0"}, "shutter": {"value": "1/100s"}, "iso": {"value": "200"}, "focal": {"value": "70mm"}}
        self.assertEqual(gate.verify_camera(right, exif), [])

    def test_without_exif_nothing_can_be_verified(self):
        self.assertTrue(gate.verify_camera({"iso": {"value": "100"}}, None)[0].startswith("no EXIF"))

    def test_the_values_a_visitor_reads_are_parsed_from_the_page(self):
        html = "<div>צמצם f/8.0 צמצם סגור</div><div>מהירות תריס 1/250s תאורה</div><div>ISO 100 אור יום</div><div>מרחק מוקד 35mm עדשה</div><script>ISO 999 </script>"
        camera = gate.parse_page_camera(html)
        self.assertEqual({k: v["value"] for k, v in camera.items()}, {"aperture": "f/8.0", "shutter": "1/250", "iso": "100", "focal": "35mm"})

    def test_load_exif_reads_the_photo_record(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "photos.json")
            with open(path, "w", encoding="utf-8") as handle:
                json.dump([{"id": "a", "exif": {"aperture": 8, "iso": 200}}, {"id": "b", "exif": {}}, {"id": "c"}], handle)
            self.assertEqual(gate.load_exif("a", path), {"aperture": 8, "iso": 200})
            self.assertIsNone(gate.load_exif("b", path))
            self.assertIsNone(gate.load_exif("c", path))
            self.assertIsNone(gate.load_exif("missing", path))
            self.assertIsNone(gate.load_exif("a", os.path.join(folder, "nope.json")))


class MeasurementTests(unittest.TestCase):
    def test_a_block_in_the_right_third_is_measured_right_of_centre(self):
        measurement = gate.measure_subject(wall_with_block(0.51, 0.74))
        self.assertIsNotNone(measurement)
        self.assertAlmostEqual(measurement["center"][0], 0.625, delta=0.05)
        self.assertEqual(gate.describe_position(measurement["center"][0]), "right of centre")

    def test_a_centred_block_is_measured_at_the_centre(self):
        measurement = gate.measure_subject(wall_with_block(0.40, 0.60))
        self.assertAlmostEqual(measurement["center"][0], 0.5, delta=0.04)
        self.assertEqual(gate.describe_position(measurement["center"][0]), "near the centre")

    def test_a_flat_image_has_no_subject(self):
        self.assertIsNone(gate.measure_subject(Image.new("RGB", (300, 200), (10, 10, 10))))


class CompositionCheckTests(unittest.TestCase):
    def setUp(self):
        self.right = gate.measure_subject(wall_with_block(0.51, 0.74))
        self.centre = gate.measure_subject(wall_with_block(0.40, 0.60))

    def test_the_window_case_symmetry_and_centred_claims_are_flagged(self):
        text = "התמונה בנויה על סימטריה כמעט מושלמת, החלון הכחול ממוקם במרכז הפריים"
        problems = gate.verify_composition("symmetry", text, self.right)
        self.assertEqual(len(problems), 2)
        self.assertTrue(any("symmetry" in p for p in problems))
        self.assertTrue(any("centred" in p for p in problems))

    def test_the_corrected_analysis_passes(self):
        text = "החלון תופס שליש ימני: מרכזו קרוב לקו השליש הימני"
        self.assertEqual(gate.verify_composition("rule_of_thirds", text, self.right), [])

    def test_a_truly_centred_subject_passes_symmetry_and_fails_a_thirds_claim(self):
        self.assertEqual(gate.verify_composition("symmetry", "סימטריה: הנושא במרכז הפריים", self.centre), [])
        problems = gate.verify_composition("rule_of_thirds", "הנושא על קו השליש הימני", self.centre)
        self.assertTrue(problems)

    def test_no_measurement_means_a_human_check_not_a_pass(self):
        self.assertIn("could not be measured", gate.verify_composition("symmetry", "x", None)[0])


class CaptionTests(unittest.TestCase):
    def test_captions_have_no_heading_prefix_and_carry_the_link_only_on_facebook(self):
        facebook, instagram = gate.build_captions("חלון", "החלון בשליש הימני.", "f/8 · 1/100s · ISO 200 · 70mm", "https://amitphotos.com/learn/x", ["חוק השליש", "אדריכלות"], "חוק השליש")
        self.assertIn("📸 חלון", facebook)
        self.assertIn("📏 f/8 · 1/100s · ISO 200 · 70mm", facebook)
        self.assertIn("https://amitphotos.com/learn/x", facebook)
        self.assertNotIn("https://", instagram)
        self.assertIn("#חוקהשליש", facebook)
        self.assertIn("#amitphotos", instagram)
        self.assertIn("בקישור בביו", instagram)
        self.assertIn("ספרו בתגובות", facebook)
        self.assertIn("ספרו בתגובות", instagram)

    def test_instagram_has_five_fixed_tags_and_at_most_three_topic_tags(self):
        _, instagram = gate.build_captions("t", "lead", None, "https://amitphotos.com/learn/x",
                                           ["צילום", "פרח", "שחור לבן", "בוקה", "מאקרו"], "מרחב שלילי")
        tags = instagram.splitlines()[-1].split()
        self.assertEqual(tags[:5], gate.FIXED_TAGS)
        self.assertEqual(tags[5:], ["#פרח", "#שחורלבן", "#בוקה"])
        self.assertEqual(len(tags), len(set(tags)))

    def test_no_exif_line_means_no_camera_numbers(self):
        facebook, instagram = gate.build_captions("t", "lead", None, "https://amitphotos.com/learn/x", [], "חוק השליש")
        self.assertNotIn("📏", facebook)
        self.assertNotIn("📏", instagram)


class DraftTests(unittest.TestCase):
    def data(self, rule, html):
        return {"photo_id": "p1", "title": "חלון", "composition_rule": rule, "composition_html": html, "thumbnail": "/photos/thumb/p1.webp", "tags": ["a"]}

    def test_measurement_findings_are_notes_not_blocks(self):
        right = gate.measure_subject(wall_with_block(0.51, 0.74))
        draft = gate.make_draft(self.data("symmetry", "<p><strong>סימטריה:</strong> הדלת קרובה למרכז הפריים יותר מהמומלץ.</p>"), {}, None, right)
        self.assertTrue(draft["publishable"], "a measurement finding alone never blocks")
        self.assertTrue(any(n.startswith("measurement note:") for n in draft["notes"]))

    def test_the_window_mistake_blocks_publication(self):
        right = gate.measure_subject(wall_with_block(0.51, 0.74))
        exif = {"aperture": 8, "shutter": 0.01, "iso": 200, "focal": 70}
        camera = {"iso": {"value": "100"}}
        draft = gate.make_draft(self.data("symmetry", "<p><strong>סימטריה:</strong> החלון ממוקם במרכז הפריים.</p>"), camera, exif, right)
        self.assertFalse(draft["publishable"])
        self.assertTrue(draft["problems"])

    def test_a_consistent_analysis_is_publishable_and_uses_the_real_exif(self):
        right = gate.measure_subject(wall_with_block(0.51, 0.74))
        exif = {"aperture": 8, "shutter": 0.01, "iso": 200, "focal": 70}
        draft = gate.make_draft(self.data("rule_of_thirds", "<p><strong>חוק השליש:</strong> החלון בשליש הימני.</p>"), {"iso": {"value": "200"}}, exif, right)
        self.assertTrue(draft["publishable"])
        self.assertIn("f/8 · 1/100s · ISO 200 · 70mm", draft["facebook"])
        self.assertTrue(draft["image_url"].startswith("https://www.amitphotos.com/"))

    def test_a_missing_measurement_is_a_note_not_a_hard_block_and_missing_exif_adds_no_numbers(self):
        draft = gate.make_draft(self.data("rule_of_thirds", "<p><strong>x:</strong> טקסט.</p>"), {}, None, None)
        self.assertTrue(draft["publishable"])
        self.assertTrue(draft["notes"])
        self.assertNotIn("📏", draft["facebook"])


class EmailAndPublishTests(unittest.TestCase):
    def draft(self, ok=True):
        return {"title": "חלון", "image_url": "https://www.amitphotos.com/photos/thumb/p1.webp", "facebook": "fb <b>text</b>", "instagram": "ig text",
                "learn_url": "https://amitphotos.com/learn/p1", "problems": [] if ok else ["rule 'symmetry' but the centre is at 62%"], "notes": ["n"], "publishable": ok}

    def test_the_approval_mail_shows_the_draft_the_checks_and_the_approval_path_and_escapes_html(self):
        subject, html = gate.build_approval_email(self.draft(True), "https://github.com/o/r/actions/runs/1")
        self.assertIn("אישור פרסום", subject)
        self.assertIn("https://github.com/o/r/actions/runs/1", html)
        self.assertIn("Approve and deploy", html)
        self.assertIn("&lt;b&gt;text&lt;/b&gt;", html)
        self.assertNotIn("<b>text</b>", html)

    def test_a_blocked_draft_mail_says_it_was_stopped(self):
        subject, html = gate.build_approval_email(self.draft(False), "https://github.com/o/r/actions/runs/2")
        self.assertIn("לא מפרסם", subject)
        self.assertIn("הפוסט נעצר", html)
        self.assertNotIn("Approve and deploy", html)

    def test_send_email_uses_the_secrets_from_the_environment_and_never_prints_them(self):
        response = mock.Mock(ok=True, status_code=200)
        http = mock.Mock()
        http.post.return_value = response
        with mock.patch.dict(os.environ, {"RESEND_API_KEY": "re_secret_value", "APPROVAL_EMAIL": "owner@example.com"}), mock.patch("builtins.print") as printed:
            self.assertTrue(gate.send_email("s", "<p>h</p>", requests_module=http))
        call = http.post.call_args
        self.assertEqual(call.kwargs["json"]["to"], ["owner@example.com"])
        self.assertEqual(call.kwargs["headers"]["Authorization"], "Bearer re_secret_value")
        self.assertNotIn("re_secret_value", " ".join(str(c) for c in printed.call_args_list))
        self.assertNotIn("owner@example.com", " ".join(str(c) for c in printed.call_args_list))

    def test_without_secrets_no_mail_is_sent(self):
        http = mock.Mock()
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertFalse(gate.send_email("s", "h", requests_module=http))
        http.post.assert_not_called()

    def test_publish_refuses_a_draft_that_did_not_pass_and_posts_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "draft.json")
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(self.draft(False), handle)
            with mock.patch.object(gate, "post_to_facebook") as fb, mock.patch.object(gate, "post_to_instagram") as ig:
                with self.assertRaises(SystemExit):
                    gate.publish(path)
            fb.assert_not_called()
            ig.assert_not_called()

    def test_publish_saves_the_approved_analysis_first_and_then_posts_to_both_networks(self):
        order = []
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "draft.json")
            draft = self.draft(True)
            draft["analysis"] = {"photo_id": "p1", "composition_rule": "rule_of_thirds"}
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(draft, handle)
            with mock.patch.object(gate, "save_analysis", side_effect=lambda a: order.append("save") or True) as save, \
                    mock.patch.object(gate, "post_to_facebook", side_effect=lambda *a: order.append("fb") or True) as fb, \
                    mock.patch.object(gate, "post_to_instagram", side_effect=lambda *a: order.append("ig") or True) as ig:
                gate.publish(path)
            save.assert_called_once_with({"photo_id": "p1", "composition_rule": "rule_of_thirds"})
            fb.assert_called_once_with("https://www.amitphotos.com/photos/thumb/p1.webp", "fb <b>text</b>")
            ig.assert_called_once_with("https://www.amitphotos.com/photos/thumb/p1.webp", "ig text")
        self.assertEqual(order, ["save", "fb", "ig"])

    def test_publish_reports_the_post_links_in_the_summary_and_a_published_email(self):
        with tempfile.TemporaryDirectory() as folder:
            path, summary = os.path.join(folder, "draft.json"), os.path.join(folder, "summary.md")
            draft = self.draft(True)
            draft["analysis"] = {"photo_id": "p1", "composition_rule": "rule_of_thirds"}
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(draft, handle)
            with mock.patch.dict(os.environ, {"GITHUB_STEP_SUMMARY": summary}), \
                    mock.patch.object(gate, "save_analysis", return_value=True), \
                    mock.patch.object(gate, "post_to_facebook", return_value="https://www.facebook.com/123_456"), \
                    mock.patch.object(gate, "post_to_instagram", return_value=""), \
                    mock.patch.object(gate, "send_email", return_value=True) as mail:
                gate.publish(path)
            with open(summary, encoding="utf-8") as handle:
                text = handle.read()
        self.assertIn("https://www.facebook.com/123_456", text)
        self.assertIn("https://amitphotos.com/learn/p1", text)
        self.assertIn("אינסטגרם: לא פורסם", text)
        subject, html = mail.call_args.args
        self.assertTrue(subject.startswith("פורסם:"))
        self.assertIn('href="https://www.facebook.com/123_456"', html)
        self.assertEqual(mail.call_args.kwargs["label"], "published e-mail")

    def test_facebook_returns_the_post_permalink_and_falls_back_to_the_id_link(self):
        posted = mock.Mock(ok=True, status_code=200, json=lambda: {"id": "9", "post_id": "123_456"})
        link = mock.Mock(ok=True, json=lambda: {"permalink_url": "https://www.facebook.com/page/posts/456"})
        env = {"FACEBOOK_PAGE_ID": "123", "FACEBOOK_PAGE_TOKEN": "fb_secret"}
        with mock.patch.dict(os.environ, env), mock.patch("requests.post", return_value=posted), \
                mock.patch("requests.get", return_value=link) as get, mock.patch("builtins.print") as printed:
            self.assertEqual(gate.post_to_facebook("https://x/i.webp", "m"), "https://www.facebook.com/page/posts/456")
        self.assertTrue(get.call_args.args[0].endswith("/123_456"))
        self.assertNotIn("fb_secret", " ".join(str(c) for c in printed.call_args_list))
        with mock.patch.dict(os.environ, env), mock.patch("requests.post", return_value=posted), \
                mock.patch("requests.get", side_effect=RuntimeError("down")), mock.patch("builtins.print"):
            self.assertEqual(gate.post_to_facebook("https://x/i.webp", "m"), "https://www.facebook.com/123_456",
                             "a post that went up is still reported, with a link built from its id")
        with mock.patch.dict(os.environ, env), mock.patch("requests.post", return_value=mock.Mock(ok=False, status_code=400)), \
                mock.patch("builtins.print"):
            self.assertEqual(gate.post_to_facebook("https://x/i.webp", "m"), "")

    def test_instagram_returns_the_media_permalink(self):
        container = mock.Mock(ok=True, json=lambda: {"id": "c1"})
        published = mock.Mock(ok=True, json=lambda: {"id": "m1"})
        status = mock.Mock(ok=True, json=lambda: {"status_code": "FINISHED"})
        link = mock.Mock(ok=True, json=lambda: {"permalink": "https://www.instagram.com/p/ABC/"})
        env = {"INSTAGRAM_USER_ID": "u", "INSTAGRAM_PAGE_TOKEN": "ig_secret"}
        with mock.patch.dict(os.environ, env), mock.patch.object(gate.time, "sleep"), \
                mock.patch("requests.post", side_effect=[container, published]), \
                mock.patch("requests.get", side_effect=[status, link]), mock.patch("builtins.print"):
            self.assertEqual(gate.post_to_instagram("https://x/i.webp", "c"), "https://www.instagram.com/p/ABC/")

    def test_instagram_posts_a_carousel_of_the_photo_and_the_extra_slides(self):
        ids = iter(["k1", "k2", "k3", "car", "m1"])
        posts = []

        def post(url, data=None, timeout=None):
            posts.append(dict(data or {}))
            return mock.Mock(ok=True, status_code=200, json=lambda: {"id": next(ids)})

        finished = mock.Mock(ok=True, json=lambda: {"status_code": "FINISHED", "permalink": "https://www.instagram.com/p/C/"})
        env = {"INSTAGRAM_USER_ID": "u", "INSTAGRAM_PAGE_TOKEN": "t"}
        with mock.patch.dict(os.environ, env), mock.patch.object(gate.time, "sleep"), mock.patch("requests.post", side_effect=post), \
                mock.patch("requests.get", return_value=finished), mock.patch("builtins.print"):
            link = gate.post_to_instagram("https://x/1.webp", "cap", ["https://x/2.jpg", "https://x/3.jpg"])
        self.assertEqual(link, "https://www.instagram.com/p/C/")
        self.assertEqual([p.get("image_url") for p in posts[:3]], ["https://x/1.webp", "https://x/2.jpg", "https://x/3.jpg"])
        self.assertTrue(all(p.get("is_carousel_item") == "true" for p in posts[:3]))
        self.assertEqual(posts[3]["media_type"], "CAROUSEL")
        self.assertEqual(posts[3]["children"], "k1,k2,k3")
        self.assertEqual(posts[3]["caption"], "cap")
        self.assertEqual(posts[4]["creation_id"], "car")

    def test_a_failed_carousel_falls_back_to_the_single_photo(self):
        posts = []

        def post(url, data=None, timeout=None):
            posts.append(dict(data or {}))
            if data.get("is_carousel_item"):
                return mock.Mock(ok=False, status_code=400, json=lambda: {})
            return mock.Mock(ok=True, status_code=200, json=lambda: {"id": "x"})

        finished = mock.Mock(ok=True, json=lambda: {"status_code": "FINISHED"})
        with mock.patch.dict(os.environ, {"INSTAGRAM_USER_ID": "u", "INSTAGRAM_PAGE_TOKEN": "t"}), mock.patch.object(gate.time, "sleep"), \
                mock.patch("requests.post", side_effect=post), mock.patch("requests.get", return_value=finished), mock.patch("builtins.print"):
            self.assertTrue(gate.post_to_instagram("https://x/1.webp", "cap", ["https://x/2.jpg"]))
        self.assertEqual(posts[1], {"image_url": "https://x/1.webp", "caption": "cap", "access_token": "t"})

    def test_facebook_posts_the_photo_and_the_slides_as_one_post(self):
        ids = iter(["f1", "f2", "f3", "123_456"])
        posts = []

        def post(url, data=None, timeout=None):
            posts.append((url, dict(data or {})))
            return mock.Mock(ok=True, status_code=200, json=lambda: {"id": next(ids)})

        link = mock.Mock(ok=True, json=lambda: {"permalink_url": "https://www.facebook.com/page/posts/456"})
        with mock.patch.dict(os.environ, {"FACEBOOK_PAGE_ID": "123", "FACEBOOK_PAGE_TOKEN": "t"}), \
                mock.patch("requests.post", side_effect=post), mock.patch("requests.get", return_value=link), mock.patch("builtins.print"):
            result = gate.post_to_facebook("https://x/1.webp", "msg", ["https://x/2.jpg", "https://x/3.jpg"])
        self.assertEqual(result, "https://www.facebook.com/page/posts/456")
        self.assertEqual([d.get("url") for _, d in posts[:3]], ["https://x/1.webp", "https://x/2.jpg", "https://x/3.jpg"])
        self.assertTrue(all(d.get("published") == "false" for _, d in posts[:3]), "the photos are uploaded unpublished")
        url, feed = posts[3]
        self.assertTrue(url.endswith("/123/feed"))
        self.assertEqual(feed["message"], "msg")
        self.assertEqual([json.loads(feed[f"attached_media[{i}]"]) for i in range(3)],
                         [{"media_fbid": "f1"}, {"media_fbid": "f2"}, {"media_fbid": "f3"}])

    def test_a_failed_facebook_upload_falls_back_to_the_single_photo(self):
        posts = []

        def post(url, data=None, timeout=None):
            posts.append(dict(data or {}))
            if data.get("published") == "false":
                return mock.Mock(ok=False, status_code=400, json=lambda: {})
            return mock.Mock(ok=True, status_code=200, json=lambda: {"id": "9", "post_id": "123_9"})

        with mock.patch.dict(os.environ, {"FACEBOOK_PAGE_ID": "123", "FACEBOOK_PAGE_TOKEN": "t"}), \
                mock.patch("requests.post", side_effect=post), mock.patch("requests.get", side_effect=RuntimeError("x")), \
                mock.patch("builtins.print"):
            self.assertEqual(gate.post_to_facebook("https://x/1.webp", "msg", ["https://x/2.jpg"]), "https://www.facebook.com/123_9")
        self.assertEqual(posts[-1], {"url": "https://x/1.webp", "message": "msg", "access_token": "t"})

    def test_pinterest_pins_the_marks_slide_to_the_analyses_board_with_a_tracked_link(self):
        boards = mock.Mock(ok=True, json=lambda: {"items": [{"name": "אחר", "id": "b0"}, {"name": gate.PINTEREST_BOARD, "id": "b1"}]})
        boards.raise_for_status = lambda: None
        pinned = mock.Mock(ok=True, status_code=201, json=lambda: {"id": "777"})
        draft = {"title": "אנמונה סגולה", "rule_label": "סימטריה", "learn_url": "https://amitphotos.com/learn/p1",
                 "analysis": {"photo_id": "p1", "composition_html": "<p>הפרח במרכז, והאבקנים יוצרים מעגל.</p>"}}
        with mock.patch.dict(os.environ, {"PINTEREST_ACCESS_TOKEN": "pin_secret"}), mock.patch("requests.get", return_value=boards), \
                mock.patch("requests.post", return_value=pinned) as post, mock.patch("builtins.print") as printed:
            self.assertEqual(gate.post_to_pinterest(draft, "https://x/2.jpg"), "https://www.pinterest.com/pin/777/")
        body = post.call_args.kwargs["json"]
        self.assertEqual(body["board_id"], "b1")
        self.assertEqual(body["media_source"]["url"], "https://x/2.jpg")
        self.assertEqual(body["title"], "אנמונה סגולה | סימטריה")
        self.assertTrue(body["link"].startswith("https://amitphotos.com/learn/p1?utm_source=pinterest"))
        self.assertIn("utm_campaign=learn_pins", body["link"])
        self.assertLessEqual(len(body["description"]), 500)
        self.assertNotIn("pin_secret", " ".join(str(c) for c in printed.call_args_list))

    def test_pinterest_problems_never_stop_the_post(self):
        draft = {"title": "t", "analysis": {"photo_id": "p1"}}
        with mock.patch.dict(os.environ, {}, clear=False), mock.patch("builtins.print"):
            os.environ.pop("PINTEREST_ACCESS_TOKEN", None)
            self.assertEqual(gate.post_to_pinterest(draft, "https://x/2.jpg"), "")
        with mock.patch.dict(os.environ, {"PINTEREST_ACCESS_TOKEN": "t"}), mock.patch("requests.get", side_effect=RuntimeError("down")), \
                mock.patch("builtins.print"):
            self.assertEqual(gate.post_to_pinterest(draft, "https://x/2.jpg"), "")

    def test_publish_sends_the_slides_to_facebook_and_instagram_and_pins_the_marks(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "draft.json")
            draft = self.draft(True)
            draft["analysis"] = {"photo_id": "p1", "composition_rule": "symmetry"}
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(draft, handle)
            with mock.patch.dict(os.environ, {"LEARN_CAROUSEL": "1", "LEARN_PINTEREST": "1"}), \
                    mock.patch.object(gate, "build_carousel", return_value=["https://x/2.jpg", "https://x/3.jpg"]), \
                    mock.patch.object(gate, "save_analysis", return_value=True), \
                    mock.patch.object(gate, "post_to_facebook", return_value="fb") as fb, \
                    mock.patch.object(gate, "post_to_instagram", return_value="ig") as ig, \
                    mock.patch.object(gate, "post_to_pinterest", return_value="pin") as pin, \
                    mock.patch.object(gate, "send_email", return_value=True):
                gate.publish(path)
        fb.assert_called_once_with(draft["image_url"], draft["facebook"], ["https://x/2.jpg", "https://x/3.jpg"])
        ig.assert_called_once_with(draft["image_url"], draft["instagram"], ["https://x/2.jpg", "https://x/3.jpg"])
        self.assertEqual(pin.call_args.args[1], "https://x/2.jpg")

    def test_carousel_problems_never_stop_the_post(self):
        with mock.patch("requests.get", side_effect=RuntimeError("down")), mock.patch("builtins.print"):
            self.assertEqual(gate.build_carousel({"image_url": "https://x/1.webp"}), [])

    def test_slides_are_drawn_from_the_photo_and_the_draft(self):
        from PIL import Image

        photo = Image.new("RGB", (1080, 720), (40, 40, 40))
        analysis = {"composition_rule": "negative_space", "secondary_rules": ["rule_of_thirds"],
                    "annotations": [{"x_pct": 69, "y_pct": 49, "label": "מרכז הפרח\nהנושא הראשי"}]}
        marks = gate.marks_slide(photo, analysis)
        self.assertEqual(marks.size, photo.size)
        self.assertNotEqual(marks.getpixel((745, 353)), (40, 40, 40), "a mark is drawn at the annotation")
        card = gate.camera_slide(photo.size, {"title": "גרברה", "rule_label": "מרחב שלילי", "exif_line": "f/3.2 · 1/1000s · ISO 125 · 105mm"})
        self.assertEqual(card.size, photo.size)

    def test_if_the_analysis_cannot_be_saved_nothing_is_posted(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "draft.json")
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(self.draft(True), handle)
            with mock.patch.object(gate, "save_analysis", return_value=False), \
                    mock.patch.object(gate, "post_to_facebook") as fb, mock.patch.object(gate, "post_to_instagram") as ig:
                with self.assertRaises(SystemExit):
                    gate.publish(path)
            fb.assert_not_called()
            ig.assert_not_called()

    def test_save_analysis_posts_the_payload_with_the_admin_token_and_never_prints_it(self):
        response = mock.Mock(ok=True, status_code=200)
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "admin_secret_value"}), mock.patch("requests.post", return_value=response) as post, \
                mock.patch("builtins.print") as printed:
            self.assertTrue(gate.save_analysis({"photo_id": "p1"}))
        self.assertTrue(post.call_args.args[0].endswith("/api/analyses/save"))
        self.assertEqual(post.call_args.kwargs["headers"], {"X-Admin-Password": "admin_secret_value"})
        self.assertEqual(post.call_args.kwargs["json"], {"photo_id": "p1"})
        self.assertNotIn("admin_secret_value", " ".join(str(c) for c in printed.call_args_list))
        with mock.patch.dict(os.environ, {}, clear=True):
            self.assertFalse(gate.save_analysis({"photo_id": "p1"}))
        self.assertFalse(gate.save_analysis(None))


class SecondCheckTests(unittest.TestCase):
    def data(self):
        return {"photo_id": "p1", "title": "טחנה", "composition_rule": "symmetry", "composition_html": "<p><strong>סימטריה:</strong> טקסט.</p>", "thumbnail": "/photos/thumb/p1.webp", "tags": []}

    def centre(self):
        return gate.measure_subject(wall_with_block(0.40, 0.60))

    def test_a_contradicted_claim_or_an_unfitting_rule_blocks_and_is_explained(self):
        verification = {"claims": [
            {"claim": "כמעט במרכז", "verdict": "supported", "reason": "56%"},
            {"claim": "משתקפת בשלמות", "verdict": "contradicted", "reason": "רוב החלק התחתון קני סוף"},
            {"claim": "אור דרמטי", "verdict": "uncertain", "reason": "לא ברור"},
        ], "rule_fits": False, "rule_reason": "השמיים שולטים", "suggested_rule": "negative_space"}
        draft = gate.make_draft(self.data(), {}, None, self.centre(), verification)
        self.assertFalse(draft["publishable"])
        self.assertTrue(any("משתקפת בשלמות" in p for p in draft["problems"]))
        self.assertTrue(any("does not fit" in p and "negative_space" in p for p in draft["problems"]))
        self.assertTrue(any("אור דרמטי" in n for n in draft["notes"]))
        self.assertEqual(len(draft["second_check"]), 3)

    def test_all_supported_and_a_fitting_rule_passes(self):
        verification = {"claims": [{"claim": "סימטרי", "verdict": "supported", "reason": "r"}], "rule_fits": True}
        draft = gate.make_draft(self.data(), {}, None, self.centre(), verification)
        self.assertTrue(draft["publishable"])

    def test_a_second_check_that_could_not_run_fails_closed(self):
        for verification in ({"error": "HTTP 502 CLAUDE_VERIFY_FAILED"}, {"claims": []}, "garbage"):
            draft = gate.make_draft(self.data(), {}, None, self.centre(), verification)
            self.assertFalse(draft["publishable"], verification)
            self.assertTrue(any("could not run" in p for p in draft["problems"]))

    def test_the_mail_lists_every_claim_with_its_verdict(self):
        verification = {"claims": [{"claim": "משתקפת בשלמות", "verdict": "contradicted", "reason": "קני סוף"}], "rule_fits": True}
        draft = gate.make_draft(self.data(), {}, None, self.centre(), verification)
        draft.update({"facebook": "f", "instagram": "i"})
        subject, html = gate.build_approval_email(draft, "https://github.com/o/r/actions/runs/3")
        self.assertIn("✖ משתקפת בשלמות", html)
        self.assertIn("בדיקה שנייה", html)

    def test_run_second_check_never_raises_and_reports_errors(self):
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "t"}), mock.patch("requests.post", side_effect=OSError("down")):
            self.assertEqual(gate.run_second_check({"photo_id": "p1"}), {"error": "request failed"})
        bad = mock.Mock(ok=False, status_code=502)
        bad.json.return_value = {"error": "VERIFY_PARSE_FAILED"}
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "t"}), mock.patch("requests.post", return_value=bad) as post:
            self.assertEqual(gate.run_second_check({"photo_id": "p1", "composition_rule": "symmetry", "composition_html": "h", "extra": 1}), {"error": "HTTP 502 VERIFY_PARSE_FAILED"})
        self.assertEqual(post.call_args.kwargs["json"], {"photo_id": "p1", "composition_rule": "symmetry", "composition_html": "h"})
        self.assertTrue(post.call_args.args[0].endswith("/api/analyses/verify"))


class PagePreviewTests(unittest.TestCase):
    def test_the_mail_previews_the_page_and_says_the_link_is_404_until_approval(self):
        draft = {"title": "טחנה", "image_url": "https://www.amitphotos.com/photos/thumb/p1.webp", "facebook": "f", "instagram": "i",
                 "learn_url": "https://amitphotos.com/learn/p1", "problems": [], "notes": [], "publishable": True,
                 "analysis": {"composition_rule": "rule_of_thirds", "composition_html": "<p><strong>חוק השליש:</strong> הטחנה בצד ימין.</p><p><strong>אור:</strong> שמיים <b>סוערים</b>.</p>",
                              "camera_analysis": {"aperture": {"value": "f/22"}, "iso": {"value": "90"}}, "tags": ["נוף", "<script>"]}}
        subject, html = gate.build_approval_email(draft, "https://github.com/o/r/actions/runs/4")
        self.assertIn("תצוגה מקדימה של עמוד הניתוח", html)
        self.assertIn("מחזירה 404, וזה צפוי", html)
        self.assertIn("חוק השליש", html)
        self.assertIn("הטחנה בצד ימין.", html)
        self.assertIn("<b>צמצם:</b> f/22", html)
        self.assertIn("&lt;script&gt;", html)
        self.assertNotIn("<script>", html)
        self.assertNotIn('<a href="https://amitphotos.com/learn/p1"', html, "no clickable link to a page that does not exist yet")

    def test_without_an_analysis_the_preview_says_so(self):
        self.assertIn("אין תצוגה מקדימה", gate.page_preview_html({}))


class RevisionRoundTests(unittest.TestCase):
    def data(self):
        return {"photo_id": "p1", "composition_rule": "framing", "composition_html": "<p><strong>a:</strong> הנושא מואר.</p>", "tags": ["x"], "annotations": []}

    bad = {"claims": [{"claim": "הנושא מואר", "verdict": "contradicted", "reason": "צללית"}], "rule_fits": True}
    good = {"claims": [{"claim": "הנושא צללית", "verdict": "supported", "reason": "r"}], "rule_fits": True}

    def test_a_clean_first_check_means_no_repair_round(self):
        revise = mock.Mock()
        data, verification, revision = gate.review_with_revision(self.data(), lambda d: self.good, revise)
        revise.assert_not_called()
        self.assertIsNone(revision)
        self.assertEqual(verification, self.good)

    def test_contradicted_claims_get_one_repair_round_and_a_fresh_check(self):
        checks = iter([self.bad, self.good])
        seen = []
        def check(d):
            seen.append(d["composition_html"])
            return next(checks)
        revised = {"composition_rule": "framing", "composition_html": "<p><strong>a:</strong> הנושא צללית.</p>", "annotations": [], "tags": ["y"]}
        data, verification, revision = gate.review_with_revision(self.data(), check, lambda d, v: revised)
        self.assertEqual(seen, ["<p><strong>a:</strong> הנושא מואר.</p>", "<p><strong>a:</strong> הנושא צללית.</p>"])
        self.assertEqual(data["composition_html"], revised["composition_html"])
        self.assertEqual(data["tags"], ["y"])
        self.assertEqual(verification, self.good)
        self.assertTrue(revision["revised"])
        draft = gate.make_draft({**data, "title": "t", "thumbnail": "/photos/thumb/p1.webp"}, {}, None, gate.measure_subject(wall_with_block(0.40, 0.60)), verification)
        self.assertTrue(draft["publishable"])

    def test_only_one_round_even_if_the_revision_is_still_wrong(self):
        calls = {"check": 0, "revise": 0}
        def check(d):
            calls["check"] += 1
            return self.bad
        def revise(d, v):
            calls["revise"] += 1
            return {"composition_rule": "framing", "composition_html": "<p><strong>a:</strong> עדיין שגוי.</p>"}
        data, verification, revision = gate.review_with_revision(self.data(), check, revise)
        self.assertEqual(calls, {"check": 2, "revise": 1})
        draft = gate.make_draft({**data, "title": "t", "thumbnail": "/x"}, {}, None, gate.measure_subject(wall_with_block(0.40, 0.60)), verification)
        self.assertFalse(draft["publishable"])

    def test_a_failed_repair_keeps_the_first_problems(self):
        data, verification, revision = gate.review_with_revision(self.data(), lambda d: self.bad, lambda d, v: {"error": "HTTP 502 REVISE_INVALID"})
        self.assertFalse(revision["revised"])
        self.assertEqual(revision["reason"], "HTTP 502 REVISE_INVALID")
        self.assertEqual(verification, self.bad)
        self.assertEqual(data["composition_html"], self.data()["composition_html"])

    def test_a_second_check_that_could_not_run_does_not_trigger_a_repair(self):
        revise = mock.Mock()
        data, verification, revision = gate.review_with_revision(self.data(), lambda d: {"error": "HTTP 502"}, revise)
        revise.assert_not_called()
        self.assertIsNone(revision)

    def test_run_revision_sends_only_the_contradicted_claims_and_the_rule_verdict(self):
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"composition_html": "<p>x</p>"}
        verification = {"claims": [{"claim": "a", "verdict": "supported"}, {"claim": "b", "verdict": "contradicted", "reason": "r"}], "rule_fits": False, "rule_reason": "rr", "suggested_rule": "negative_space"}
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "t"}), mock.patch("requests.post", return_value=response) as post:
            self.assertEqual(gate.run_revision(self.data(), verification), {"composition_html": "<p>x</p>"})
        payload = post.call_args.kwargs["json"]
        self.assertTrue(post.call_args.args[0].endswith("/api/analyses/revise"))
        self.assertEqual(payload["problems"], [{"claim": "b", "verdict": "contradicted", "reason": "r"}])
        self.assertEqual((payload["rule_fits"], payload["suggested_rule"]), (False, "negative_space"))
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "t"}), mock.patch("requests.post", side_effect=OSError("down")):
            self.assertEqual(gate.run_revision(self.data(), verification), {"error": "request failed"})


class WeeklyPickTests(unittest.TestCase):
    candidates = [
        {"photo_id": "PhotoA_123456", "title": "גשר", "thumbnail": "/photos/thumb/a.webp", "rule": "framing", "clarity": 0.92, "reason": "קשת ממסגרת"},
        {"photo_id": "PhotoB_123456", "title": "מסילה", "thumbnail": "/photos/thumb/b.webp", "rule": "leading_lines", "clarity": 0.88, "reason": "קווים מובילים"},
        {"photo_id": "PhotoC_123456", "title": "אגם", "thumbnail": "/photos/thumb/c.webp", "rule": "symmetry", "clarity": 0.81, "reason": "השתקפות"},
    ]

    def test_the_issue_shows_the_candidates_and_carries_them_for_the_pick(self):
        title, body = gate.build_pick_issue(self.candidates)
        self.assertIn("1, 2 או 3", body)
        self.assertIn("### 2. מסילה", body)
        self.assertIn("https://www.amitphotos.com/photos/thumb/a.webp", body)
        self.assertIn("92%", body)
        parsed = gate.parse_candidates(body)
        self.assertEqual([c["photo_id"] for c in parsed], ["PhotoA_123456", "PhotoB_123456", "PhotoC_123456"])
        self.assertEqual(gate.parse_candidates("no marker"), [])

    def test_only_a_bare_number_in_range_is_a_choice(self):
        for text, expected in (("1", 1), (" 2 ", 2), ("#3", 3), ("3.", 3), ("4", None), ("0", None), ("I like 2", None), ("2 please", None), ("", None), (None, None)):
            self.assertEqual(gate.parse_choice(text, 3), expected, repr(text))
        self.assertIsNone(gate.parse_choice("3", 2))

    def write_event(self, folder, comment):
        title, body = gate.build_pick_issue(self.candidates)
        path = os.path.join(folder, "event.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"issue": {"number": 7, "body": body}, "comment": {"body": comment}}, handle)
        return path

    def test_pick_writes_the_photo_and_rule_comments_and_closes_the_issue(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "out.txt")
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": out}), mock.patch.object(gate, "github_api") as api:
                chosen = gate.pick(self.write_event(folder, "2"))
            self.assertEqual(chosen["photo_id"], "PhotoB_123456")
            self.assertEqual(open(out, encoding="utf-8").read(), "photo_id=PhotoB_123456\nrule=leading_lines\n")
            calls = [(c.args[0], c.args[1]) for c in api.call_args_list]
            self.assertEqual(calls, [("POST", "/issues/7/comments"), ("PATCH", "/issues/7")])
            self.assertEqual(api.call_args_list[1].args[2], {"state": "closed"})

    def test_an_ordinary_comment_does_nothing(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "out.txt")
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": out}), mock.patch.object(gate, "github_api") as api:
                self.assertIsNone(gate.pick(self.write_event(folder, "nice photos!")))
            api.assert_not_called()
            self.assertFalse(os.path.exists(out))

    def test_propose_with_no_clear_candidate_mails_that_and_opens_no_issue(self):
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"candidates": []}
        with mock.patch("requests.post", return_value=response), mock.patch.object(gate, "github_api") as api, mock.patch.object(gate, "send_email") as mail:
            gate.propose()
        self.assertEqual([c.args[0] for c in api.call_args_list], ["GET"], "only the recent picks are read: no label, no issue")
        self.assertIn("לא נמצאה", mail.call_args.args[0])

    def test_propose_excludes_the_photos_offered_in_recent_weeks(self):
        old_issue = {"body": gate.build_pick_issue(self.candidates)[1]}
        listing = mock.Mock(ok=True, status_code=200)
        listing.json.return_value = [old_issue, {"body": "no marker"}, old_issue]
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"candidates": []}
        with mock.patch("requests.post", return_value=response) as post, mock.patch.object(gate, "github_api", return_value=listing) as api, \
                mock.patch.object(gate, "send_email"):
            gate.propose()
        self.assertIn("labels=learn-pick", api.call_args_list[0].args[1])
        self.assertIn("state=all", api.call_args_list[0].args[1])
        self.assertEqual(post.call_args.kwargs["json"]["exclude"], [c["photo_id"] for c in self.candidates], "each id once, in order")

    def test_propose_still_runs_when_the_recent_picks_cannot_be_read(self):
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"candidates": []}
        with mock.patch("requests.post", return_value=response) as post, mock.patch.object(gate, "github_api", side_effect=RuntimeError("down")), \
                mock.patch.object(gate, "send_email") as mail:
            gate.propose()
        self.assertEqual(post.call_args.kwargs["json"]["exclude"], [])
        mail.assert_called_once()

    def test_propose_opens_the_issue_and_mails_its_link(self):
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"candidates": self.candidates}
        created = mock.Mock(ok=True, status_code=201)
        created.json.return_value = {"html_url": "https://github.com/o/r/issues/9"}
        def api(method, path, payload=None):
            if method == "GET":
                listing = mock.Mock(ok=True, status_code=200)
                listing.json.return_value = []
                return listing
            return created if path == "/issues" else mock.Mock(ok=True, status_code=201)
        with mock.patch("requests.post", return_value=response) as post, mock.patch.object(gate, "github_api", side_effect=api) as github, \
                mock.patch.object(gate, "send_email") as mail:
            gate.propose()
        self.assertTrue(post.call_args.args[0].endswith("/api/analyses/candidates"))
        writes = [c for c in github.call_args_list if c.args[0] != "GET"]
        self.assertEqual([c.args[1] for c in writes], ["/labels", "/issues"])
        self.assertEqual(writes[1].args[2]["labels"], ["learn-pick"])
        subject, html = mail.call_args.args
        self.assertIn("בחר תמונה", subject)
        self.assertIn("https://github.com/o/r/issues/9", html)

    def test_a_rule_after_the_number_overrides_the_screened_rule(self):
        for text, expected in (("2 שליש", (2, "rule_of_thirds")), ("2 חוק השליש", (2, "rule_of_thirds")), ("#1 - סימטריה", (1, "symmetry")),
                               ("3: מסגור", (3, "framing")), ("2", (2, None)), ("2 please", None), ("2 שליש בבקשה", None), ("4 שליש", None)):
            self.assertEqual(gate.parse_pick(text, 3), expected, repr(text))
        self.assertIsNone(gate.parse_choice("2 שליש", 3), "parse_choice stays a bare-number check")

    def test_pick_with_a_rule_override_writes_that_rule(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "out.txt")
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": out}), mock.patch.object(gate, "github_api") as api:
                chosen = gate.pick(self.write_event(folder, "2 שליש"))
            self.assertEqual(chosen["rule"], "rule_of_thirds")
            self.assertIn("rule=rule_of_thirds", open(out, encoding="utf-8").read())
            self.assertIn("חוק השליש", api.call_args_list[0].args[2]["body"])

    def test_the_issue_and_the_mail_explain_the_override_and_not_to_reply_by_mail(self):
        title, body = gate.build_pick_issue(self.candidates)
        self.assertIn("2 שליש", body)
        self.assertIn("אל תשיב למייל", body)
        subject, html = gate.build_pick_email(self.candidates, "https://github.com/o/r/issues/1")
        self.assertIn("אל תשיב למייל הזה", html)

    def test_prepare_always_asks_for_a_dry_run_and_passes_the_pick_through(self):
        self.assertEqual(gate.generate_request_body({}), {"dry_run": True})
        self.assertEqual(gate.generate_request_body({"PHOTO_ID": "PhotoB_123456", "RULE": "leading_lines"}), {"dry_run": True, "photo_id": "PhotoB_123456", "rule": "leading_lines"})
        self.assertEqual(gate.generate_request_body({"PHOTO_ID": "PhotoB_123456", "RULE": "spiral"}), {"dry_run": True, "photo_id": "PhotoB_123456"})
        self.assertEqual(gate.generate_request_body({"PHOTO_ID": "../etc", "RULE": "framing"}), {"dry_run": True})


class CombinedRulesTests(unittest.TestCase):
    """A photo can combine rules: e.g. negative space (main) with the rule of thirds."""

    candidates = [
        {"photo_id": "PhotoA_123456", "title": "סירה", "thumbnail": "/photos/thumb/a.webp", "rule": "negative_space",
         "secondary_rules": ["rule_of_thirds"], "clarity": 0.9, "reason": "ים ריק, הסירה על קו השליש"},
        {"photo_id": "PhotoB_123456", "title": "מסילה", "thumbnail": "/photos/thumb/b.webp", "rule": "leading_lines", "clarity": 0.88, "reason": "קווים"},
    ]

    def data(self, **extra):
        return {"photo_id": "p1", "title": "סירה", "composition_rule": "negative_space", "secondary_rules": ["rule_of_thirds"],
                "composition_html": "<p><strong>מרחב שלילי:</strong> הים הריק.</p><p><strong>יחד:</strong> הסירה על קו השליש.</p>",
                "thumbnail": "/photos/thumb/p1.webp", "tags": [], "annotations": [], **extra}

    def test_a_pick_can_name_several_rules_main_first(self):
        for text, expected in (("2 מרחב שליש", (2, "negative_space,rule_of_thirds")),
                               ("2 מרחב שלילי + חוק השליש", (2, "negative_space,rule_of_thirds")),
                               ("1 מרחב ושליש", (1, "negative_space,rule_of_thirds")),
                               ("1 שליש, מסגור", (1, "rule_of_thirds,framing")),
                               ("1 שליש שליש", (1, "rule_of_thirds")),
                               ("1 מרחב שליש סימטריה קווים", (1, "negative_space,rule_of_thirds,symmetry")),
                               ("2 מרחב שליש בבקשה", None)):
            self.assertEqual(gate.parse_pick(text, 3), expected, repr(text))

    def test_the_issue_shows_and_carries_the_combined_rules(self):
        title, body = gate.build_pick_issue(self.candidates)
        self.assertIn("מרחב שלילי + חוק השליש", body)
        self.assertIn("2 מרחב שליש", body)
        parsed = gate.parse_candidates(body)
        self.assertEqual(parsed[0]["secondary_rules"], ["rule_of_thirds"])
        self.assertEqual(parsed[1]["secondary_rules"], [])

    def write_event(self, folder, comment):
        path = os.path.join(folder, "event.json")
        with open(path, "w", encoding="utf-8") as handle:
            json.dump({"issue": {"number": 7, "body": gate.build_pick_issue(self.candidates)[1]}, "comment": {"body": comment}}, handle)
        return path

    def test_pick_passes_the_screened_combination_on(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "out.txt")
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": out}), mock.patch.object(gate, "github_api") as api:
                gate.pick(self.write_event(folder, "1"))
            self.assertEqual(open(out, encoding="utf-8").read(), "photo_id=PhotoA_123456\nrule=negative_space,rule_of_thirds\n")
            self.assertIn("מרחב שלילי + חוק השליש", api.call_args_list[0].args[2]["body"])

    def test_the_owner_combination_overrides_the_screened_one(self):
        with tempfile.TemporaryDirectory() as folder:
            out = os.path.join(folder, "out.txt")
            with mock.patch.dict(os.environ, {"GITHUB_OUTPUT": out}), mock.patch.object(gate, "github_api"):
                chosen = gate.pick(self.write_event(folder, "2 שליש מרחב"))
            self.assertEqual((chosen["rule"], chosen["secondary_rules"]), ("rule_of_thirds", ["negative_space"]))
            self.assertIn("rule=rule_of_thirds,negative_space", open(out, encoding="utf-8").read())

    def test_prepare_sends_the_main_and_secondary_rules(self):
        body = gate.generate_request_body({"PHOTO_ID": "PhotoA_123456", "RULE": "negative_space,rule_of_thirds"})
        self.assertEqual(body, {"dry_run": True, "photo_id": "PhotoA_123456", "rule": "negative_space", "secondary_rules": ["rule_of_thirds"]})
        body = gate.generate_request_body({"PHOTO_ID": "PhotoA_123456", "RULE": "negative_space,spiral,negative_space"})
        self.assertEqual(body, {"dry_run": True, "photo_id": "PhotoA_123456", "rule": "negative_space"})
        self.assertEqual(gate.generate_request_body({"PHOTO_ID": "PhotoA_123456", "RULE": "spiral,rule_of_thirds"}), {"dry_run": True, "photo_id": "PhotoA_123456"})

    def test_the_draft_and_captions_name_every_rule(self):
        draft = gate.make_draft(self.data(), {}, None, None)
        self.assertEqual(draft["analysis"]["secondary_rules"], ["rule_of_thirds"])
        self.assertIn("מרחב שלילי + חוק השליש", draft["instagram"])
        self.assertIn("חוקי הקומפוזיציה:</b> מרחב שלילי + חוק השליש", gate.page_preview_html(draft["analysis"]))

    def test_an_absent_secondary_rule_is_a_problem_unless_the_owner_chose_it(self):
        verification = {"claims": [{"claim": "ים ריק", "verdict": "supported", "reason": "r"}], "rule_fits": True,
                        "secondary_check": [{"rule": "rule_of_thirds", "fits": False, "reason": "הסירה במרכז"}]}
        problems, _ = gate.second_check_findings(verification, "negative_space")
        self.assertTrue(any("חוק השליש" in p for p in problems))
        problems, notes = gate.second_check_findings(verification, "negative_space", rule_locked=True)
        self.assertEqual(problems, [])
        self.assertTrue(any("a rule you chose" in n for n in notes))
        unjudged = {**verification, "secondary_check": [{"rule": "rule_of_thirds", "fits": None, "reason": ""}]}
        problems, notes = gate.second_check_findings(unjudged, "negative_space")
        self.assertEqual(problems, [])
        self.assertTrue(any("did not judge" in n for n in notes))

    def test_the_repair_round_may_drop_a_secondary_rule_but_not_the_owner_ones(self):
        bad = {"claims": [{"claim": "c", "verdict": "supported", "reason": "r"}], "rule_fits": True,
               "secondary_check": [{"rule": "rule_of_thirds", "fits": False, "reason": "x"}]}
        good = {"claims": [{"claim": "c", "verdict": "supported", "reason": "r"}], "rule_fits": True, "secondary_check": []}
        revised = {"composition_rule": "negative_space", "secondary_rules": [], "composition_html": "<p><strong>מרחב:</strong> ים.</p>", "annotations": [], "tags": []}
        checks = iter([bad, good])
        data, _, revision = gate.review_with_revision(self.data(), lambda d: next(checks), lambda d, v: revised)
        self.assertTrue(revision["revised"])
        self.assertEqual(data["secondary_rules"], [])
        data, _, revision = gate.review_with_revision(self.data(), lambda d: bad, mock.Mock(), rule_locked=True)
        self.assertIsNone(revision, "the owner's rules trigger no rewrite")
        self.assertEqual(data["secondary_rules"], ["rule_of_thirds"])

    def test_requests_to_the_site_carry_the_secondary_rules(self):
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"claims": []}
        verification = {"claims": [], "rule_fits": True, "secondary_check": [{"rule": "rule_of_thirds", "fits": False, "reason": "x"}]}
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "t"}), mock.patch("requests.post", return_value=response) as post:
            gate.run_second_check(self.data())
            self.assertEqual(post.call_args.kwargs["json"]["secondary_rules"], ["rule_of_thirds"])
            gate.run_revision(self.data(), verification)
            payload = post.call_args.kwargs["json"]
        self.assertEqual(payload["secondary_rules"], ["rule_of_thirds"])
        self.assertEqual(payload["secondary_check"], verification["secondary_check"])

    def test_the_measurement_checks_a_secondary_rule_too(self):
        centred = {"confidence": 0.9, "center": (0.5, 0.5), "bbox": (0.45, 0.4, 0.55, 0.6)}
        notes = gate.verify_composition("negative_space", "ים ריק", centred, ["rule_of_thirds"])
        self.assertTrue(any("rule of thirds" in n for n in notes))
        self.assertEqual(gate.verify_composition("negative_space", "ים ריק", centred), [])


class RuleLockAndApproveAnywayTests(unittest.TestCase):
    def data(self):
        return {"photo_id": "p1", "title": "דלת", "composition_rule": "rule_of_thirds", "composition_html": "<p><strong>שליש:</strong> הקיר תופס רבע.</p>",
                "thumbnail": "/photos/thumb/p1.webp", "tags": [], "annotations": []}

    rule_only = {"claims": [{"claim": "הדלת בשליש הימני", "verdict": "supported", "reason": "64%"}], "rule_fits": False, "rule_reason": "מרחב שלילי", "suggested_rule": "negative_space"}
    contradicted = {"claims": [{"claim": "הקיר תופס רבע", "verdict": "contradicted", "reason": "כמחצית"}], "rule_fits": False, "rule_reason": "x", "suggested_rule": "negative_space"}

    def test_with_the_owner_rule_a_rule_disagreement_is_a_note_and_triggers_no_rewrite(self):
        problems, notes = gate.second_check_findings(self.rule_only, "rule_of_thirds", rule_locked=True)
        self.assertEqual(problems, [])
        self.assertTrue(any("disagrees with the rule you chose" in n for n in notes))
        revise = mock.Mock()
        data, verification, revision = gate.review_with_revision(self.data(), lambda d: self.rule_only, revise, rule_locked=True)
        revise.assert_not_called()
        self.assertIsNone(revision)
        unlocked, _ = gate.second_check_findings(self.rule_only, "rule_of_thirds")
        self.assertTrue(unlocked, "without the lock it is still a problem")

    def test_the_rewrite_never_changes_the_owner_rule(self):
        revised = {"composition_rule": "negative_space", "composition_html": "<p><strong>שליש:</strong> הקיר תופס כמחצית.</p>", "annotations": [], "tags": ["t"]}
        checks = iter([self.contradicted, {"claims": [{"claim": "כמחצית", "verdict": "supported", "reason": "r"}], "rule_fits": False}])
        data, verification, revision = gate.review_with_revision(self.data(), lambda d: next(checks), lambda d, v: revised, rule_locked=True)
        self.assertEqual(data["composition_rule"], "rule_of_thirds")
        self.assertEqual(data["composition_html"], revised["composition_html"])
        draft = gate.make_draft(data, {}, None, gate.measure_subject(wall_with_block(0.51, 0.74)), verification, rule_locked=True)
        self.assertTrue(draft["publishable"])
        self.assertEqual(draft["rule"], "rule_of_thirds")

    def test_run_revision_with_the_lock_tells_the_site_to_keep_the_rule(self):
        response = mock.Mock(ok=True, status_code=200)
        response.json.return_value = {"composition_html": "<p>x</p>"}
        with mock.patch.dict(os.environ, {"ADMIN_TOKEN": "t"}), mock.patch("requests.post", return_value=response) as post:
            gate.run_revision(self.data(), self.contradicted, lock_rule=True)
        payload = post.call_args.kwargs["json"]
        self.assertTrue(payload["lock_rule"])
        self.assertTrue(payload["rule_fits"], "the rule verdict is not sent as a problem")

    def test_a_draft_with_problems_still_goes_to_the_owner_and_can_be_published_after_approval(self):
        draft = gate.make_draft(self.data(), {}, None, gate.measure_subject(wall_with_block(0.51, 0.74)), self.contradicted)
        self.assertFalse(draft["publishable"])
        self.assertTrue(draft["approvable"])
        draft.update({"facebook": "f", "instagram": "i"})
        subject, html = gate.build_approval_email(draft, "https://github.com/o/r/actions/runs/5")
        self.assertIn("⚠", subject)
        self.assertIn("Approve and deploy", html)
        self.assertIn("color:#b00020", html)
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "draft.json")
            with open(path, "w", encoding="utf-8") as handle:
                json.dump(draft, handle)
            with mock.patch.object(gate, "save_analysis", return_value=True), mock.patch.object(gate, "post_to_facebook", return_value=True) as fb, \
                    mock.patch.object(gate, "post_to_instagram", return_value=True):
                gate.publish(path)
            fb.assert_called_once()

    def test_a_draft_without_content_is_never_approvable(self):
        empty = {**self.data(), "composition_html": ""}
        draft = gate.make_draft(empty, {}, None, None, None)
        self.assertFalse(draft["approvable"])


class ServerErrorTextTests(unittest.TestCase):
    def test_the_server_error_code_is_shown_shortened_and_on_one_line(self):
        response = mock.Mock()
        response.json.return_value = {"error": "Claude API error (analysis) 529:\n  overloaded " + "x" * 400}
        text = gate.server_error_text(response)
        self.assertTrue(text.startswith("Claude API error (analysis) 529: overloaded"))
        self.assertNotIn("\n", text)
        self.assertLessEqual(len(text), 200)

    def test_the_claude_status_is_appended_when_the_site_reports_it(self):
        response = mock.Mock()
        response.json.return_value = {"error": "CLAUDE_VERIFY_FAILED", "status": 529}
        self.assertEqual(gate.server_error_text(response), "CLAUDE_VERIFY_FAILED (Claude HTTP 529)")

    def test_a_non_json_or_odd_body_gives_an_empty_text(self):
        response = mock.Mock()
        response.json.side_effect = ValueError("not json")
        self.assertEqual(gate.server_error_text(response), "")
        response = mock.Mock()
        response.json.return_value = ["not", "a", "dict"]
        self.assertEqual(gate.server_error_text(response), "")


class WorkflowWiringTests(unittest.TestCase):
    def test_the_workflow_posts_only_through_the_approval_gate(self):
        path = os.path.join(os.path.dirname(__file__), "..", ".github", "workflows", "learn-generate.yml")
        text = open(path, encoding="utf-8").read()
        self.assertIn("environment: social-approval", text)
        self.assertIn("src/learn_post_gate.py prepare", text)
        self.assertIn("src/learn_post_gate.py publish", text)
        self.assertNotIn("learn_social_post.py", text)
        prepare = text.split("publish:")[0]
        self.assertNotIn("FACEBOOK_PAGE_TOKEN", prepare)
        self.assertNotIn("INSTAGRAM_PAGE_TOKEN", prepare)
        self.assertIn("dry run", text)
        self.assertIn("needs.prepare.outputs.approvable == 'true'", text)
        self.assertIn("github.event.comment.user.login == github.repository_owner", text)
        self.assertIn("contains(github.event.issue.labels.*.name, 'learn-pick')", text)
        self.assertIn("src/learn_post_gate.py propose", text)
        self.assertIn("src/learn_post_gate.py pick", text)
        propose_job = text.split("  propose:")[1].split("  prepare:")[0]
        self.assertNotIn("FACEBOOK_PAGE_TOKEN", propose_job)
        self.assertNotIn("INSTAGRAM_PAGE_TOKEN", propose_job)



class MarksCheckTests(unittest.TestCase):
    """The marks were often beside what they name; a gridded check moves them before the owner is asked."""

    marks = [
        {"x_pct": 40, "y_pct": 40, "label": "לב הפרח", "anchor": "bottom", "label_en": "Flower heart"},
        {"x_pct": 75, "y_pct": 40, "label": "אבקנים\nצד שני", "anchor": "left", "label_en": "Stamens"},
    ]

    def photo(self):
        return Image.new("RGB", (1600, 1000), (200, 30, 30))

    def test_the_grid_image_is_small_enough_and_keeps_the_shape(self):
        image = gate.marks_grid_image(self.photo(), self.marks)
        self.assertEqual(image.size, (gate.MARKS_GRID_WIDTH, 625))
        # a mark is drawn where its percentages say (yellow at 75%,40%)
        r, g, b = image.getpixel((750 - 6, 250))
        self.assertTrue(r > 200 and g > 150 and b < 100, (r, g, b))

    def test_only_marks_found_off_target_move_and_labels_stay(self):
        result = {"marks": [
            {"index": 1, "on_target": True, "x_pct": 40, "y_pct": 40, "reason": "על הלב"},
            {"index": 2, "on_target": False, "x_pct": 58, "y_pct": 45, "reason": "העיגול על עלה הכותרת"},
        ]}
        fixed, moved = gate.apply_mark_fixes(self.marks, result)
        self.assertEqual((fixed[1]["x_pct"], fixed[1]["y_pct"]), (58, 45))
        self.assertEqual(fixed[1]["label"], "אבקנים\nצד שני")
        self.assertEqual(fixed[1]["label_en"], "Stamens")
        self.assertEqual(fixed[0], self.marks[0])
        self.assertEqual(moved[0][0], 2)
        self.assertEqual(self.marks[1]["x_pct"], 75, "the input is not changed in place")

    def test_noise_and_nonsense_corrections_are_ignored(self):
        result = {"marks": [
            {"index": 1, "on_target": False, "x_pct": 41, "y_pct": 42, "reason": "קרוב"},
            {"index": 2, "on_target": False, "x_pct": 150, "y_pct": 40, "reason": "מחוץ לתמונה"},
            {"index": 9, "on_target": False, "x_pct": 10, "y_pct": 10, "reason": "אין כזה"},
            {"index": "x", "on_target": False, "x_pct": 10, "y_pct": 10},
        ]}
        fixed, moved = gate.apply_mark_fixes(self.marks, result)
        self.assertEqual(moved, [])
        self.assertEqual(fixed, self.marks)

    def test_check_moves_then_checks_once_more(self):
        answers = iter([
            {"marks": [{"index": 1, "on_target": True, "x_pct": 40, "y_pct": 40}, {"index": 2, "on_target": False, "x_pct": 58, "y_pct": 45, "reason": "על העלה"}]},
            {"marks": [{"index": 1, "on_target": True}, {"index": 2, "on_target": True}]},
        ])
        seen = []

        def check(photo, analysis):
            seen.append([(a["x_pct"], a["y_pct"]) for a in analysis["annotations"]])
            return next(answers)

        fixed, notes = gate.check_marks(self.photo(), {"photo_id": "p1", "annotations": self.marks}, check)
        self.assertEqual((fixed[1]["x_pct"], fixed[1]["y_pct"]), (58, 45))
        self.assertEqual(seen, [[(40, 40), (75, 40)], [(40, 40), (58, 45)]], "the second check sees the moved marks")
        self.assertTrue(any("mark 2" in n and "moved" in n for n in notes))
        self.assertFalse(any("still looks off" in n for n in notes))

    def test_a_mark_still_off_is_a_note_and_there_is_no_third_round(self):
        off = {"marks": [{"index": 2, "on_target": False, "x_pct": 58, "y_pct": 45, "reason": "לא שם"}]}
        calls = []
        fixed, notes = gate.check_marks(self.photo(), {"photo_id": "p1", "annotations": self.marks}, lambda p, a: calls.append(1) or off)
        self.assertEqual(len(calls), 2)
        self.assertTrue(any("still looks off" in n for n in notes))

    def test_a_failed_check_keeps_the_marks_and_says_so(self):
        for answer in ({"error": "HTTP 502"}, None, {"marks": []}):
            fixed, notes = gate.check_marks(self.photo(), {"photo_id": "p1", "annotations": self.marks}, lambda p, a: answer)
            self.assertEqual(fixed, self.marks)
            self.assertTrue(any("could not run" in n for n in notes), answer)

    def test_no_marks_or_no_picture(self):
        self.assertEqual(gate.check_marks(self.photo(), {"annotations": []}, lambda p, a: self.fail("not called")), ([], []))
        fixed, notes = gate.check_marks(None, {"annotations": self.marks}, lambda p, a: self.fail("not called"))
        self.assertEqual(fixed, self.marks)
        self.assertTrue(notes)

    def test_the_approval_email_shows_the_marks_slide(self):
        draft = gate.make_draft({"photo_id": "p1", "title": "אנמונה", "composition_rule": "symmetry", "composition_html": "<p><strong>סימטריה:</strong> הפרח.</p>",
                                 "thumbnail": "/photos/thumb/p1.webp", "tags": [], "annotations": self.marks}, {}, None, None)
        draft["marks_url"] = "https://www.amitphotos.com/photos/learn/p1-2.jpg"
        _, html = gate.build_approval_email(draft, "https://github.com/run")
        self.assertIn('src="https://www.amitphotos.com/photos/learn/p1-2.jpg"', html)
        self.assertIn("הסימונים על התמונה", html)
        draft["marks_url"] = ""
        _, html = gate.build_approval_email(draft, "https://github.com/run")
        self.assertIn("אין תמונת סימונים", html)


if __name__ == "__main__":
    unittest.main()
