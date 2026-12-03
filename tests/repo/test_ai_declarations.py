# AI contribution: 50% or more AI-generated
"""Every source file declares its AI contribution (Release 1 feedback, section 8).

The course rule: each code file starts with one ``AI contribution: <level>``
line in its own comment syntax, at the same level as its pull request and
its AI_USAGE.md row. The grader counted Python, TypeScript, JavaScript and
CSS files and flagged nine without the line, so this test fails as soon as a
new file forgets it. Workflow YAML is checked too, as the team rules ask.

Exempt: files written by a tool (the OpenAPI types) and the reference
material inside the skill folders, which is not project code.
"""

import re
import subprocess
from functools import cache
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
CHECKED_SUFFIXES = frozenset({".py", ".ts", ".tsx", ".js", ".css", ".yml", ".yaml"})
# Written by openapi-typescript (npm run gen:api), never edited by hand
GENERATED = frozenset({"web/src/types/api.generated.ts"})
SKILL_FOLDERS = (".claude/", ".agents/")
# The line must be where a reader looks first; a shebang can come before it
HEADER_LINES = 5
DECLARATION = re.compile(
    r"AI contribution: (No substantial AI-generated code"
    r"|Below 50% AI-generated|50% or more AI-generated)"
)


@cache
def checked_files() -> tuple[str, ...]:
    """Tracked source files that must declare their AI contribution.

    Asks git rather than walking the folder, so ignored folders such as
    node_modules and .venv, and untracked scratch files, never count.
    """
    listing = subprocess.run(
        ["git", "ls-files", "-z"], cwd=REPO_ROOT, capture_output=True, check=True
    ).stdout.decode("utf-8")
    return tuple(
        sorted(
            path
            for path in listing.split("\0")
            if Path(path).suffix in CHECKED_SUFFIXES
            and path not in GENERATED
            and not path.startswith(SKILL_FOLDERS)
        )
    )


def declares_ai_contribution(path: Path) -> bool:
    """Return True when one of the first lines names a valid level."""
    with path.open(encoding="utf-8", errors="replace") as file:
        head = [file.readline() for _ in range(HEADER_LINES)]
    return any(DECLARATION.search(line) for line in head)


def test_every_source_file_declares_its_ai_contribution():
    """Lists every file without the line, so one run shows all of them."""
    missing = [
        path
        for path in checked_files()
        if not declares_ai_contribution(REPO_ROOT / path)
    ]
    assert missing == [], (
        "Add an 'AI contribution: <level>' line near the top of: " + ", ".join(missing)
    )


@pytest.mark.parametrize(
    "path",
    [
        "api/main.py",
        "tests/conftest.py",
        "web/src/lib/run-settings.ts",
        "web/src/components/station-canvas.tsx",
        "web/src/components/run-settings.css",
        ".github/workflows/ci.yml",
    ],
)
def test_the_check_covers_each_kind_of_source_file(path):
    """Guards against a check that passes by checking nothing."""
    assert path in checked_files()


def test_generated_api_types_are_exempt():
    """The OpenAPI types are rewritten by a tool, so they carry no header."""
    assert (REPO_ROOT / "web/src/types/api.generated.ts").is_file()
    assert "web/src/types/api.generated.ts" not in checked_files()


@pytest.mark.parametrize(
    "first_line",
    [
        "# AI contribution: 50% or more AI-generated",
        "// AI contribution: Below 50% AI-generated",
        "/* AI contribution: No substantial AI-generated code */",
    ],
)
def test_each_comment_style_counts(tmp_path, first_line):
    """Python and YAML use #, TypeScript uses //, CSS uses /* */."""
    source = tmp_path / "example.txt"
    source.write_text(first_line + "\nbody\n", encoding="utf-8")
    assert declares_ai_contribution(source)


def test_a_line_below_the_header_does_not_count(tmp_path):
    """Edge case: a declaration buried after the first lines is not a header."""
    source = tmp_path / "late.py"
    filler = "x = 1\n" * HEADER_LINES
    source.write_text(filler + "# AI contribution: 50% or more AI-generated\n")
    assert not declares_ai_contribution(source)


def test_a_made_up_level_does_not_count(tmp_path):
    """Edge case: only the three levels in AI_USAGE.md are valid."""
    source = tmp_path / "vague.py"
    source.write_text("# AI contribution: mostly AI\n")
    assert not declares_ai_contribution(source)
