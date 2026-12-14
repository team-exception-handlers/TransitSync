# AI contribution: 50% or more AI-generated
"""Check a wiki clone for template text, placeholders and broken links.

Release 1 lost marks because three wiki pages still showed the course
template's prompts, and later edits went live with unfilled numbers such as
``PR_N``. This script reads every page of a local wiki clone and lists each
line that still needs work, so the team can run it before every wiki push:

    python scripts/check_wiki.py ../TransitSync.wiki

Each finding is printed as ``page:line: kind: text``. The exit code is 1 when
something is found and 0 when every page is clean. Fenced code blocks and
inline code are skipped, because examples such as ``feat/<issue>-<name>`` are
meant to look like placeholders.
"""

from __future__ import annotations

import argparse
import io
import re
import sys
from dataclasses import dataclass
from pathlib import Path

# The wiki is cloned next to the repository (see .claude/CLAUDE.md)
DEFAULT_WIKI = Path(__file__).resolve().parents[1].parent / "TransitSync.wiki"

# Opening words of each prompt in the course's wiki template, copied from our
# pages as they were created in September 2026 (wiki history). A line that
# still starts with one of them was never filled in. "Ssteps" is the
# template's own typo, kept so the Deployment prompt is still recognised.
TEMPLATE_PROMPTS = (
    "diagram showing the major components and how they communicate",
    "responsibility of each layer",
    "main domain classes and their relationships",
    "for existing diagrams, describe only what changed",
    "include estimated costs even when a service is covered",
    "keep receipts and the corresponding payment statements",
    "diagram showing the application, hosting services",
    "describe where each component runs and how it is configured",
    "ssteps needed to deploy a release",
    "steps needed to deploy a release",
    "describe how transitsync will support equity",
    "each library, framework, database, service, and development tool",
    "consider privacy, accessibility, environmental effects",
    "record of what the team needed to learn",
    "list the conventions used across the repository",
    "performance goals and how they will be measured",
    "describe the people transitsync is being developed for",
    "focus on risks that could prevent transitsync from succeeding",
    "security risks relevant to transitsync and how the team will address",
    "to be completed before testing with users",
    "to be completed before users access a release",
)

# Stand-ins for a number or text that did not exist yet when a draft was
# written. "PR_N" and "FOLLOW_UP_ISSUE" reached the live wiki in December
# 2026, so any capitalised name ending in _N, _PR, _ISSUE or _NUMBER counts;
# "(link)" is the template's own stand-in for a missing link.
PLACEHOLDER = re.compile(
    r"\b(?:[A-Z]+_)+(?:N|PR|ISSUE|NUMBER)\b|\b(?:TBD|TODO|FIXME)\b|<[Nn]>"
    r"|(?<![\w&])#N\b|(?i:\]\(\s*link\s*\))"
)
TEMPLATE_LINK_TARGET = "link"
# The repository moved to the team organisation; old links still open, but
# they point at a fork that no longer gets updates
OLD_REPOSITORY = re.compile(r"github\.com/Gur-Lal/TransitSync", re.IGNORECASE)
EMPTY_TABLE_ROW = re.compile(r"^\s*\|(?:\s*\|)+\s*$")
EMPTY_LIST_ITEM = re.compile(r"^\s*[-*+]\s*$")
# A labelled item such as "- **Goal:**" with no text after the label
EMPTY_LABEL = re.compile(r"^\s*[-*+]\s+\*\*[^*]+:\*\*\s*$")
INLINE_CODE = re.compile(r"`[^`]*`")
FENCE = re.compile(r"^\s*(?:```|~~~)")
# [[Page Name]] or [[Link text|Page Name]], and [text](Page-Name#anchor).
# Targets with a scheme, a slash or a dot are URLs or files, not pages.
WIKI_LINK = re.compile(r"\[\[(?:[^\]|]*\|)?([^\]|]+)\]\]")
PAGE_LINK = re.compile(r"\]\(([^)\s:#/.][^)\s:#/.]*)(?:#[^)\s]*)?\)")


