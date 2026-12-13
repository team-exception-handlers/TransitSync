# AI contribution: 50% or more AI-generated
"""Tests for the wiki checker (scripts/check_wiki.py).

The template lines below are copied from our wiki's history, so a test fails
if the checker stops recognising the prompts that cost marks in Release 1.
Pages are written to a temporary folder; the real wiki is never read.
"""

import pytest

from scripts.check_wiki import Finding, check_page, check_wiki, main

PAGES = frozenset({"budget", "home", "design-patterns"})


def kinds(text: str) -> list[tuple[int, str]]:
    """(line, kind) of each finding on a one-page wiki."""
    return [(f.line, f.kind) for f in check_page("Page.md", text, PAGES)]


@pytest.mark.parametrize(
    "line",
    [
        # Deployment, Naming Conventions, Missing Knowledge and Budget pages
        "_Ssteps needed to deploy a release, verify it, and roll back if necessary._",
        "List the conventions used across the repository, or link to an "
        "established standard for each language and tool.",
        "Record of what the team needed to learn and how that learning "
        "influenced the project.",
        "Include estimated costs even when a service is covered by a free tier "
        "or credits.",
        "For existing diagrams, describe only what changed rather than "
        "repeating the entire architecture description.",
    ],
)
def test_template_prompts_are_found(line):
    """Each prompt is found on the line where it was left."""
    assert kinds(f"# Page\n\n{line}\n") == [(3, "template text")]


@pytest.mark.parametrize("line", ["| | | | | |", "- ", "- **Goal:**"])
def test_empty_template_fields_are_found(line):
    """An empty table row, list item or label was left for someone to fill."""
    assert kinds(f"{line}\n") == [(1, "empty template field")]


@pytest.mark.parametrize(
    "line",
    [
        "| **Total** | | | **$352 CAD** |",
        "| `api/main.py` | `create_app()` |",
        "- `scripts/check_wiki.py`",
        "- **Where:** `api/run_limits.py`",
    ],
)
def test_rows_and_items_with_some_text_are_not_empty(line):
    """Edge cases: a totals row leaves cells blank on purpose, and inline
    code counts as text."""
    assert kinds(f"{line}\n") == []


def test_a_label_followed_by_an_indented_list_is_filled_in():
    """Edge case: '- **Where:**' with sub-items under it is not empty."""
    assert kinds("- **Where:**\n  - `api/main.py`\n") == []


@pytest.mark.parametrize(
    "line",
    [
        "Added in [#PR_N](https://github.com/o/r/pull/PR_N)",
        "Follow-up: FOLLOW_UP_ISSUE",
        "All files were renamed in #RENAME_PR.",
        "Closes #N",
        "Signed agreement: [Link when available](link)",
        "Customer sign-off: TBD",
    ],
)
def test_placeholders_are_found(line):
    """Stand-ins that reached main or the wiki, and the template's (link)."""
    assert kinds(line) == [(1, "placeholder")]


@pytest.mark.parametrize(
    "line",
    [
        "See [Notes](#Notes) and the [budget](Budget#planned-costs).",
        "The limit is `TRANSITSYNC_RUN_TIMEOUT_S`, set in `.env`.",
        "Branch names look like `feat/<N>-short-name`.",
        "Issue #523 and PR #524 are merged.",
    ],
)
def test_ordinary_text_is_not_a_placeholder(line):
    """Edge cases: anchors, real numbers and examples in inline code."""
    assert kinds(line) == []


def test_fenced_code_blocks_are_skipped():
    """Edge case: commands and tables inside a code block are examples."""
    text = "```\ngit commit -m 'Fix #N'\n| | |\n```\nDone.\n"
    assert kinds(text) == []


def test_old_repository_links_are_found():
    """Links to the repository before it moved to the team organisation."""
    line = "[file](https://github.com/Gur-Lal/TransitSync/blob/main/README.md)"
    assert kinds(line) == [(1, "old repository link")]


def test_links_to_missing_pages_are_found():
    """Both link styles, with a [[text|page]] alias and an #anchor."""
    text = (
        "[[Budget]] and [[Design Patterns]] exist. "
        "[[Costs page]], [[the home page|Home]] and [old](Old-Page#top).\n"
    )
    assert kinds(text) == [(1, "missing page Costs page"), (1, "missing page Old-Page")]


def test_files_and_urls_are_not_page_links():
    """Edge case: images, files and web addresses are not wiki pages."""
    text = "![map](images/map.png) [doc](diagram.png) [site](https://rem.info)\n"
    assert kinds(text) == []


def test_check_wiki_reads_every_page_in_name_order(tmp_path):
    """Only .md files are pages, and a link to another page resolves."""
    (tmp_path / "Home.md").write_text("See [[Budget]].\n", encoding="utf-8")
    (tmp_path / "Budget.md").write_text("Total: TBD\n", encoding="utf-8")
    (tmp_path / "notes.txt").write_text("TBD\n", encoding="utf-8")
    assert check_wiki(tmp_path) == [
        Finding("Budget.md", 1, "placeholder", "Total: TBD")
    ]


def test_main_prints_findings_and_returns_1(tmp_path, capsys):
    """The page:line: kind: text format, then a one-line total."""
    (tmp_path / "Home.md").write_text("# Home\n\nPR_N\n", encoding="utf-8")
    assert main([str(tmp_path)]) == 1
    out = capsys.readouterr().out.splitlines()
    assert out == ["Home.md:3: placeholder: PR_N", "1 line to fix on 1 page"]


def test_main_returns_0_for_a_clean_wiki(tmp_path, capsys):
    """Accents and arrows print without an encoding error."""
    text = "# Home\n\nRoute map: REM ↔ métro\n"
    (tmp_path / "Home.md").write_text(text, encoding="utf-8")
    assert main([str(tmp_path)]) == 0
    assert "No template text" in capsys.readouterr().out


def test_main_rejects_a_folder_without_pages(tmp_path, capsys):
    """Edge case: a wrong path must fail loudly, not report a clean wiki."""
    with pytest.raises(SystemExit) as stop:
        main([str(tmp_path / "missing")])
    assert stop.value.code == 2
    assert "no wiki pages" in capsys.readouterr().err
