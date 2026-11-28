# Course registration

Git Invited connects students on a class roster to their GitHub accounts and helps them get access to their Classroom 50 assignments.

## Language

**Class**:
A group of students with a shared roster and a GitHub student team. A class can have multiple Classroom 50 assignments.

**Roster entry**:
A student’s place on a class roster, shown by name and available for registration until a GitHub account is linked to it.

**Registration link**:
The shared link a teacher gives students to open self-registration for a class.

**Account link**:
The association between one roster entry and one GitHub account within a class. The same association applies to every assignment in the class.

**Organization invitation**:
A GitHub invitation for an account to join the organization, with the class’s student team included when applicable. The account holder must accept it on GitHub.

**Student team**:
The Classroom 50 GitHub team whose members are enrolled in the class.

**Class membership**:
An active membership in the class's student team. A student can be a class member without an account link on Git Invited's roster.

**Access revocation**:
A teacher's decision to withdraw an account's access through the student team of a specific class. The teacher must explicitly restore access before the account can rejoin through Git Invited.

**Assignment**:
An individual piece of coursework in Classroom 50 associated with a class.

**Assignment link**:
The Classroom 50 link students use to accept an assignment.

**Student repository**:
The private GitHub repository Classroom 50 creates from the assignment template after a student accepts the assignment.

## Native assignments

The definitions above describe the Classroom 50 workflow. The following terms apply to the planned native workflow in the same class context. [Native assignments PRD](docs/native-assignments.md)

**Native assignment**

Coursework that Gitroll provisions directly in the configured GitHub organization. A confirmed, active roster account link establishes eligibility for that class's native assignments.

**Acceptance**

The student's decision to start an assignment. Gitroll records it independently of whether the student has accepted GitHub's invitation to the private repository.

**Starter revision**

The version of the template captured when the first student accepts. Its files supply the initial contents of every student repository for that assignment.

**Effective deadline**

The individual extension when one has been granted, otherwise the assignment deadline.

**Deadline version**

The verified state of the student's default branch at the effective deadline, preserved for the teacher to open or clone.
