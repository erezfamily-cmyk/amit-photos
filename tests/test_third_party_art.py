import json
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

from third_party_art import THIRD_PARTY_ART_IDS, is_third_party_art, without_third_party_art  # noqa: E402

# Every script that picks photos to post or to put in a video on its own.
POSTING_SCRIPTS = [
    "camera_edu_post", "facebook_post", "instagram_b2b_post", "instagram_post", "instagram_story",
    "pinterest_post", "puzzle_social_post", "quiz_social_post", "redbubble_social_post", "reel_post",
    "threads_post", "week_photo_social", "youtube_tutorial", "youtube_video", "zazzle_social_post",
]


class ThirdPartyArtTest(unittest.TestCase):
    def test_list_loads(self):
        data = json.loads((ROOT / "data" / "third_party_art.json").read_text(encoding="utf-8"))
        self.assertEqual(len(THIRD_PARTY_ART_IDS), len(data["photos"]))

    def test_filter_drops_listed_photos(self):
        art_id = next(iter(THIRD_PARTY_ART_IDS))
        photos = [{"id": art_id}, {"id": "own-photo"}]
        self.assertTrue(is_third_party_art(art_id))
        self.assertTrue(is_third_party_art({"id": art_id}))
        self.assertEqual(without_third_party_art(photos), [{"id": "own-photo"}])

    def test_every_posting_script_uses_the_filter(self):
        for name in POSTING_SCRIPTS:
            source = (ROOT / "src" / f"{name}.py").read_text(encoding="utf-8")
            with self.subTest(script=name):
                self.assertIn("from third_party_art import is_third_party_art", source)
                self.assertGreaterEqual(source.count("is_third_party_art("), 1)


if __name__ == "__main__":
    unittest.main()
