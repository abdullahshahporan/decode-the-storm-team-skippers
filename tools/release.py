"""Copy candidate.py to <team_code>.py and prove the exact submitted bytes pass the official check.

Usage: py tools/release.py TEAM_CODE
"""

import hashlib
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


def main():
    if len(sys.argv) != 2 or not re.fullmatch(r"[A-Za-z0-9_-]+", sys.argv[1]):
        sys.exit("Usage: py tools/release.py TEAM_CODE   (letters, digits, - and _ only, no .py)")
    target = ROOT / f"{sys.argv[1]}.py"
    if target.stem.lower() in {"bot", "run", "candidate"}:
        sys.exit(f"{target.name} is a project file, not a team code")
    data = (ROOT / "candidate.py").read_bytes()
    text = data.decode("utf-8")  # raises when the file is not UTF-8
    if "class SkyFleetController" not in text:
        sys.exit("candidate.py has no SkyFleetController")
    if target.exists() and target.read_bytes() != data:
        print(f"Replacing an older {target.name}")
    target.write_bytes(data)
    changed = subprocess.run(
        ["git", "status", "--porcelain", "--", "skyfleet", "scenarios", "viewer", "run.py", "bot.py"],
        cwd=ROOT, capture_output=True, text=True, check=True).stdout.strip()
    if changed:
        sys.exit(f"STOP: organizer files were modified, the check would not be trustworthy:\n{changed}")
    code = subprocess.run([sys.executable, "run.py", "--bot", target.name, "--check", "--all"], cwd=ROOT).returncode
    same = target.read_bytes() == data
    print(f"\n{target.name}: {len(data)} bytes, sha256 {hashlib.sha256(data).hexdigest()}")
    print("READY TO SUBMIT" if code == 0 and same else f"NOT READY (check exit code {code})")
    sys.exit(0 if code == 0 and same else 1)


if __name__ == "__main__":
    main()
