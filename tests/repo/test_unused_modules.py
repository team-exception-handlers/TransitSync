# AI contribution: 50% or more AI-generated
"""Every simulator and API module is used by the app (Release 1 feedback, section 3).

The grader found four simulator modules that only tests imported, which
counts as unused code. This test reads the imports of every Python file and
fails when a module in ``simulator/`` or ``api/`` has no importer outside
``tests/``. Code that is planned but not wired in yet must be listed in
``WAITING_FOR_A_TASK`` with the issue that will use it, and the list is
checked too, so an entry is removed once the module is used.
"""

import ast
from functools import cache
from pathlib import Path

import pytest

REPO_ROOT = Path(__file__).resolve().parents[2]
CHECKED_PACKAGES = ("simulator", "api")
# Folders whose files count as real users of a module (not tests)
APP_FOLDERS = ("simulator", "api", "scripts")
# The ASGI entry point: uvicorn loads it by name ("api.main:app")
ENTRY_POINTS = frozenset({"api.main"})
WAITING_FOR_A_TASK = {
    # US-1.4: the dwell model is wired into train departures by #393
    "simulator.trains.dwell": "#393",
    # US-6.2: the paired comparison route returns these results in #280
    "api.paired_comparison": "#280",
}


def _module_name(path: Path, root: Path = REPO_ROOT) -> str:
    """Dotted module name of a file, with ``__init__`` naming its package."""
    parts = list(path.relative_to(root).with_suffix("").parts)
    if parts[-1] == "__init__":
        parts.pop()
    return ".".join(parts)


def _python_files(folder: str) -> list[Path]:
    return sorted(
        p for p in (REPO_ROOT / folder).rglob("*.py") if "__pycache__" not in p.parts
    )


def _imported_names(path: Path, root: Path = REPO_ROOT) -> set[str]:
    """Every dotted name a file imports, with relative imports made absolute."""
    tree = ast.parse(path.read_text(encoding="utf-8"))
    package = _module_name(path, root).split(".")
    if path.name != "__init__.py":
        package = package[:-1]
    names = set()
    for node in ast.walk(tree):
        if isinstance(node, ast.Import):
            names.update(alias.name for alias in node.names)
        elif isinstance(node, ast.ImportFrom):
            base = package[: len(package) - node.level + 1] if node.level else []
            module = ".".join([*base, node.module] if node.module else base)
            names.add(module)
            # "from package import module" imports the module itself
            names.update(f"{module}.{alias.name}" for alias in node.names)
    return names


@cache
def app_importers() -> dict[str, set[str]]:
    """Map each checked module to the non-test modules that import it."""
    modules = {
        _module_name(p) for folder in CHECKED_PACKAGES for p in _python_files(folder)
    }
    importers: dict[str, set[str]] = {module: set() for module in modules}
    for folder in APP_FOLDERS:
        for path in _python_files(folder):
            importer = _module_name(path)
            for name in _imported_names(path):
                for module in modules:
                    # Importing a.b.c also uses a.b; a module never uses itself
                    used = name == module or name.startswith(f"{module}.")
                    if used and module != importer:
                        importers[module].add(importer)
    return importers


def test_every_module_has_an_importer_outside_tests():
    skipped = ENTRY_POINTS | WAITING_FOR_A_TASK.keys()
    unused = sorted(
        module
        for module, users in app_importers().items()
        # "api" and "simulator" themselves are package roots, not modules
        if not users and module not in skipped and "." in module
    )

    assert unused == [], (
        "only tests import these modules; wire them into the app, delete them, "
        "or list them in WAITING_FOR_A_TASK with the issue that will use them"
    )


@pytest.mark.parametrize("module", sorted(WAITING_FOR_A_TASK))
def test_waiting_modules_are_still_unused(module):
    # Once the task wires the module in, its entry must be removed
    assert app_importers()[module] == set()


def test_relative_and_package_imports_count_as_use(tmp_path):
    package = tmp_path / "simulator" / "trains"
    package.mkdir(parents=True)
    user = package / "user.py"
    user.write_text(
        "from .dwell import DwellModel\nfrom ..control import rules\n",
        encoding="utf-8",
    )

    names = _imported_names(user, root=tmp_path)

    assert "simulator.trains.dwell" in names
    assert "simulator.control.rules" in names
