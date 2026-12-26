#!/usr/bin/env python3
"""Generate sample captions with the current models, without posting anything.

1. A one-line request to each model, so a rejected model ID or parameter fails here, not in a live post.
2. Instagram, Facebook and Threads captions for a few gallery photos, written to the job summary.
No publish function is called and no state file is written.
"""
import json
import os
import random
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "src"))

import anthropic  # noqa: E402
import claude_api  # noqa: E402
import facebook_post  # noqa: E402
import instagram_post  # noqa: E402
import threads_post  # noqa: E402

SAMPLES = int(os.environ.get("PREVIEW_SAMPLES", "2"))


def smoke_test(client):
    lines = []
    for model in (claude_api.MODEL, claude_api.MODEL_SONNET, claude_api.MODEL_FAST):
        msg = claude_api.create(client, model=model, max_tokens=20,
                                messages=[{"role": "user", "content": "Reply with the single word: ok"}])
        lines.append(f"- `{model}` ({msg.model}): {claude_api.text(msg)!r}, "
                     f"{msg.usage.input_tokens} in / {msg.usage.output_tokens} out")
    return lines


def sample_photos():
    photos = json.loads((ROOT / "data" / "photos.json").read_text(encoding="utf-8"))
    photos = photos.get("photos", photos) if isinstance(photos, dict) else photos
    usable = [p for p in photos if p.get("id") and p.get("title") and (p.get("url") or p.get("thumbnail"))]
    random.seed(os.environ.get("GITHUB_RUN_ID", "preview"))
    return random.sample(usable, min(SAMPLES, len(usable)))


def main():
    client = anthropic.Anthropic()
    out = ["## Model check", *smoke_test(client), ""]
    for photo in sample_photos():
        out.append(f"## {photo.get('title')} ({photo.get('category', '')})")
        for name, module in (("Instagram", instagram_post), ("Facebook", facebook_post), ("Threads", threads_post)):
            try:
                caption = module.generate_caption(photo)
            except Exception as error:  # report every platform, even if one fails
                caption = f"ERROR: {type(error).__name__}: {error}"
            out += [f"### {name}", "", "```text", caption, "```", ""]
    report = "\n".join(out)
    print(report)
    summary = os.environ.get("GITHUB_STEP_SUMMARY")
    if summary:
        with open(summary, "a", encoding="utf-8") as fh:
            fh.write(report + "\n")
    if "ERROR:" in report:
        sys.exit(1)


if __name__ == "__main__":
    main()
