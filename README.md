# Git Rolling

For native assignments on this feature branch, follow the [isolated pilot setup](docs/native-assignments-pilot.md). It covers the GitHub App, private repositories, grading and the teacher CLI.

## Published Classroom 50 workflow

Git Invited helps teachers give students in a GitHub organization access to their Classroom 50 assignments. It runs as one TypeScript service with a SQLite database.

## Configure the legacy GitHub App

1. As a GitHub organization owner, [register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) for sending invitations and managing student team membership.
2. Grant **Organization permissions → Members → Read and write**. Leave repository permissions, webhooks, and **Request user authorization (OAuth) during installation** off. This app can be private when the organization owns it.
3. Install it in the organization Git Invited will serve. Set `GITHUB_APP_ID` and `GITHUB_INSTALLATION_ID` from the app and installation settings. Generate a private key and set `GITHUB_PRIVATE_KEY_PATH` to the local PEM file.
4. Set `TEACHER_GITHUB_IDS` to the numeric GitHub IDs of approved teachers. Find the ID in the [Get a user endpoint](https://docs.github.com/en/rest/users/users#get-a-user).

## Configure GitHub sign-in

[Register a separate GitHub OAuth App](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/creating-an-oauth-app) dedicated to Git Invited sign-in. Set its homepage to the Git Invited origin and its authorization callback to that origin followed by `/auth/callback`, for example `http://localhost:3000/auth/callback` for a local run. Put its client ID and secret in `GITHUB_OAUTH_CLIENT_ID` and `GITHUB_OAUTH_CLIENT_SECRET`.

Git Invited requests no OAuth scopes and accepts only an OAuth App token with no scopes. It uses the token once to read the signed-in account's public identity and does not store it. The separate GitHub App installation handles invitations. [GitHub OAuth scopes](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)

## Run locally

Install Node.js 24.12 or later. Copy the sample configuration and fill in the GitHub settings, including the path to the PEM file and a comma-separated list of approved teacher IDs.

```sh
cp .env.example .env
npm start
```

Open [the teacher page](http://localhost:3000/teacher) with an approved account. Create each class using its existing Classroom 50 student team, then add its assignments. The class settings page links to the student view. Git Invited checks membership in that class's team before showing assignment links.

Git Invited creates the SQLite database on startup. Preserve `data/` across restarts and keep its contents, `.env` and the private key out of Git. A restart signs users out. The default listener is local to this machine.

For development, install the pinned dev tools with `npm ci`, then run `npm run check` and `npm test`. The tests use temporary SQLite databases and simulated GitHub responses.

Run the [pilot with a real outside GitHub account](docs/mvp.md#pilot-before-rollout) before sharing a registration link with a class.

## Deploy with Docker Compose

Prepare `.env` with the production HTTPS origin and GitHub credentials. Store the GitHub App private key at `.secrets/github-app.pem` and create the `data/` directory next to `compose.yaml`. The container runs as UID 1000, which needs write access to `data/` and read access to the PEM file.

Run `docker compose up -d --build`. The service listens on the host's loopback interface at port 4396 by default. Set `GIT_INVITED_HOST_PORT` in `.env` to use another port, and point the HTTPS reverse proxy there. Configure the GitHub OAuth App callback as `/auth/callback` on the public origin.

The host database lives at `data/git-invited.sqlite`. To migrate an existing database, use SQLite's `.backup` command and place the copy at that path before starting the service. Before updates, back up the database and use `docker compose up -d --build` from the same directory. Recreating the container preserves the mounted database. A restart signs users out.

## Run Git Rolling alongside Git Invited

Use a separate checkout of the native assignments release on the Docker host. Copy `.env.example` to `.env.production` in that checkout and supply the production GitHub organization, installation and OAuth credentials, teacher IDs and webhook secret. Keep the installation key at `.secrets/git-rolling.pem`. Create `data/git-rolling/` with write access for UID 1000 and give that UID read access to the key. Leave `GITROLL_HISTORY_DIR` empty to keep repository history alongside the database.

```sh
docker compose --env-file .env.production -f compose.git-rolling.yaml up -d --build
```

Route HTTPS for `git-roll.legendarycode.se` to `127.0.0.1:4397` on the Docker host. Configure the Git Rolling OAuth App callback as `https://git-roll.legendarycode.se/auth/callback` and the GitHub App webhook as `https://git-roll.legendarycode.se/webhooks/github`. The [pilot guide](docs/native-assignments-pilot.md) lists the required permissions and webhook events. Sign in at `https://git-roll.legendarycode.se/teacher` to verify the deployment.

## Register students

Open a class on the teacher dashboard. Add names individually or import a UTF-8 CSV with one name per line and an optional second column for the display name. If you include a header, use `Name,Display name`. Rename duplicate entries if students need more descriptive labels.

Open a roster row with **Manage** to enter a GitHub username and choose **Link GitHub account**. If the account still needs access, the student can finish registration after signing in or the teacher can choose **Complete registration**. Use **Remove GitHub link** to free a name for correction. Use **Revoke access** when the account should also lose access through the class team.

Registration starts closed. Open it and share the class registration link. Students sign in to GitHub and confirm their name once. Existing organization members can join the class team, and students already in the team can open the assignments directly.

Students outside the organization accept the organization invitation in GitHub, then return to Git Invited and choose **Check again**. The same pending invitation can be accepted for several class registrations. After acceptance, Git Invited adds the account to each outstanding class team when the student checks that class. If GitHub could not complete an enrollment or an invitation has expired, the teacher can choose **Retry registration** next to the linked name.

Closing registration or replacing the link leaves confirmed account links usable through the class student page. The class's student team is fixed after the first confirmed registration.

The team picker shows secret Classroom 50 teams with a `classroom50-` slug. Create classrooms with their student teams before adding them to Git Invited. [Classroom 50 team model](https://github.com/foundation50/classroom50/wiki/How-Classroom-50-Works#from-invitation-to-enrollment)

## Planned native assignments

The [native assignments PRD](docs/native-assignments.md) describes the next workflow for private student repositories, deadline review and bulk cloning. Its [pilot plan](docs/native-assignments-verification.md) defines the checks before rollout.
