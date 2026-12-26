import sys
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import MagicMock, patch

sys.path.insert(0, str(Path(__file__).parent.parent / "src"))

# The posting scripts import API clients that these tests never call.
with patch.dict(sys.modules, {"anthropic": MagicMock(), "requests": MagicMock(), "claude_api": MagicMock()}):
    import week_photo_social as week
    import youtube_video as youtube
from sales_mode import sales_open

PHOTO = {"id": "p1", "title": "אגם", "description": "אגם", "category": "יוון"}


def weekly_captions(is_open):
    """The Instagram caption and the Facebook message, without sending anything."""
    post = MagicMock()
    with patch.object(week, "requests", MagicMock(post=post)), \
         patch.object(week, "sales_open", return_value=is_open), \
         patch.object(week, "get_location_id", return_value=None), \
         patch("time.sleep"), \
         patch.multiple(week, IG_USER_ID="1", IG_TOKEN="t", FB_PAGE_ID="1", FB_TOKEN="t"):
        week.post_to_instagram(PHOTO, "כיתוב", "https://example.com/a.jpg", "#tag")
        instagram = post.call_args_list[0].kwargs["data"]["caption"]
        post.reset_mock()
        week.post_to_facebook(PHOTO, "כיתוב", "https://example.com/a.jpg", "#tag")
        facebook = post.call_args_list[0].kwargs["data"]["message"]
    return instagram, facebook


class SocialSalesModeTest(unittest.TestCase):
    def test_switch_reads_the_production_value_only(self):
        with TemporaryDirectory() as folder:
            config = Path(folder) / "wrangler.toml"
            self.assertFalse(sales_open(config))
            for text, expected in [
                ('[vars]\nPAYMENTS_ENABLED = "true"\n', True),
                ('[vars]\nPAYMENTS_ENABLED = "false"\n[previews.vars]\nPAYMENTS_ENABLED = "true"\n', False),
                ("not toml [", False),
            ]:
                config.write_text(text, encoding="utf-8")
                self.assertIs(sales_open(config), expected)

    def test_weekly_posts_offer_a_purchase_only_while_sales_are_open(self):
        for caption in weekly_captions(False):
            self.assertNotIn("לרכיש", caption)
            self.assertIn("amitphotos.com", caption)
        instagram, facebook = weekly_captions(True)
        self.assertIn("זמין לרכישה", instagram)
        self.assertIn("לרכישת התמונה", facebook)

    def test_video_description_offers_prints_only_while_sales_are_open(self):
        for is_open in (False, True):
            with patch.object(youtube, "sales_open", return_value=is_open):
                _, description, _ = youtube.build_metadata("Greece", 20)
            self.assertEqual("prints available" in description, is_open)
            self.assertEqual("/sale/" in description, is_open)
            self.assertIn("Full gallery:\nhttps://amitphotos.com\n\n", description)


if __name__ == "__main__":
    unittest.main()
