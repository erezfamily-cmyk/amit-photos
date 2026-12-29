---
name: yt-title
description: >-
  Writes ten YouTube titles for a video from thirty proven title formulas,
  checks each one the way YouTube and a phone show it, ranks them and marks
  the top three for a title test. Use for "title ideas", "write me titles",
  "what should I call this video".
---

# Ten titles

For amitphotos.com the titles are in Hebrew unless Amit asks for English. The
formulas are English: borrow the idea, never translate the pattern word for word.

1. Read `.agents/social-media-context-sms.md` (voice, audience) if it exists,
   and ask what the video is about if that isn't clear.
2. Look at the thirty formulas:

   ```bash
   python3 .claude/skills/yt-title/titlecheck.py formulas
   ```


3. Write **ten** titles, each from a different formula that fits the video.
   Every title has to be true to what the video shows: no promise the video
   doesn't keep.
4. Check them:

   ```bash
   python3 .claude/skills/yt-title/titlecheck.py check titles.txt
   ```

   Rewrite any title it flags, until all ten pass.
5. Rank the ten, best first, with one line on why for the top three. Mark
   the top three for a test: YouTube Studio's **Test & compare** tests up to
   three versions on one video and keeps the one people watch longest
   (thumbnails on every channel; titles where Studio offers it).

The formulas live in `titles.json` (name, pattern, an example, when to use
it). Add your own.
