"""Preserve locked Rust package license metadata and bundled notices."""
import json
from pathlib import Path
import shutil
import sys

data = json.loads(Path(sys.argv[1]).read_text())
out = Path(sys.argv[2])
inventory = []
for pkg in data["packages"]:
    if not pkg["source"]:
        continue
    name = pkg["name"] + "-" + pkg["version"]
    source = Path(pkg["manifest_path"]).parent
    inventory.append({k: pkg[k] for k in ("name", "version", "source", "license", "repository")})
    for item in source.iterdir():
        if item.is_symlink() or not item.is_file():
            continue
        if item.name.upper().startswith(("LICENSE", "LICENCE", "NOTICE", "COPYING", "COPYRIGHT")) or str(item) == pkg.get("license_file"):
            folder = out / "rust" / name
            folder.mkdir(exist_ok=True, parents=True)
            shutil.copyfile(item, folder / item.name)
(out / "workspace-dependencies.json").write_text(json.dumps(inventory, indent=2) + "\n")
