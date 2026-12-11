"""Every place that declares or pins the release agrees with VERSION.

VERSION, the chart, ui/package.json and (now) the image tags the README and the
deployment guide tell operators to pull. The last two had drifted: README pinned
:1.35.0 and the guide :1.33.0 against 1.37.19, and the 1.33.0 image predates the
admin-key tier the same guide tells operators to configure.
"""

import pathlib
import re
import shutil
import subprocess
import sys

import pytest

ROOT = pathlib.Path(__file__).resolve().parent.parent


def test_all_version_declarations_and_doc_pins_agree():
    result = subprocess.run(
        [sys.executable, "scripts/bump_version.py", "--check"],
        cwd=ROOT, capture_output=True, text=True,
    )
    assert result.returncode == 0, result.stderr


# ── the citation ─────────────────────────────────────────────────────────────
# GitHub's "Cite this repository" reads CITATION.cff, and nothing moved it.

DECLARATIONS = ("VERSION", "charts/llmproxy/Chart.yaml", "ui/package.json", "README.md",
                "docs/guide/deployment.md", "CITATION.cff", "CHANGELOG.md")


@pytest.fixture
def tree(tmp_path):
    for name in DECLARATIONS:
        (tmp_path / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy(ROOT / name, tmp_path / name)
    return tmp_path


def run(tree, *arguments):
    return subprocess.run([sys.executable, str(ROOT / "scripts" / "bump_version.py"), *arguments],
                          cwd=tree, capture_output=True, text=True)


def test_the_repository_has_a_citation():
    """The script accepts a layout without one; this repository is not such a layout."""
    cited = (ROOT / "CITATION.cff").read_text()
    assert len(re.findall(r'^version: ".*"$', cited, re.M)) == 1
    assert len(re.findall(r'^date-released: ".*"$', cited, re.M)) == 1


@pytest.mark.parametrize("pattern, line", [
    (r'^version: ".*"$', 'version: "0.0.1"'),
    (r'^date-released: ".*"$', 'date-released: "2001-01-01"'),
])
def test_the_check_reports_a_citation_of_another_release(tree, pattern, line):
    cff = tree / "CITATION.cff"
    cff.write_text(re.sub(pattern, line, cff.read_text(), flags=re.M))
    result = run(tree, "--check")
    assert result.returncode == 1
    assert "CITATION.cff" in result.stderr


def test_a_bump_moves_the_citation_to_the_day_of_the_changelog_section(tree):
    log = tree / "CHANGELOG.md"
    log.write_text("## [9.8.7] \u2014 2031-02-03\n\n" + log.read_text(encoding="utf-8"), encoding="utf-8")
    before = (tree / "CITATION.cff").read_text().splitlines()

    assert run(tree, "--set", "9.8.7").returncode == 0

    assert (tree / "CITATION.cff").read_text().splitlines() == [
        'version: "9.8.7"' if line.startswith("version:")
        else 'date-released: "2031-02-03"' if line.startswith("date-released:")
        else line for line in before]
    assert run(tree, "--check").returncode == 0
