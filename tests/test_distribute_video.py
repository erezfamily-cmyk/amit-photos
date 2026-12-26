import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).parent.parent / "src"))

import distribute_video as dv


class ParsePlatformsTest(unittest.TestCase):
    def test_empty_means_all(self):
        self.assertEqual(dv.parse_platforms(""), dv.PLATFORMS)

    def test_subset_in_canonical_order(self):
        self.assertEqual(dv.parse_platforms("facebook, Instagram"), ("instagram", "facebook"))

    def test_unknown_platform_rejected(self):
        with self.assertRaises(ValueError):
            dv.parse_platforms("instagram,tiktok")


class MainRoutingTest(unittest.TestCase):
    def run_main(self, argv):
        calls = {}
        with tempfile.TemporaryDirectory() as tmp:
            video = Path(tmp) / "clip.mp4"
            video.write_bytes(b"x")
            with mock.patch.object(sys, "argv", ["distribute_video.py", "--file", str(video)] + argv), \
                 mock.patch.object(dv, "upload_video", return_value="https://amitphotos.com/v.mp4"), \
                 mock.patch.object(dv, "publish_ig", side_effect=lambda url, cap: calls.setdefault("ig", cap) and "ig1"), \
                 mock.patch.object(dv, "publish_fb", side_effect=lambda url, cap: calls.setdefault("fb", cap) and "fb1"), \
                 mock.patch.object(dv, "publish_youtube", side_effect=lambda path: calls.setdefault("yt", True) and "yt1"), \
                 mock.patch.object(dv, "load_posted", return_value=[]), \
                 mock.patch.object(dv, "save_posted"), \
                 mock.patch.object(dv, "append_video", side_effect=lambda rec: calls.setdefault("video", rec)):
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
        self.assertTrue(calls["yt"])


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