@dataclass(frozen=True)
class Finding:
    """One wiki line that still needs work."""

    page: str
    line: int
    kind: str
    text: str

    def __str__(self) -> str:
        return f"{self.page}:{self.line}: {self.kind}: {self.text}"


def _missing_pages(prose: str, pages: frozenset[str]) -> list[str]:
    """Names of wiki pages the line links to that are not in the clone.

    GitHub turns the spaces in a [[Page Name]] link into hyphens, and page
    names are matched without regard to case, as GitHub does.
    """
    missing = []
    for target in WIKI_LINK.findall(prose) + PAGE_LINK.findall(prose):
        name = target.split("#", 1)[0].strip()
        # "(link)" is already reported as a placeholder
        if name.lower() in ("", TEMPLATE_LINK_TARGET) or "/" in name or "." in name:
            continue
        if name.replace(" ", "-").lower() not in pages:
            missing.append(name)
    return missing


def _line_problems(line: str, next_line: str, pages: frozenset[str]) -> list[str]:
    """Kinds of problem on one line of prose (empty when the line is fine)."""
    prose = INLINE_CODE.sub("", line)
    kinds = []
    # Template prompts were often written in _italics_ or as list items
    if prose.strip().lstrip("_*># -").lower().startswith(TEMPLATE_PROMPTS):
        kinds.append("template text")
    # Checked on the whole line, because inline code counts as text. A label
    # followed by an indented list is filled in by that list
    empty_label = EMPTY_LABEL.match(line) and not next_line[:1].isspace()
    if EMPTY_TABLE_ROW.match(line) or EMPTY_LIST_ITEM.match(line) or empty_label:
        kinds.append("empty template field")
    if PLACEHOLDER.search(prose):
        kinds.append("placeholder")
    if OLD_REPOSITORY.search(prose):
        kinds.append("old repository link")
    kinds.extend(f"missing page {name}" for name in _missing_pages(prose, pages))
    return kinds


def check_page(name: str, text: str, pages: frozenset[str]) -> list[Finding]:
    """Every problem on one page, in line order, skipping fenced code blocks."""
    lines = text.splitlines()
    findings = []
    in_code = False
    for index, line in enumerate(lines):
        if FENCE.match(line):
            in_code = not in_code
            continue
        if in_code:
            continue
        next_line = lines[index + 1] if index + 1 < len(lines) else ""
        findings.extend(
            Finding(name, index + 1, kind, line.strip())
            for kind in _line_problems(line, next_line, pages)
        )
    return findings


def check_wiki(folder: Path) -> list[Finding]:
    """Check every Markdown page of a wiki clone, in file name order."""
    paths = sorted(folder.glob("*.md"))
    pages = frozenset(path.stem.lower() for path in paths)
    findings = []
    for path in paths:
        text = path.read_text(encoding="utf-8", errors="replace")
        findings.extend(check_page(path.name, text, pages))
    return findings


def _count(number: int, noun: str) -> str:
    """'1 page' or '3 pages'."""
    return f"{number} {noun}" if number == 1 else f"{number} {noun}s"


def main(argv: list[str] | None = None) -> int:
    """Print every finding and return the exit code: 1 if any, else 0."""
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    parser.add_argument(
        "wiki",
        nargs="?",
        type=Path,
        default=DEFAULT_WIKI,
        help="folder of the wiki clone (default: ../TransitSync.wiki)",
    )
    args = parser.parse_args(argv)
    if not any(args.wiki.glob("*.md")):
        parser.error(f"no wiki pages (.md files) in {args.wiki}")
    # Pages use accents, dashes and arrows. A Windows pipe (Git Bash) would
    # otherwise print them in the ANSI code page, which shows them garbled
    if isinstance(sys.stdout, io.TextIOWrapper):
        sys.stdout.reconfigure(encoding="utf-8", errors="backslashreplace")
    findings = check_wiki(args.wiki)
    for finding in findings:
        print(finding)
    if not findings:
        print("No template text, placeholders or broken links found")
        return 0
    pages = len({finding.page for finding in findings})
    print(f"{_count(len(findings), 'line')} to fix on {_count(pages, 'page')}")
    return 1


if __name__ == "__main__":
    sys.exit(main())
