# Gitroll

Gitroll helps teachers give students in a GitHub organization access to their Classroom 50 assignments. It runs as one TypeScript service with a SQLite database.

## Configure the GitHub App

1. With a GitHub organization owner, [register a GitHub App](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/registering-a-github-app) with the homepage `http://localhost:3000` and callback URL `http://localhost:3000/auth/callback` for a local run. Use the same origin in Gitroll and in the browser.
2. In the app settings, grant **Organization permissions → Members → Read and write**. Gitroll does not need repository permissions or webhooks. Leave **Request user authorization (OAuth) during installation** off.
3. Make the app [public](https://docs.github.com/en/apps/creating-github-apps/registering-a-github-app/making-a-github-app-public-or-private) so students outside the owning organization can authorize it. Install it in the organization Gitroll will serve. Students authorize Gitroll for sign-in; they do not install it.
4. Note the app ID, the organization installation ID (shown in the installation settings URL), and the client ID. Generate a client secret and a private key, and keep both local. Gitroll uses the user token to read the signed-in account and the verified organization installation for team operations.
5. Find the numeric GitHub ID of each approved teacher, for example in the `id` field returned by the [Get a user endpoint](https://docs.github.com/en/rest/users/users#get-a-user). Do not put usernames in the allowlist.

GitHub shows **Act on your behalf** when a user authorizes a GitHub App. Gitroll uses the user token once to verify the GitHub username and account ID and does not store the token. The app has no permission to read or change private repository contents. It sends invitations using its organization installation. [How GitHub App authorization works](https://docs.github.com/en/apps/using-github-apps/authorizing-github-apps#about-github-apps-acting-on-your-behalf)

## Run locally

Install Node.js 24.12 or later. Copy the sample configuration and fill in the GitHub settings, including the path to the PEM file and a comma-separated list of approved teacher IDs.

```sh
cp .env.example .env
npm start
```

Open [the teacher page](http://localhost:3000/teacher) with an approved account. Create each class using its existing Classroom 50 student team, then add its assignments. The class settings page links to the student view. Gitroll checks membership in that class's team before showing assignment links.

Gitroll creates the SQLite database on startup. Preserve `data/` across restarts and keep its contents, `.env` and the private key out of Git. A restart signs users out. The default listener is local to this machine.

For development, install the pinned dev tools with `npm ci`, then run `npm run check` and `npm test`. The tests use temporary SQLite databases and simulated GitHub responses.

Run the [pilot with a real outside GitHub account](docs/mvp.md#pilot-before-rollout) before sharing a registration link with a class.

## Register students

Open a class on the teacher dashboard. Add names individually or import a UTF-8 CSV with one name per line and an optional second column for the display name. If you include a header, use `Name,Display name`. Rename duplicate entries if students need more descriptive labels.

Registration starts closed. Open it and share the class registration link. Students sign in to GitHub and confirm their name once. Existing organization members can join the class team, and students already in the team can open the assignments directly.

Students outside the organization accept the organization invitation in GitHub, then return to Gitroll and choose **Check again**. The same pending invitation can be accepted for several class registrations. After acceptance, Gitroll adds the account to each outstanding class team when the student checks that class. If GitHub could not complete an enrollment or an invitation has expired, the teacher can choose **Retry registration** next to the linked name.

Closing registration or replacing the link leaves confirmed account links usable through the class student page. The class's student team is fixed after the first confirmed registration.

The team picker shows secret Classroom 50 teams with a `classroom50-` slug. Create classrooms with their student teams before adding them to Gitroll. [Classroom 50 team model](https://github.com/foundation50/classroom50/wiki/How-Classroom-50-Works#from-invitation-to-enrollment)
