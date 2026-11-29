# Native assignments and bulk cloning

**Product requirements · agreed design for the next new assignment**

A teacher should be able to give a class one link, open every student's private repository from one list and clone the whole assignment into recognisable student folders. Students should be able to use their ordinary GitHub accounts. At least five students created separate accounts because of the repository access requested by the current coursework tool.

## Approved interface design

Implement the teacher and student views using the [Git Rolling design system](../DESIGN.md). Keep the student's roster name first, retain keyboard navigation as layouts change, and follow the device's light or dark scheme. For assignment review, use the [deadline comparison rules](../DESIGN.md#deadline-comparison) and the [interactive review example](assignment-review-preview.html). The example uses fictional data. The requirements below govern the GitHub data and actions. Verify the implemented views against the [design acceptance checks](native-assignments-verification.md#design-acceptance-checks).

## Register a class once

- Support individual assignments in the teacher's GitHub organization. A teacher can create a class and run its native assignments without setting up Classroom 50 or a GitHub team.
- Keep one shared registration link per class. The student signs in through the existing scope-free OAuth flow, chooses an available roster entry and confirms once. The account link applies to subsequent assignments. The link and name choice do not establish school-verified identity. Keep registration closure, link rotation and teacher correction available.
- Use the organization installation to provision private repositories and grant the linked account write access. Students outside the organization can accept a repository invitation. The student can use this path without joining the organization, installing an app or authorizing access to personal repositories. Existing organization members can use the same assignment.
- Teachers can add and edit a student manually and import a UTF-8 CSV. Both paths support separate **given names** and **family names**, including multiple words in either field. Show the resulting clone folder in the class roster. Preserve the original spelling for display. Teachers can review the split for existing records once per class. Preserve the roster identity, account link and existing display names during conversion.

## Create an assignment

The teacher enters a title, a class-unique assignment slug and an optional deadline in Swedish local time. Show the resulting GitHub name before publication. The teacher chooses an entirely empty repository or a GitHub template. Empty means zero commits, including no generated README.

For a template, use the actual organization installation to read the source, check its template flag, generate a private trial repository in the target organization and verify the result. Clean up the trial repository. Surface permission, content and cleanup errors to the teacher. A failed generation blocks publication. A successful check applies to the source revision and permissions tested.

The teacher can edit the slug until the first acceptance and the title afterwards. At first acceptance, lock the slug and capture the then-current starter revision. Reverify a changed template before provisioning. Every student receives the same initial files from that revision, including simultaneous or late starters. Keep the revision and lock time visible to the teacher. The teacher may distribute a patch separately if a correction is needed.

## Start an assignment

Students open a short assignment invite link. A new student signs in and registers once for the class before continuing to that assignment. A returning student opens the assignment directly.

**Accept assignment** creates one private repository per student and assignment with the name `<class-slug>-<assignment-slug>-<github-login>`. Link it to the roster entry and GitHub repository ID. A second click reopens the same repository. Distinguish provisioning, pending repository invitation, ready and recoverable failure in the interface. A retry must resume safely after a partial success. Show five steps, explain how to accept an invitation by email or on GitHub, and offer **Go to your repo** when access is ready.

Starting after the deadline and pushing afterwards are allowed. Show the difference between a student who never started, one who started after the deadline, and one who started in time and pushed later. A teacher can see who has yet to start alongside the list of acceptances.

## Review work and deadlines

The class lists each title, accepted repositories, students with coursework in progress and deadline. **Accepted assignments** counts students with a created repository. **In progress** counts students whose GitHub account pushed at least one new coursework commit on any branch. A teacher-only push or a branch pointing at the starter adds nothing to that count. Identify partial counts when push evidence is incomplete. Select the title or **View** for starter details, editing and the copyable invite link. Show the last fetch time on both views, reuse repository evidence for five minutes and provide a manual refresh. Show relative commit times with the absolute timestamp available on hover. **Details** includes the student’s effective deadline and its editor. The in-progress count includes students whose GitHub activity confirms a push that adds coursework history beyond the starter and previously observed branch tips. A teacher push alone does not change this count. Missing activity or an unavailable Git object can leave coursework unconfirmed. The detail view shows the coursework commit count and latest coursework commit on the default branch.

| In the teacher's assignment view | Meaning |
| --- | --- |
| Student and repository | Show the roster name, linked GitHub account and a direct link to the current repository. |
| Commits and latest commit | Count commits reachable on the current default branch after excluding the generated starter commit. Show the tip commit's recorded committer time. With only starter code, show zero and no coursework commit. |
| Branches | Count all current branches at GitHub, including the default branch. An empty repository starts at zero. Link to the branch list. |
| Push activity | Show the latest push's time, branch and actor. Show post-deadline pushes across all branches, even if a later push comes from someone else. Attribute pushes using the GitHub actor. A teacher or bot push must never mark the student as the pusher. |
| At deadline | Open the preserved default-branch revision at the student's effective cutoff. Both the link and the deadline clone must resolve to the same revision, including after a later force-push. |

Compare the full commit IDs of the current and verified deadline revisions. If they match, show one abbreviated hash labelled “Current and at deadline”. If they differ, show both hashes and highlight only the current revision with a contrasting background and the text “Changed since deadline”. Keep both repository actions accessible. A late push to another branch can leave the default-branch revision unchanged. Pending, absent and unverified deadline revisions have no comparison highlight. The review follows the device's light or dark appearance, including when the preference changes while the page is open.

The teacher can grant an individual extension, including after the original deadline. Show which cutoff applies, recompute late activity and select the revision at that cutoff. If the new deadline is still in the future, show it as pending. A push is late when GitHub records it **after** the cutoff. A local commit made before the cutoff and pushed afterwards remains a late push. Show the commit's own timestamp separately so a teacher can also see when a commit is dated after the deadline. Display times in `Europe/Stockholm` with the applicable offset at ambiguous clock changes.

Distinguish a verified revision, starter code only, an empty repository, no repository at the cutoff and insufficient evidence. An unavailable or uncertain history must be visible to the teacher. Where a starter-only revision exists, it can still be opened. With no deadline only the current version is available.

## Clone the assignment

`gitroll clone` prompts for missing class, assignment and destination. **Latest is the default**. The teacher can opt into deadline mode. Flags skip the corresponding prompts. With all required selections provided and a compatible destination, the command can run unattended.

```sh
gitroll clone --class ykrea26h1 --assignment tmdb --dest ./grading
gitroll clone --class ykrea26h1 --assignment tmdb --at deadline --dest ./grading-deadline
```

Explicit `--at latest` is equivalent to omitting the option. Use the assignment's recorded repository list. Each student gets one local working directory. Deadline mode uses each student's effective deadline and reports unavailable versions individually. Authenticate the teacher for roster data and use teacher-authorized access to clone. Keep the installation private key on the server.

Running again only clones missing repositories. Identify an existing clone by repository identity and its recorded local folder, even after a name change in the roster. Preserve existing directories, branches and grading notes. Report unrelated directory collisions. A destination belongs to one assignment and mode. On a mismatch, explain the conflict and prompt for another destination, or exit with an actionable error when running without interaction. Report cloned, already present, unavailable and failed entries so a teacher can retry.

### Student folder names

1. Calculate names from the **entire class roster**, including students who have yet to accept. Use lowercase, fold diacritics (including `å → a`, `ä → a`, `ö → o`) and join multiple name parts with a single hyphen. Compare the normalized forms.
2. A unique given name, including a compound given name, is the folder name. For shared given names, append a hyphen and the first letter of the normalized family name.
3. Where that initial also collides, use the whole family name for everyone in that subgroup. Peers with a unique initial keep their short form.
4. When full normalized names collide, the teacher supplies distinct folder names on the roster. Apply the same validation and uniqueness check to overrides and automatically derived names. A folder must be one usable directory component within the destination. Surface unresolved names for teacher correction.
5. Recalculate proposals for a fresh destination. An existing checkout keeps its actual name.

| Roster example | Folders in a fresh destination |
| --- | --- |
| Frida Öberg alone | `frida` |
| Martin Olsson and Martin Wallin | `martin-o`, `martin-w` |
| Add Martin Öström to those two | `martin-olsson`, `martin-w`, `martin-ostrom` |
| Lars Erik von Sydow and Lars Erik von Essen | `lars-erik-von-sydow`, `lars-erik-von-essen` |
| Two students named Anna Lind | Two teacher-selected, class-unique folder names |

## First release

Start with the next **new** assignment. Existing Classroom 50 assignments can finish using their current links, registration and repository access. Existing repository transfers, automatic distribution of patches, autograding and automatic penalties are outside this release. The trial is complete when an outside student can start a private assignment, a second student cannot read it, the teacher can open both the current and verified deadline version, and both clone modes produce the expected local folders in a real pilot.

## Related records

[Product specification on GitHub](https://github.com/drblue/gitroll/issues/7) · [Architecture decision](adr/0002-native-assignments.md) · [Acceptance and pilot plan](native-assignments-verification.md)
