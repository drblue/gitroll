# Issue tracker

Issues and specifications live in GitHub Issues for `drblue/gitroll`. Use `gh` with `--repo drblue/gitroll` to target the project explicitly.

- Publish a specification or ticket with `gh issue create --title <title> --body-file <path>`. Apply the specified triage label at creation.
- Read and find tickets with `gh issue view` and `gh issue list`. Apply labels with `gh issue edit --add-label` or `--remove-label`.
- Use GitHub sub-issues for parent-child relationships and GitHub's native blocked-by dependencies to record prerequisites. If unavailable, use `Part of #<parent>` and `Blocked by: #<issue>` in the child issue body. A ticket is unblocked when all blockers are closed.
- When an issue is resolved, record the outcome and close it with `gh issue close`.

## Pull requests as a triage surface

**PRs as a request surface: no.**

## Wayfinding

Use one GitHub issue labelled `wayfinder:map` for the map and sub-issues labelled `wayfinder:<type>` for tickets. Claim an unblocked ticket by assigning it to yourself. Resolve it by adding an answer comment, closing the ticket, and linking the result from the map.
