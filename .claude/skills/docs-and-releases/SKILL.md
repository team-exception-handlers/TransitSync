---
name: docs-and-releases
description: Use when writing or updating TransitSync wiki pages, the README, meeting minutes, sprint summaries, release notes, presentation slides or LLL evidence, or when preparing an iteration or release for SOEN 490 grading.
---

# Documentation and releases (TransitSync)

All course documentation lives in this repository and its wiki: the README, wiki pages, issues, milestones and GitHub releases. Each part is rated Poor, OK, Expected or Exceptional. This skill lists what each part needs, with the Release 1 feedback that cost marks, so the same feedback does not come back.

GitHub access is read-only. Claude drafts the text and edits the local wiki clone at `../TransitSync.wiki`; the team commits, pushes and posts.

## Writing style

- Plain student report voice. Do not address the reader. No em dashes and no emojis
- Define transit and math terms the first time they appear, at a first-year level
- Short sections, tables for comparisons, and a link to the issue, PR, commit or diagram behind each claim
- No personal information: no student IDs, phone numbers or addresses. Testers appear by first name only, and only with the consent recorded on the User Consent and License Agreement page
- End every drafted page, issue comment and release note with an AI acknowledgement naming the reviewer, for example `AI acknowledgement: drafted with Claude, reviewed and edited by Priyesh`

## Before pushing wiki changes

Run the checker from the repository root and fix every line it lists:

```
.\.venv\Scripts\python.exe scripts/check_wiki.py ../TransitSync.wiki
```

It flags the course template's prompt sentences, empty table rows and list items, stand-ins such as `PR_N`, `FOLLOW_UP_ISSUE`, `#N`, `TBD` and `(link)`, links to the old `Gur-Lal/TransitSync` repository, and links to wiki pages that do not exist. A page that needs an issue or PR number waits until that issue or PR exists; never push it with a stand-in.

## Wiki pages and what graders look for

| Page | Must contain | Release 1 feedback |
|---|---|---|
| Deployment | Deployment diagram, where each part runs and how it is configured, user assumptions with the test and result for each, release strategy (stakeholder, family and friends, alpha, beta, full release), deploy, verify and roll back steps, one record row per release | Still the course template (INV-1 Poor, CO-3) |
| Missing Knowledge and Independent Learning | One row per real gap (each LLL spike, plus tools learned on the job) with the evidence | Still the course template (CO-3) |
| Naming Conventions | The real branch, file and code naming rules, their exceptions and the test that checks them | Template prompt left at the top (CO-3) |
| Economic Impact | Figures from TransitSync runs, the value of time with its source, and a comparison with buying more service | No figures (EPM-2) |
| Diversity Statement, Legal and Ethical Issues | Accessibility and equity measures that are part of the design, linked to the code | Equity appeared only in the evaluation, not the design (IES-2) |
| Performance, Infrastructure and Tools, Library Comparisons | Expected scale, measured results against each target, bottlenecks, fallback plan, and each tool compared with named alternatives | Asked for a defined scale, a full-day benchmark and a fallback plan (DE-2) |
| Testing Plan and Continuous Integration | Test types, the coverage metric each tool collects with current numbers, the CI workflows and the review rule | Coverage metrics not named (CO-4) |
| Budget | Every service with its free-tier limits, monthly and actual cost, planned costs, labour estimate. Receipts kept | |
| Security | What is in place, linked to the code, and what is planned | |
| Architecture, Core Flows, Design Patterns, Logging | Diagrams and descriptions that match the code. Update them in the PR that changes the code | |
| Meeting Minutes, Sprint Summaries, Risks, Personas, Mockups, Stakeholder and User Feedback, User Consent and License Agreement | Kept current each iteration, with links to the issues each item changed | |

## Stories and sign-off

A story is ready for grading when its issue has the full "As a ..., I want ..., so that ..." statement, story points, priority, risk, a feature label, an iteration milestone, an `**Iteration:**` line, a `**Tests:**` line naming its test files, its linked PRs, and the customer sign-off. Close a story only after its demo steps pass, and record the sign-off on the issue (date and how it was given).

## LLL evidence

Each member's `[LLL]` spike issue must show that the proof of concept was reached. Before the issue is closed, its owner posts one comment with:
- the PR that holds the prototype
- the tests that prove it, by file name
- each Definition of Done item with its measured result
- the command that reproduces the results
- an AI acknowledgement

The PR has the milestone of the iteration it merged in and includes the learning log (roadblock, sources, adaptation). The comment on #191 is a worked example.

## Presentations and demos

- Number every slide
- Make the demo readable on the projector: full screen, browser zoom of 125% or more, a large terminal font, and no small text on charts
- Put the coverage numbers on a slide and name each metric: pytest-cov measures statement coverage for Python, and Vitest with V8 measures statements, branches, functions and lines for the front end
- Choose demo settings where the feature visibly does something (for holding, a run where trains are actually held), and rehearse on the build that will be shown
- Check the Performance page before the demo, and avoid runs known to hit the time limit

## End of an iteration or release

1. Checklist: planned stories closed or moved with a reason, each closed story links its PRs and tests, sign-off recorded, LLL evidence posted
2. Tag the merge commit (the team runs `git tag`): `Iteration_6`, `Release_2`, and so on
3. GitHub release notes for the tag, starting from GitHub's generated notes, with these sections: overall summary (at most four sentences), velocity and contractor estimate (planned and done story points, and hours times the stated rate), retrospective, breakdown by individual (each member writes their own, matching the repository history), deployment record
4. README: add the release demo video link
5. Update the Architecture (changes only), Deployment record, Risks, Budget (actual costs), Missing Knowledge and Performance pages
6. Check that `AI_USAGE.md` matches the file headers and PR declarations for the release
7. Run `scripts/check_wiki.py`
