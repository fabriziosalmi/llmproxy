#!/usr/bin/env python3
"""Bump the version everywhere it is declared.

This used to write VERSION and nothing else, so the other two files that carry
a version drifted until someone remembered them by hand. Both did:

  * charts/llmproxy/Chart.yaml once declared 1.33.0 while still deploying the
    1.21.81 image — a defect that outlived eleven releases and is now guarded
    by tests/test_chart_consistency.py;
  * ui/package.json sat at 1.21.80 against a VERSION of 1.34.0, thirteen minor
    releases behind, because nothing ever updated it.

A release script that covers one file of three is a script that trains its
user not to trust it. This one rewrites all three and fails if a file it
expected to change did not, so a silent miss becomes a loud one.

Usage:
    python scripts/bump_version.py            # patch
    python scripts/bump_version.py --minor
    python scripts/bump_version.py --major
    python scripts/bump_version.py --set 1.35.0
    python scripts/bump_version.py --check    # verify the three agree, no writes
"""

import datetime
import json
import os
import re
import sys

VERSION_FILE = "VERSION"
CHART_FILE = os.path.join("charts", "llmproxy", "Chart.yaml")
UI_PACKAGE_FILE = os.path.join("ui", "package.json")

# Documents that tell the reader which image to pull. They are release pins like
# any other and went stale for the same reason the chart and UI once did: nothing
# moved them. README.md said :1.35.0 and deployment.md :1.33.0 at 1.37.19, and
# the 1.33.0 pin predates the admin-key tier it tells operators to configure.
DOC_PIN_FILES = ("README.md", os.path.join("docs", "guide", "deployment.md"))
_DOC_PIN = re.compile(r"(ghcr\.io/fabriziosalmi/llmproxy:)(\d+\.\d+\.\d+)")

# What GitHub's "Cite this repository" reads: a version and the day it was
# released, which is the day of its CHANGELOG section.
CITATION_FILE = "CITATION.cff"
CHANGELOG_FILE = "CHANGELOG.md"

_SEMVER = re.compile(r"^\d+\.\d+\.\d+$")


def read_version() -> str:
    with open(VERSION_FILE) as f:
        return f.read().strip()


def read_chart_versions() -> tuple:
    """(version, appVersion) as declared in Chart.yaml."""
    with open(CHART_FILE) as f:
        text = f.read()
    version = re.search(r"^version:\s*(\S+)", text, re.M)
    app_version = re.search(r"^appVersion:\s*\"?([^\"\s]+)\"?", text, re.M)
    return (
        version.group(1) if version else None,
        app_version.group(1) if app_version else None,
    )


def read_ui_version() -> str:
    with open(UI_PACKAGE_FILE) as f:
        return json.load(f).get("version")


def _write_chart(new_version: str) -> bool:
    with open(CHART_FILE) as f:
        text = f.read()
    updated = re.sub(r"^version:\s*\S+", f"version: {new_version}", text, count=1, flags=re.M)
    updated = re.sub(
        r"^appVersion:\s*\"?[^\"\s]+\"?",
        f'appVersion: "{new_version}"',
        updated,
        count=1,
        flags=re.M,
    )
    if updated == text:
        return False
    with open(CHART_FILE, "w") as f:
        f.write(updated)
    return True


def _write_ui(new_version: str) -> bool:
    """Rewrite only the version line — json.dump would reformat the whole file."""
    with open(UI_PACKAGE_FILE) as f:
        text = f.read()
    updated = re.sub(
        r'("version":\s*)"[^"]*"', rf'\1"{new_version}"', text, count=1
    )
    if updated == text:
        return False
    with open(UI_PACKAGE_FILE, "w") as f:
        f.write(updated)
    return True


def read_doc_pins() -> dict:
    """{file: [pinned versions]} for the documents in DOC_PIN_FILES."""
    pins = {}
    for path in DOC_PIN_FILES:
        if not os.path.exists(path):
            continue  # a layout without these documents has nothing to pin
        with open(path) as f:
            pins[path] = [m.group(2) for m in _DOC_PIN.finditer(f.read())]
    return pins


def _write_doc_pins(new_version: str) -> bool:
    """Rewrite every pinned tag; True when each document ends up pinned and current."""
    ok = True
    for path in DOC_PIN_FILES:
        if not os.path.exists(path):
            continue
        with open(path) as f:
            text = f.read()
        updated = _DOC_PIN.sub(rf"\g<1>{new_version}", text)
        if updated != text:
            with open(path, "w") as f:
                f.write(updated)
        ok = ok and bool(_DOC_PIN.search(updated))
    return ok


