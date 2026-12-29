# YouTube skills provenance

- Source: `https://github.com/pedrambuilds/youtube-agent-skill`
- Source commit: `81ff0e012a2375c3edb882eb546e4f2f8bd9b289`
- License: MIT; bundled at `_licenses/pedrambuilds-youtube-agent.LICENSE`
- Installed: 2026-12-29
- Installed skills: `yt-title`, `yt-seo`, `yt-retention` (3 of 12)

## Security review

- NVIDIA SkillSpector 2.14.0, local static analysis (`--no-llm`), on the source commit: `yt-title` 0, `yt-seo` 0, `yt-retention` 7 (LOW; it does not declare its tool permissions). All three: SAFE.
- All instructions and code of the three were read: no network access, no credentials, no other programs started. `retention.py` writes only `~/.claude/youtube/retention-notes.md`.
- No hidden Unicode characters in the three.
- `yt-retention` reads YouTube Studio through the user's signed-in Chrome. It must stay read-only.

## Local changes

Paths point to this project, references to skills that were not installed were removed, and short notes about Hebrew and site links were added. The only code change is two lines of text in `retention.py`.

## Not installed

- `yt-reply` posts in the user's name, and strangers' comments may carry instructions.
- `yt-human` is built for English and removes invisible formatting characters, which Hebrew text may need.
- `yt-shorts`, `yt-thumb`, `yt-script`, `yt-hook`, `yt-plan` overlap with `learn-reel` and the existing workflows.
- `yt-stats`, `yt-ideas` can be reconsidered later.

To update, review and scan the new commit first; do not run the source's install command, which takes whatever is on `main`.
