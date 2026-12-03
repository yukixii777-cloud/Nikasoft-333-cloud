"""Build the Pages artifact from the current design and fetched schedule."""
import json
import re
import shutil
from pathlib import Path

public = Path("public")
snapshot = json.loads((public / "data/schedule.json").read_text(encoding="utf-8"))
if snapshot.get("className") != "7 «И»" or not snapshot.get("days"):
    raise ValueError("Cannot publish a missing or invalid schedule.")
# A literal '<' cannot appear inside the embedded JSON script, even in source labels.
payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
source = Path("index.html").read_text(encoding="utf-8")
page, count = re.subn(
    r'(<script type="application/json" id="embedded-schedule">).*?(</script>)',
    lambda match: match[1] + payload + match[2],
    source,
    flags=re.DOTALL,
)
if count != 1:
    raise ValueError("Expected exactly one embedded schedule in index.html.")
(public / "index.html").write_text(page, encoding="utf-8")
shutil.copyfile("DC2BD5C3-8129-45B5-A17C-341C53F2E84D.png", public / "apple-touch-icon.png")
(public / ".nojekyll").touch()
