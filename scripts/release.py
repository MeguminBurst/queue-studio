"""Create a deterministic ZIP from a source allowlist and a fresh web build."""

import hashlib
import json
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist"
TOP = (
    ".gitattributes", ".gitignore", ".prettierrc.json", "README.md", "LICENSE",
    "THIRD_PARTY_NOTICES.txt", "Start-Queue-Studio.cmd", "package.json",
    "package-lock.json", "vite.config.ts", "tsconfig.json",
)
TREES = {
    "docs": {".md", ".png"},
    "examples": {".csv", ".json"},
    "public": {".html", ".js", ".css", ".svg"},
    "scripts": {".mjs", ".ts", ".py"},
    "server": {".sql", ".ts"},
    "shared": {".ts"},
    "tests": {".ts"},
    "web": {".vue", ".ts", ".css", ".html", ".svg"},
    ".github/workflows": {".yml"},
}


def main():
    if not (ROOT / "public/index.html").is_file():
        raise SystemExit("Run npm run build first")
    files = [ROOT / name for name in TOP]
    for name, extensions in TREES.items():
        folder = ROOT / name
        files.extend(
            f for f in folder.rglob("*")
            if f.is_file() and f.suffix in extensions and not f.name.startswith(".")
        )
    version = json.loads((ROOT / "package.json").read_text(encoding="utf-8"))["version"]
    OUT.mkdir(exist_ok=True)
    path = OUT / f"Queue-Studio-v{version}.zip"
    with ZipFile(path, "w") as z:
        for f in sorted(files, key=lambda f: f.relative_to(ROOT).as_posix()):
            rel = f.relative_to(ROOT).as_posix()
            if not f.resolve().is_relative_to(ROOT) or f.is_symlink():
                raise SystemExit(f"Unexpected path: {rel}")
            data = f.read_bytes()
            if f.suffix == ".cmd":
                data = data.replace(b"\r\n", b"\n").replace(b"\n", b"\r\n")
            item = ZipInfo("queue-studio/" + rel, (2026, 1, 1, 0, 0, 0))
            item.create_system = 3
            item.external_attr = 0o100644 << 16
            z.writestr(item, data, compress_type=ZIP_DEFLATED, compresslevel=9)
    with ZipFile(path) as z:
        assert z.testzip() is None
    print(path.name, len(files), "files", hashlib.sha256(path.read_bytes()).hexdigest())


if __name__ == "__main__":
    main()
