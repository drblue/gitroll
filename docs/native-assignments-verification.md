# Native assignment acceptance and pilot plan

Use this plan to verify the [product requirements](native-assignments.md) and [organization provisioning decision](adr/0002-native-assignments.md). The feature-branch checks below use controlled data. The real GitHub pilot is the final acceptance step.

## Feature-branch results

| Exercised | Observed |
| --- | --- |
| Teacher and student HTTP routes | A teamless class accepted a manual entry and a CSV import. An outside account registered once and started an assignment. A signed-in classmate could not open that repository through Git Rolling. Legacy team membership and class revocation remained enforced in mixed classes. |
| Provisioning with simulated GitHub responses | The private trial blocked publication on failure and cleaned up on retry. Concurrent starts shared the locked starter. Tests covered an unrelated same-name repository, an interrupted create, invitations and inherited repository access. |
| Grading and the actual CLI | Using a local Git repository and the normal authenticated HTTP endpoints, the review link and deadline clone selected the same object. A teacher push advanced the current revision without flagging the student. An individual extension changed a fresh deadline checkout. Repeating a latest clone preserved local grading edits. |
| Historical evidence | Git tests exercised forced updates, branch changes and deletions, missing and delayed activity, duplicate deliveries, exact-cutoff pushes and archived objects during a GitHub outage. Unresolved time intervals produced an unverified state. |
| Migration | An old SQLite schema with existing classes, a Classroom 50 assignment and a linked unsplit roster row survived migration and a second startup. The teacher could confirm the split while retaining the same roster and account IDs. |
| Interface | Impeccable's independent visual and browser passes prompted changes to revision order, invitation actions, date formatting and the roster toolbar. Rendered desktop and phone layouts were checked at 1440, 390 and 320 pixels. Switching system appearance retained focus and the expanded row. |

Run `npm run check` and `npm test` from the checkout to repeat the automated checks. The [pilot setup](native-assignments-pilot.md) covers credentials, webhook delivery, durable storage, student isolation and the teacher's cloning commands.

## Service and CLI acceptance checks

| Scenario | Expected observation |
| --- | --- |
| Register for two native assignments | An outside GitHub account claims one roster row. The second assignment opens without a new name choice, organization membership or personal repository permission. Closing or rotating registration prevents new claims through the old link. |
| Correct a mistaken name selection | The teacher can correct the account link. Existing repositories remain attributed and their access is explicitly reconciled. A revoked account cannot self-register into the class. |
| Create an assignment | Reject a duplicate assignment slug within the class. Show the proposed GitHub repository name. An inaccessible source, a regular repository used as a template, or an installation unable to generate a private repository produces an actionable error. Verify trial cleanup on success and an identifiable retry target on cleanup failure. |
| Change the template at the two boundaries | Trial source A, then change the template to B. Have two students accept concurrently. Both get B and one locked slug. Change the source to C. A third student still gets B. An edit before first acceptance can change the slug, an edit afterwards can change the title. |
| Recover provisioning | Interrupt after GitHub creates the repo and before the invite is recorded. Retrying produces one private repository and one usable invitation. A pre-existing unrelated repository of the same name remains untouched. |
| Start with an empty repository or a template | Empty starts with zero branches and commits. The generated starter displays zero coursework commits. On the first student push, the default branch and counts update. |
| Inspect branches and actors | The student pushes to a side branch and the teacher pushes to the default branch. Both actors and refs are visible. Count default-branch commits and all remote branches, including beyond the first API page. Deleting a side branch reduces the branch count while preserving its push history. |
| Cross the cutoff | Push A before deadline, create B locally before deadline, then push B afterwards. Current opens B, deadline opens A, and the row distinguishes the recorded commit time and late push time. A teacher-only later push leaves student attribution intact. A push recorded exactly at the cutoff is on time. |
| Accept late or push late | Distinguish never started, no repo at cutoff, an empty repo at cutoff and starter only. Allow later acceptance and pushes. Show timestamps in Stockholm time across daylight saving changes. |
| Change history | After the cutoff, force-push unrelated history or change the default branch. Both the deadline link and deadline clone still open the correct historical tree. Simulate delayed, duplicate and missing events. An unresolvable gap is displayed as unverified. |
| Extend one student | Extend after the original deadline, first to a future date and then test a historical extension with known activity. Only this student's flags and deadline revision change. Compare the UI and fresh CLI checkout with the expected Git object. |
| Populate the roster | Add a student manually. Import a CSV with separately quoted given and family names. Check the clone folder column, including compound names and diacritics. Require distinct teacher overrides for identical normalized full names. Review an existing unsplit name without guessing its boundary or losing the account link. |
| Exercise the CLI | Run interactively, with each flag individually, and with all flags. Latest is the default. Verify per-student HEADs in a fresh deadline destination. Report missing or unverified entries individually and allow a later retry. |
| Repeat a clone | Grade in a folder with uncommitted edits. Add a namesake to the roster and rerun. The old folder, checked-out revision and edits survive. Only the new repository is cloned. A fresh destination uses the names from the full current roster. Reject a different assignment or mode in the same destination and handle an interrupted clone or unrelated folder safely. |
| Upgrade data | Exercise both legacy and native assignments with an existing class, and create a native class without a team. An old two-column name/display-name CSV must never be silently interpreted as given/family names. Test an explicit format choice or distinct headers. |

