import json
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "src"))
import distribute_carousel as dc


class DistributeCarouselTests(unittest.TestCase):
    def run_it(self, record, instagram="https://ig/1", facebook="https://fb/1"):
        calls = {}

        def publisher(name, result):
            def publish(urls, caption):
                calls[name] = (urls, caption)
                return result
            return publish

        fakes = {"instagram": publisher("instagram", instagram), "facebook": publisher("facebook", facebook)}
        with mock.patch.object(dc, "PUBLISHERS", fakes), \
                mock.patch.object(dc.gate, "upload_slide", side_effect=lambda photo, n, image: f"https://site/{photo}-{n}.jpg"):
            return dc.distribute("light-dance", ["instagram", "facebook"], record_path=record), calls

    def test_publishes_every_slide_in_order_with_the_facebook_variant(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = Path(tmp) / "r.json"
            failed, calls = self.run_it(record)
            self.assertEqual(failed, [])
            ig, fb = calls["instagram"][0], calls["facebook"][0]
            self.assertEqual((len(ig), len(fb)), (5, 5))
            self.assertEqual(ig[:4], fb[:4])
            self.assertNotEqual(ig[4], fb[4])
            self.assertEqual(set(json.loads(record.read_text())["light-dance"]), {"instagram", "facebook"})

    def test_rerun_only_posts_where_it_failed(self):
        with tempfile.TemporaryDirectory() as tmp:
            record = Path(tmp) / "r.json"
            self.assertEqual(self.run_it(record, facebook="")[0], ["facebook"])
            failed, calls = self.run_it(record)
            self.assertEqual((failed, list(calls)), ([], ["facebook"]))
            self.assertEqual(self.run_it(record)[1], {})

    def test_a_failed_upload_publishes_nothing(self):
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(dc.gate, "upload_slide", return_value=""), \
                mock.patch.object(dc, "PUBLISHERS", {}):
            with self.assertRaises(RuntimeError):
                dc.distribute("light-dance", ["instagram"], record_path=Path(tmp) / "r.json")

    def test_captions_follow_the_agreed_rules(self):
        carousel = dc.load_carousel("light-dance")
        instagram, facebook = carousel["instagram"][1], carousel["facebook"][1]
        self.assertNotIn("http", instagram)
        self.assertIn("בקישור בביו", instagram)
        self.assertLessEqual(instagram.count("#"), 8)
        self.assertIn("utm_source=facebook", facebook)
        self.assertEqual(facebook.count("#"), 4)

    def test_bad_name_is_refused(self):
        with self.assertRaises(ValueError):
            dc.load_carousel("../data")


if __name__ == "__main__":
    unittest.main()
