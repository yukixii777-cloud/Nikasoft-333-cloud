"""Build the Pages artifact from the current design and fetched schedule."""
import base64
import hashlib
import json
import re
import shutil
from pathlib import Path
from urllib.parse import urlsplit


# Hash only the executable scripts and stylesheet in the trusted template.
# School data is inserted afterward, into a non-executable JSON element.
def csp_hashes(source, tag):
    blocks = re.findall(rf"<{tag}>(.*?)</{tag}>", source, flags=re.DOTALL)
    if not blocks:
        raise ValueError(f"No inline {tag} blocks in the template")
    return " ".join(
        "'sha256-" + base64.b64encode(hashlib.sha256(block.encode("utf-8")).digest()).decode("ascii") + "'"
        for block in blocks
    )


public = Path("public")
snapshot = json.loads((public / "data/schedule.json").read_text(encoding="utf-8"))
if snapshot.get("className") != "7 «И»" or not snapshot.get("days"):
    raise ValueError("Cannot publish a missing or invalid schedule.")
# A literal '<' cannot appear inside the embedded JSON script, even in source labels.
payload = json.dumps(snapshot, ensure_ascii=False, separators=(",", ":")).replace("<", r"\u003c")
source = Path("index.html").read_text(encoding="utf-8")
# Keep the deployed app self-contained and calculate the policy from the exact
# bytes shipped. Local development uses the same scripts and styles directly.
for filename in ("app.css", "objects.css", "schedule.js", "push-client.js", "app.js"):
    if filename.endswith(".css"):
        ref = f'<link rel="stylesheet" href="./{filename}">'
        tag = "style"
    else:
        ref = f'<script src="./{filename}"></script>'
        tag = "script"
    if source.count(ref) != 1:
        raise ValueError(f"Expected one reference to {filename} in index.html")
    source = source.replace(ref, f"<{tag}>\n{Path(filename).read_text(encoding='utf-8')}</{tag}>")
config = json.loads(Path("push-config.json").read_text(encoding="utf-8"))
endpoint = config["api"]
if endpoint:
    url = urlsplit(endpoint)
    if (url.scheme != "https" or not re.fullmatch(r"[a-z0-9.-]+", url.netloc)
            or url.path or url.query or url.fragment):
        raise ValueError("Push API must be a bare HTTPS origin without a trailing slash")
policy = (
    "default-src 'none'; base-uri 'none'; form-action 'none'; "
    f"script-src {csp_hashes(source, 'script')}; style-src {csp_hashes(source, 'style')}; "
    "font-src 'self'; img-src 'self'; manifest-src 'self'; worker-src 'self'; child-src 'self'; "
    f"connect-src 'self' {endpoint}".rstrip()
)
charset = '<meta charset="utf-8">'
if source.count(charset) != 1:
    raise ValueError("Expected one charset declaration at the start of the head")
source = source.replace(charset, charset + f'\n  <meta http-equiv="Content-Security-Policy" content="{policy}">')
page, count = re.subn(
    r'(<script type="application/json" id="embedded-schedule">).*?(</script>)',
    lambda match: match[1] + payload + match[2],
    source,
    flags=re.DOTALL,
)
if count != 1:
    raise ValueError("Expected exactly one embedded schedule in index.html.")
(public / "index.html").write_text(page, encoding="utf-8")
shutil.copyfile("apple-touch-icon.png", public / "apple-touch-icon.png")
(public / "assets").mkdir(exist_ok=True)
assets = ("lake880.webp", "lake2080.webp", "manrope.woff2", "Manrope-OFL.txt", "icon-192.png", "icon-512.png", "icon-maskable.png")
revision = hashlib.sha256(source.encode())
for asset in assets:
    path = Path("assets", asset)
    revision.update(path.read_bytes())
    shutil.copyfile(path, public / path)
revision.update((public / "apple-touch-icon.png").read_bytes())
for filename in ("manifest.webmanifest", "push-config.json"):
    revision.update(Path(filename).read_bytes())
    shutil.copyfile(filename, public / filename)
worker = Path("sw.js").read_text(encoding="utf-8")
revision.update(worker.encode())
(public / "sw.js").write_text(worker.replace("__APP_REVISION__", revision.hexdigest()[:20]), encoding="utf-8")
(public / ".nojekyll").touch()