For the naming cases, use the [folder examples in the PRD](native-assignments.md#student-folder-names). Include a three-way first-name collision, two initials that match only after normalization, repeated full names, and path-unsafe overrides.

## Design acceptance checks

Use these checks on the implemented teacher and student pages. The [design system](../DESIGN.md) and [review example](assignment-review-preview.html) are the visual references.

| Exercise | Expected observation |
| --- | --- |
| Push to a side branch after the deadline while the default-branch tip stays fixed | The late push shows its branch, actor and time. The comparison displays one hash under **Current and at deadline**. Both current and deadline actions work. |
| Advance the default branch after the deadline | Both revisions are distinguishable, even if their short prefixes match. Only the current revision has a highlighted background and **Changed since deadline** text. Open both actions and verify their Git IDs. |
| Inspect a pending deadline, a missing repo, an empty repo, unverified history and an assignment without a deadline | Each case shows its applicable state or current version. None shows a changed-revision highlight. |
| Switch the device appearance from light to dark and back with a student work dialog open | The page, native controls and comparison highlight follow immediately. The dialog stays open and keyboard focus is preserved. The comparison remains understandable from its text in both themes. |
| Use the teacher and student flows on desktop and phone | Names lead each roster row. The class sections, student actions and revision details remain accessible as navigation moves from the side rail to the compact layout. Verify keyboard operation and check the student sign-in explanation in both themes. |

## Real GitHub pilot

Use a separate installation, a disposable organization or isolated test repositories, a teacher account and two student accounts. Include an outside collaborator and a test organization member to evaluate inherited permissions. Use a local or staging database and a temporary grading destination.

1. Create a native class from the teacher view, add one student manually and import the other. Inspect the student sign-in consent and resulting repository invitation.
2. Run one empty assignment and one template assignment. Confirm private visibility, role and direct access with each student's actual session. Try the other student's repository URL as each student. A visible classmate repository is a pilot failure.
3. Perform the template A/B/C and concurrent-acceptance exercise. Record the locked source revision, generated starter trees, repository IDs and trial cleanup. Check that the student can push without changing repository visibility.
4. Set a short deadline. Push on both sides, use a side branch, push once as the teacher, rewrite the default branch and grant one retroactive extension. Compare recorded actors and push times with GitHub. Confirm the preserved deadline tree still opens for the teacher.
5. Clone current and deadline versions into separate destinations. Compare observed HEADs and folder names with the teacher view. Add a late starter and repeat. Record the result for a destination conflict and a rerun with local edits.
6. Rehearse the data migration on a copy and exercise an existing Classroom 50 assignment. Record installation permissions, outstanding failures and the pilot evidence before deciding to release the next new assignment.
