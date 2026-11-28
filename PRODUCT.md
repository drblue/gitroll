# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

Programming teachers use Git Rolling to prepare coursework and review a whole class. During grading they move between the class roster, GitHub and local working copies. They recognise students by name even when they do not recognise their GitHub usernames.

Students use their ordinary GitHub accounts. Some are creating their first coursework repository. Others already have access to private personal or work repositories and need to understand what signing in will allow.

## Product Purpose

Give a teacher one class link to share and one place to find every student's work. A student should be able to start an assignment without choosing repository visibility or giving a coursework tool access to private repositories on their account. A teacher should be able to clone the whole assignment without collecting repository URLs.

The published Git Invited service handles class registration and directs students to Classroom 50. Git Rolling is the agreed direction for the next new assignment. The teacher's organization will own the private repositories and its GitHub App will create them and grant each student write access. Existing Classroom 50 assignments can finish through their original flow. [Current workflow](README.md) · [Native assignment requirements](docs/native-assignments.md)

## Operating Context

- **Prepare a class.** The teacher adds students manually or imports a CSV with separate given and family names. Students follow one shared link, sign in to GitHub and choose their name once per class. The teacher can correct a mistaken account link.
- **Start coursework.** The teacher chooses an empty repository or a template. Git Rolling verifies the template by creating a private trial repository. The first acceptance fixes the starter revision for everyone. Students may start late and continue pushing after the deadline.
- **Review an assignment.** The teacher scans roster names, opens a repository, or checks who pushed to which branch and when. The current default branch and its verified version at the student's effective deadline answer different grading questions. A teacher can grant an individual extension retrospectively.
- **Grade locally.** The teacher uses `gitroll clone` interactively or with flags. Latest is the default. Deadline clones go into a separate destination. Folder names come from the class roster. Repeating a run picks up missing repositories and preserves grading notes and existing folder names.

## Brand Commitments

Use **Git Rolling** as the product name in the new version and **`gitroll`** as the CLI command. Use English in both teacher and student interfaces. **Git Invited** is the name users encounter in the published version.

## Product Principles

1. **Make permissions understandable at the point of sign-in.** Explain in plain English what the student's sign-in shares and who creates the coursework repository. The organization installation and the student's identity serve different purposes.
2. **Use the roster as the teacher's reference.** Lead with the student's name. Show the linked GitHub account wherever it helps the teacher check identity or attribute an action.
3. **Make grading evidence inspectable.** A commit timestamp, a GitHub push time and the identity of the pusher can tell different stories. Show the teacher the relevant evidence and identify a deadline version that could not be verified. The grading decision belongs to the teacher.
4. **Support returning to unfinished work.** Opening an accepted assignment should lead back to the same repository. Rerunning a clone after another student starts should preserve the teacher's earlier work.

## Evidence on Hand

The teacher reported that at least five students had created separate GitHub accounts because of the repository access requested by Classroom 50. Earlier, collecting links to student-owned repositories took manual work and some beginners inadvertently made their repositories public. These observations motivate private provisioning and narrow student sign-in.

The project glossary defines an acceptance, starter revision and effective deadline. The pilot plan describes how to verify privacy, deadline evidence and cloning with real accounts. [Glossary](GLOSSARY.md) · [Pilot plan](docs/native-assignments-verification.md)