def read_citation() -> tuple:
    """(version, date-released) as declared in CITATION.cff, None for a missing line."""
    with open(CITATION_FILE) as f:
        text = f.read()
    version = re.search(r'^version: "(.*)"$', text, re.M)
    released = re.search(r'^date-released: "(.*)"$', text, re.M)
    return (
        version.group(1) if version else None,
        released.group(1) if released else None,
    )


def read_release_day(version: str):
    """The day of a version's CHANGELOG section, None while it has none."""
    if not os.path.exists(CHANGELOG_FILE):
        return None
    with open(CHANGELOG_FILE, encoding="utf-8") as f:
        found = re.search(
            rf"^## \[{re.escape(version)}\] \S+ (\d{{4}}-\d{{2}}-\d{{2}})$", f.read(), re.M
        )
    return found.group(1) if found else None


def _write_citation(new_version: str) -> bool:
    """Move the version and the day; True when the file then states both."""
    if not os.path.exists(CITATION_FILE):
        return True  # like the documents: a layout without it has nothing to cite
    day = read_release_day(new_version) or datetime.datetime.now(datetime.UTC).date().isoformat()
    with open(CITATION_FILE) as f:
        text = f.read()
    updated = re.sub(r'^version: ".*"$', f'version: "{new_version}"', text, flags=re.M)
    updated = re.sub(r'^date-released: ".*"$', f'date-released: "{day}"', updated, flags=re.M)
    if updated != text:
        with open(CITATION_FILE, "w") as f:
            f.write(updated)
    return read_citation() == (new_version, day)


def check() -> int:
    """Report disagreement between the three declarations. No writes."""
    version = read_version()
    chart_version, chart_app = read_chart_versions()
    ui_version = read_ui_version()

    problems = []
    if chart_version != version:
        problems.append(f"{CHART_FILE} version={chart_version} (VERSION={version})")
    if chart_app != version:
        problems.append(f"{CHART_FILE} appVersion={chart_app} (VERSION={version})")
    if ui_version != version:
        problems.append(f"{UI_PACKAGE_FILE} version={ui_version} (VERSION={version})")
    for path, pinned in read_doc_pins().items():
        if not pinned:
            problems.append(f"{path} pins no image tag (expected {version})")
        for tag in pinned:
            if tag != version:
                problems.append(f"{path} pins llmproxy:{tag} (VERSION={version})")

    if os.path.exists(CITATION_FILE):
        cited, released = read_citation()
        if cited != version:
            problems.append(f"{CITATION_FILE} version={cited} (VERSION={version})")
        day = read_release_day(version)
        if day and released != day:
            problems.append(f"{CITATION_FILE} date-released={released} ({CHANGELOG_FILE} says {day})")

    if problems:
        print("Version declarations disagree:", file=sys.stderr)
        for p in problems:
            print(f"  - {p}", file=sys.stderr)
        return 1
    print(f"All version declarations agree: {version}")
    return 0


def bump() -> int:
    if "--check" in sys.argv:
        return check()

    if not os.path.exists(VERSION_FILE):
        with open(VERSION_FILE, "w") as f:
            f.write("0.1.0")

    if "--set" in sys.argv:
        new_version = sys.argv[sys.argv.index("--set") + 1]
        if not _SEMVER.match(new_version):
            print(f"Not a semver version: {new_version}", file=sys.stderr)
            return 1
    else:
        major, minor, patch = map(int, read_version().split("."))
        if "--major" in sys.argv:
            major, minor, patch = major + 1, 0, 0
        elif "--minor" in sys.argv:
            minor, patch = minor + 1, 0
        else:
            patch += 1
        new_version = f"{major}.{minor}.{patch}"

    with open(VERSION_FILE, "w") as f:
        f.write(new_version)

    # A file that did not change is a file whose format moved out from under
    # this script. Say so rather than reporting success for one write of three.
    failed = [path for path, ok in (
        (CHART_FILE, _write_chart(new_version)),
        (UI_PACKAGE_FILE, _write_ui(new_version)),
        ("image pins in " + ", ".join(DOC_PIN_FILES), _write_doc_pins(new_version)),
        (CITATION_FILE, _write_citation(new_version)),
    ) if not ok]
    if failed:
        print(
            f"VERSION is now {new_version}, but these were NOT updated: "
            + ", ".join(failed),
            file=sys.stderr,
        )
        return 1

    print(f"LLMPROXY VERSION: {new_version}")
    print(
        f"  {VERSION_FILE}, {CHART_FILE} (version + appVersion), {UI_PACKAGE_FILE}, "
        f"image pins in {', '.join(DOC_PIN_FILES)}, {CITATION_FILE}"
    )
    return 0


if __name__ == "__main__":
    sys.exit(bump())
