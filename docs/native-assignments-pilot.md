# Test Git Rolling on the feature branch

Use `codex/native-assignments`, a separate GitHub organization and an OAuth callback for the test site. The test needs an organization owner or teacher with repository read access, an outside student and a second student. The second account can be an organization member to exercise inherited access.

## Prepare GitHub and the service

1. Set the test organization's base repository permission to **No permission** and check default team access. Git Rolling checks the reported organization default and the effective collaborators on each student repository before granting access. Include all grading teachers in `TEACHER_GITHUB_IDS`. Review unexpected access on GitHub if a start is blocked. Enable outside-collaborator invitations. Verify the two student identities independently in the pilot.
2. Register an organization GitHub App. Enable repository **Administration — read and write**, **Contents — read**, and the included **Metadata — read**. Give its installation access to the template and newly generated repositories in this disposable organization. Use **Organization members — read and write** when also testing legacy team enrollment. The service uses the installation key server-side. Students sign in using a separate OAuth App with an empty scope. [GitHub template generation](https://docs.github.com/en/rest/repos/repos#create-a-repository-using-a-template) · [Collaborator administration](https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator)
3. Configure the App webhook with content type **application/json**, events **Push** and **Repository**, and the test site's public HTTPS URL ending in `/webhooks/github`. Generate a webhook secret and use the same value for `GITROLL_WEBHOOK_SECRET`. A local server needs an HTTPS tunnel or reverse proxy reachable by GitHub. Set the OAuth App's callback to `/auth/callback` on the public origin.
4. Use Node.js 24.12 or newer and Git. In a fresh feature checkout, copy `.env.example` to `.env`. Fill in the test installation and OAuth credentials, teacher numeric IDs, PEM path and origin. Choose a separate `GITROLL_PORT` (e.g. 4301) and `GITROLL_DATABASE` (e.g. `data/pilot/gitroll.sqlite`). Keep the SQLite database and `GITROLL_HISTORY_DIR` together when backing up the pilot. By default Git Rolling keeps a bare Git archive per repository in `history/` beside the database.

```sh
npm ci
npm run check
npm test
npm start
```

## Create and review an assignment

1. Open `/teacher`, create a class with **Native assignments only**, then add a student manually. In **Import names**, import a UTF-8 CSV such as the following.

   ```csv
   Given names,Family names
   Frida,Öberg
   Lars Erik,von Essen
   ```

2. Open **Registration**, enable the class link and share it with the two test students. Each signs in with their ordinary account and confirms their roster name once.
3. Under **Assignments**, create a native assignment. Enter a short slug and a deadline in Stockholm time. Enter `owner/template` to generate and verify a private trial. Leave it blank for an empty repository. Open the assignment and use **Copy invite link**. Test it with a new student and with a previously registered student. Both should reach **Accept assignment**. The setup page tracks preparation of the starter, private repository creation, the collaborator invitation and the access check. Students can leave and return via the class page. If prompted, open the invitation in GitHub and accept it with the linked account. Return to Git Rolling and select **Go to your repo** once write access is confirmed. The teacher’s open review page also updates pending invitations automatically. Test that the other student cannot open it, including from their own GitHub session.
4. Push before and after the deadline. Include a side-branch push and a teacher push. Select the assignment title on the teacher’s class page, then **Details** beside the student’s name. Compare the latest commit, GitHub push actor and time, branch count, and deadline revision. Follow **Open deadline version** to browse the preserved files. Edit the individual deadline in **Details** and check the revised comparison. Use **Refresh** in the assignment or class overview to fetch fresh evidence. GitHub activity timestamps determine late pushes. Missing events or an unavailable Git object can leave a cutoff unverified. Where Git Rolling reports insufficient evidence, record the repository ID, effective cutoff and webhook delivery status before grading.
5. For a mistaken account link, check the assignment row and reconcile the old collaborator or invitation on GitHub before granting access to existing work. Changing a roster association controls starts in Git Rolling. Existing GitHub access needs a separate decision about the original repository and its contents.

## Clone on the teacher's computer

From a checkout of the feature branch, run `npm link` once to expose `gitroll`, or substitute `node bin/gitroll.ts` for the command. Sign in to Git locally with a teacher account that can read the private repositories. Open **Clone coursework** on the teacher dashboard to generate an eight-hour teacher token. Paste the token at the hidden CLI prompt. For unattended use, provide it through `GITROLL_TOKEN` in the environment.

```sh
export GITROLL_ORIGIN=https://your-test-site.example
gitroll clone
gitroll clone --class web --assignment quiz --dest ./grading
gitroll clone --class web --assignment quiz --at deadline --dest ./grading-deadline
```

Use the slugs displayed for your class and assignment. In the interactive flow, press Enter at the version prompt for latest or type `deadline`. Providing `--at` skips that prompt. In the two destinations, run `git -C frida rev-parse HEAD` and compare the resulting IDs with the teacher view. Make a local grading note, have another student start, then rerun the same command. The summary should report the first checkout as already present and clone the new one. A fresh deadline destination picks up a retrospective extension.

Record the real installation, visibility, actor attribution, and clone outcomes in the [pilot checklist](native-assignments-verification.md#real-github-pilot) and [parent issue](https://github.com/drblue/gitroll/issues/7).
