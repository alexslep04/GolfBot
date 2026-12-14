"""What a browser keeps so that Play Solo, Play Puzzles and Pass & Play can be played with no connection.

Three things (see web/offline.js, which fetches them once the page is up, and web/sw.js,
which hands them back when the site cannot be reached):

- the page's own files: every script, style, font and picture under web/;
- the game: this checkout's own Python (the table, the rules, Golfbot: everything
  offline_table.py imports), as one JSON bundle;
- Pyodide, the Python that runs it in the browser, from a CDN at a pinned version (it is
  13 MB unpacked, about 6 MB sent: not something to keep in the repository).
"""
import ast
from hashlib import sha256
import json
from pathlib import Path

ROOT = Path(__file__).parent
WEB = ROOT / "web"
ENGINE = "https://cdn.jsdelivr.net/pyodide/v314.0.8/full/"
ENGINE_FILES = ("pyodide.mjs", "pyodide.asm.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json")
ENTRY = "offline_table"
# read by the game's code as it loads (rule_help.py)
DATA_FILES = ("RULES.md",)
# under web/, but no part of the page a browser plays on
NOT_KEPT = (".html", ".cjs", ".map")
NOT_KEPT_NAMES = ("sw.js",)
# a script the page asks for by its plain name (it starts it as a worker, and is not told its hash)
PLAIN_NAMES = ("offline-worker.js",)

_python = (None, None)  # (what the files looked like, the bundle made from them)


def python_modules():
    """The names of this checkout's modules the offline table needs: its own, and
    everything they import that lives here (found by reading the imports, loading nothing)."""
    found, queue = [], [ENTRY]
    while queue:
        name = queue.pop()
        path = ROOT / f"{name}.py"
        if name in found or not path.is_file():
            continue
        found.append(name)
        for node in ast.walk(ast.parse(path.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                queue += [alias.name.split(".")[0] for alias in node.names]
            elif isinstance(node, ast.ImportFrom) and node.module and not node.level:
                queue.append(node.module.split(".")[0])
    return sorted(found)


def python_bundle():
    """{"version": a hash of the files, "entry": the module to import, "files": {name: text}}.
    Made again only when a file has changed."""
    global _python
    paths = [ROOT / f"{name}.py" for name in python_modules()] + [ROOT / name for name in DATA_FILES]
    stamp = tuple((path.name, path.stat().st_mtime_ns, path.stat().st_size) for path in paths)
    if _python[0] != stamp:
        files = {path.name: path.read_text(encoding="utf-8") for path in paths}
        version = sha256(json.dumps(files, sort_keys=True).encode()).hexdigest()[:16]
        _python = (stamp, {"version": version, "entry": ENTRY, "files": files})
    return _python[1]


def static_files(emote_versions=None):
    """Every file of the page's (relative to the site's root), each named with a version, so
    that it is fetched once and again only when it has changed. Scripts and styles go by
    their content's hash and emotes by theirs, exactly as index.html and app.js ask for
    them; the rest (pictures, fonts: asked for by their plain names) by when they were last
    written, which the service worker looks past when the site cannot be reached."""
    emote_versions = emote_versions or {}
    kept = []
    for path in sorted(WEB.rglob("*")):
        if not path.is_file() or path.suffix in NOT_KEPT or path.name in NOT_KEPT_NAMES or path.name.startswith("."):
            continue
        name = path.relative_to(WEB).as_posix()
        if path.suffix in (".js", ".css") and path.parent == WEB and path.name not in PLAIN_NAMES:
            name += "?v=" + sha256(path.read_bytes()).hexdigest()[:16]
        elif path.parent.name == "emotes" and emote_versions.get(path.stem):
            name += "?v=" + emote_versions[path.stem]
        else:
            stat = path.stat()
            name += "?k=" + sha256(f"{stat.st_mtime_ns}:{stat.st_size}".encode()).hexdigest()[:12]
        kept.append("static/" + name)
    return kept


def manifest(emote_versions=None):
    """What to keep, and a version that changes whenever any of it does."""
    files = static_files(emote_versions)
    python = python_bundle()["version"]
    version = sha256(json.dumps([ENGINE, python, files]).encode()).hexdigest()[:16]
    return {"version": version, "engine": ENGINE, "engine_files": list(ENGINE_FILES),
            "python": f"api/offline/python?v={python}", "static": files}
