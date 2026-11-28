# 0002. Provision native assignments through the organization

**Status.** Accepted product direction for native assignments. The verification plan records the integration work still to prove.

## Context

The original registration decision ties class access to a Classroom 50 student team. The service stores a required team on each class and a URL on each assignment. The existing sign-in already rejects OAuth tokens with scopes. Native assignments need a durable connection between a roster entry, an assignment and an organization-owned repository. [Previous registration decision](0001-register-once-per-class.md) · [Product requirements](../native-assignments.md)

## Class access and repository ownership

Preserve one registration per class and the numeric GitHub account ID. For a native assignment, require a confirmed roster account link and check class revocation. Team membership alone may open legacy assignments under ADR 0001. Classes offering only native assignments can omit a student team. Model existing URL assignments explicitly as legacy during migration. Preserve their links and access checks, including in a class that offers both kinds.

Keep student sign-in separate from the organization installation. Set privacy explicitly on every trial, starter copy and student repository. Grant the student direct write access only to their own assignment repository. Verify effective access in the target organization, including base permissions, teams and outside-collaborator policy. For example, a private repository may still be readable by all organization members through a base permission. A class-list edit or a corrected account link must not silently grant access to someone else's existing work. Surface any repository-level access requiring teacher reconciliation.

The installation needs repository permissions for generation, collaborator administration and reading coursework activity. Configure against the operations actually chosen. The currently documented Members-only setup serves the legacy path. Pilot with a restricted installation in a test organization before requesting new production permissions. [Create an organization repository](https://docs.github.com/en/rest/repos/repos#create-an-organization-repository) · [Grant repository access](https://docs.github.com/en/rest/collaborators/collaborators#add-a-repository-collaborator) · [Repository roles](https://docs.github.com/en/organizations/managing-user-access-to-your-organizations-repositories/managing-repository-roles/repository-roles-for-an-organization)

## Freeze the starter once

Separate the disposable creation-time trial from the durable starter captured at first acceptance. GitHub's template generation endpoint takes a repository name and an all-branches flag. It exposes no revision parameter or dry run. Repeatedly generating from a mutable upstream would give different students different starting files. Use the template's default-branch tree for the starter. [Template generation API](https://docs.github.com/en/rest/repos/repos#create-a-repository-using-a-template) · [Generated repository history](https://docs.github.com/en/repositories/creating-and-managing-repositories/creating-a-repository-from-a-template)

One proposed implementation materializes a private, immutable starter from the selected revision, verifies the tree against that revision and seeds student repositories from it with one initial commit. Record each generated starter commit for the metrics baseline. Verify executable bits, nested files and dotfiles in the pilot. Reject a changed or unverifiable source before releasing a repository to a student. A truly empty assignment skips generation and creates an uninitialized private repository.

Use a durable first-acceptance reservation so parallel requests converge on one slug and starter. A failed attempt is recoverable, and the teacher can correct a draft while there are no completed acceptances or in-flight reservations. Record repository ID and provisioning progress before inviting the student. Recover an interrupted create or invite by reconciling ownership, privacy and assignment identity. A matching repository name alone never authorizes adoption or deletion. Only clean up a verified service-created trial. Keep cleanup failures visible for retry.

## Preserve evidence for a moving deadline

Store the assignment deadline, per-student override and timestamped repository activity with stable repository and actor identities, ref, before/after revisions and GitHub event time. Record the default branch and its changes over time. Reconcile webhook deliveries and gaps against repository activity with pagination and deduplication. Initialization, branch deletion and a teacher's pushes are distinguishable from a student's push. Classify late activity for the effective deadline at read or recomputation time. Author and committer timestamps can differ from the time GitHub received a push. [GitHub repository activity](https://docs.github.com/en/rest/repos/repos#list-repository-activities) · [List branches](https://docs.github.com/en/rest/branches/branches#list-branches)

Preserve the reachable Git objects for relevant default-branch tips, including tips needed if the teacher grants a retrospective extension. A SHA stored in SQLite identifies a revision but does not preserve its contents. One implementation option uses teacher-controlled Git storage with retained refs and authorized browsing and cloning. Keep retention refs outside the student's branch namespace. Select the last verified branch state at or before the exact cutoff, including merges, force-pushes and default-branch switches. Reconcile missed events after downtime. Show an unknown state if the evidence or objects are incomplete. Do not substitute the next visible commit. [Git references](https://git-scm.com/book/en/v2/Git-Internals-Git-References)

## Local clone identity

Use stable repository IDs to associate a working directory with the student's assignment. A proposed local manifest records assignment identity, mode, repository ID and chosen folder after successful clone. Reconcile interrupted clones and unexpected directories before retrying. Never use a newly derived folder name as evidence that an existing clone disappeared. A fresh directory reflects current names and deadlines. A repeat run intentionally leaves an existing checkout in place even after a new push or retrospective extension.

## Deployment boundary

Develop and pilot against an isolated database, GitHub App installation and repositories. Validate migration using a copy of the previous schema with legacy classes, account links and assignments. Preserve the current production instructions until the new flow has been implemented, piloted and selected for release. [Acceptance and pilot plan](../native-assignments-verification.md)
