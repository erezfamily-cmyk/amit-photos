import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "src"))

import distribute_video as dv
import videos_utils


class ParsePlatformsTest(unittest.TestCase):
    def test_empty_means_all(self):
        self.assertEqual(dv.parse_platforms(""), dv.PLATFORMS)

    def test_subset_in_canonical_order(self):
        self.assertEqual(dv.parse_platforms("facebook, Instagram"), ("instagram", "facebook"))

    def test_unknown_platform_rejected(self):
        with self.assertRaises(ValueError):
            dv.parse_platforms("instagram,tiktok")


class MainRoutingTest(unittest.TestCase):
    public_copy_error = None

    def run_main(self, argv):
        calls = {}
        with tempfile.TemporaryDirectory() as tmp:
            video = Path(tmp) / "clip.mp4"
            video.write_bytes(b"x")
            with mock.patch.object(sys, "argv", ["distribute_video.py", "--file", str(video)] + argv), \
                 mock.patch.object(dv, "upload_video", return_value="https://amitphotos.com/v.mp4"), \
                 mock.patch.object(dv, "check_public_copy", side_effect=self.public_copy_error), \
                 mock.patch.object(dv, "publish_ig", side_effect=lambda url, cap: calls.setdefault("ig", cap) and "ig1"), \
                 mock.patch.object(dv, "publish_fb", side_effect=lambda url, cap: calls.setdefault("fb", cap) and "fb1"), \
                 mock.patch.object(dv, "publish_youtube", side_effect=lambda path, *details: calls.setdefault("yt", details) and "yt1"), \
                 mock.patch.object(dv, "load_posted", return_value=[]), \
                 mock.patch.object(dv, "save_posted"), \
                 mock.patch.object(dv, "append_video", side_effect=lambda rec, **kw: calls.setdefault("video", {**rec, **kw})):
                dv.main()
        return calls

    def test_selected_platforms_only_and_separate_ig_caption(self):
        calls = self.run_main([
            "--caption", "FB text https://amitphotos.com/learn/x",
            "--ig-caption", "IG text, link in bio",
            "--platforms", "instagram,facebook",
            "--title-he", "שיעור מסגור", "--title-en", "Framing lesson",
        ])
        self.assertEqual(calls["fb"], "FB text https://amitphotos.com/learn/x")
        self.assertEqual(calls["ig"], "IG text, link in bio")
        self.assertNotIn("yt", calls)
        self.assertEqual(calls["video"]["title_he"], "שיעור מסגור")
        self.assertEqual(calls["video"]["title_en"], "Framing lesson")
        self.assertEqual(calls["video"]["platform"], "instagram")

    def test_defaults_publish_everywhere_with_one_caption(self):
        calls = self.run_main(["--caption", "one text"])
        self.assertEqual(calls["ig"], "one text")
        self.assertEqual(calls["fb"], "one text")
        self.assertEqual(calls["yt"], (dv.YT_TITLE, dv.YT_DESCRIPTION, dv.YT_TAGS))

    def test_youtube_only_with_its_own_text(self):
        calls = self.run_main(["--caption", "c", "--platforms", "youtube", "--title-he", "ריקוד אור",
                               "--yt-title", "כותרת", "--yt-description", "שורה\n\n#תג", "--yt-tags", "ציור באור, לילה,"])
        self.assertNotIn("ig", calls)
        self.assertNotIn("fb", calls)
        self.assertEqual(calls["yt"], ("כותרת", "שורה\n\n#תג", ["ציור באור", "לילה"]))
        self.assertTrue(calls["video"]["replace_instagram"])

    def test_bad_youtube_text_stops_before_any_post(self):
        for argv in (["--yt-title", "x" * 101], ["--yt-description", "a > b"], ["--yt-tags", "x" * 501]):
            with self.assertRaises(ValueError), mock.patch.object(dv, "publish_ig") as ig:
                self.run_main(["--caption", "c"] + argv)
            ig.assert_not_called()


class PublicCopyTest(unittest.TestCase):
    def test_another_video_at_the_public_address_is_refused(self):
        with mock.patch.object(dv.requests, "get") as get:
            get.return_value.content = b"approved"
            dv.check_public_copy("https://amitphotos.com/v.mp4", b"approved")
            get.return_value.content = b"previous reel"
            with self.assertRaises(RuntimeError):
                dv.check_public_copy("https://amitphotos.com/v.mp4", b"approved")

    def test_nothing_is_posted_when_the_copy_is_wrong(self):
        routing = MainRoutingTest()
        routing.public_copy_error = RuntimeError("wrong copy")
        calls = {}
        with self.assertRaises(RuntimeError), \
             mock.patch.object(dv, "append_video", side_effect=lambda *a, **k: calls.setdefault("video", 1)):
            routing.run_main(["--caption", "c"])
        self.assertEqual(calls, {})


class VideosListTest(unittest.TestCase):
    def test_youtube_takes_the_place_of_the_same_instagram_video(self):
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "videos.json"
            path.write_text(json.dumps([
                {"id": "ig1", "platform": "instagram", "title_he": "א", "date": "2026-12-27"},
                {"id": "ig2", "platform": "instagram", "title_he": "ב", "date": "2026-12-28"}]), encoding="utf-8")
            with mock.patch.object(videos_utils, "VIDEOS_FILE", path):
                videos_utils.append_video({"id": "yt1", "platform": "youtube", "title_he": "א"}, replace_instagram=True)
                videos_utils.append_video({"id": "yt2", "platform": "youtube", "title_he": "ב"})
            saved = json.loads(path.read_text(encoding="utf-8"))
            self.assertEqual([v["id"] for v in saved], ["yt1", "ig2", "yt2"])
            self.assertEqual(saved[0]["date"], "2026-12-27")


class UploadTest(unittest.TestCase):
    def test_prefers_own_r2_storage(self):
        with tempfile.TemporaryDirectory() as tmp:
            video = Path(tmp) / "clip.mp4"
            video.write_bytes(b"x")
            with mock.patch.object(dv, "upload_to_r2", return_value="https://amitphotos.com/stories/v.mp4"), \
                 mock.patch.object(dv.requests, "post") as third_party:
                self.assertEqual(dv.upload_video(video), "https://amitphotos.com/stories/v.mp4")
                third_party.assert_not_called()

    def test_r2_skipped_without_token(self):
        with mock.patch.object(dv, "ADMIN_TOKEN", ""), mock.patch.object(dv.requests, "post") as post:
            self.assertIsNone(dv.upload_to_r2(b"x"))
            post.assert_not_called()


if __name__ == "__main__":
    unittest.main()
