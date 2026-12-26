"""Sales switch for the posting scripts.

Reads the same PAYMENTS_ENABLED value the Worker gets from wrangler.toml, so posts stop or
resume offering purchases together with the site. Anything but an explicit "true" means closed.
"""

import tomllib
from pathlib import Path

WRANGLER = Path(__file__).parent.parent / "wrangler.toml"


def sales_open(path=WRANGLER):
    try:
        config = tomllib.loads(Path(path).read_text(encoding="utf-8"))
    except (OSError, tomllib.TOMLDecodeError):
        return False
    return config.get("vars", {}).get("PAYMENTS_ENABLED") == "true"
