---
name: Git Rolling
description: Teacher workspaces and student registration for GitHub coursework.
colors:
  canvas: "#f6f4ef"
  surface: "#fffefa"
  surface-tint: "#fff3e8"
  ink: "#221f1a"
  muted: "#615b52"
  line: "#dfd8cd"
  control-line: "#aaa092"
  accent: "#a63b1f"
  accent-hover: "#832b16"
  on-accent: "#fffdfa"
  positive: "#225944"
  positive-bg: "#e5f3e9"
  warning: "#764811"
  warning-bg: "#fff0d4"
  danger: "#a33829"
  danger-bg: "#ffebe6"
  neutral-bg: "#eeebe4"
  focus: "#a63b1f"
  header: "#28251f"
  header-ink: "#fff9f1"
  canvas-dark: "#1c1c19"
  surface-dark: "#252521"
  surface-tint-dark: "#3c3028"
  ink-dark: "#fff4e8"
  muted-dark: "#c9bbab"
  line-dark: "#44433b"
  control-line-dark: "#8c7b68"
  accent-dark: "#ffab82"
  accent-hover-dark: "#ffc19f"
  on-accent-dark: "#321710"
  positive-dark: "#b1e4c8"
  positive-bg-dark: "#243d31"
  warning-dark: "#ffda91"
  warning-bg-dark: "#45361f"
  danger-dark: "#ffb8a6"
  danger-bg-dark: "#4b2c25"
  neutral-bg-dark: "#38322a"
  focus-dark: "#ffab82"
typography:
  page-title:
    fontSize: "clamp(1.85rem, 3.8vw, 3rem)"
    fontWeight: 670
    lineHeight: 1.17
    letterSpacing: "-.04em"
  section-title:
    fontSize: "clamp(1.12rem, 3vw, 1.35rem)"
    fontWeight: 710
    lineHeight: 1.17
    letterSpacing: "-.035em"
  body:
    fontFamily: "system-ui, -apple-system, sans-serif"
    fontSize: "100%"
    lineHeight: 1.55
  status:
    fontSize: ".77rem"
    fontWeight: 680
    lineHeight: 1.35
rounded:
  panel: ".8rem"
  button: ".45rem"
  input: ".4rem"
  status: ".3rem"
spacing:
  actions: ".75rem"
  stack: ".9rem"
  panels: "1rem"
components:
  button-primary:
    backgroundColor: "{colors.accent}"
    textColor: "{colors.on-accent}"
    rounded: "{rounded.button}"
    padding: ".55rem .85rem"
  button-secondary:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.button}"
    padding: ".55rem .85rem"
  input:
    backgroundColor: "{colors.surface}"
    textColor: "{colors.ink}"
    rounded: "{rounded.input}"
    padding: ".5rem .65rem"
  section-nav-active:
    textColor: "{colors.accent}"
  status-success:
    backgroundColor: "{colors.positive-bg}"
    textColor: "{colors.positive}"
    rounded: "{rounded.status}"
    typography: "{typography.status}"
    padding: ".24em .58em"
  panel:
    backgroundColor: "{colors.surface}"
    rounded: "{rounded.panel}"
    padding: "clamp(.9rem, 2.4vw, 1.45rem)"
  roster-row:
    padding: ".65rem .55rem"
---

# Git Rolling design system

## Overview

**Creative North Star: "The class roster"**

The class roster is the teacher’s reference. Names sit on a shared left edge, with GitHub identities and registration states alongside them. Student pages use a single column to present the current step and its consequence.

**Key characteristics**

- A dark brand bar carries the product mark and session controls.
- Ruled rows keep roster entries aligned as names wrap.
- Written states and a colored dot make registration progress easy to scan.

## Colors

Terracotta marks primary actions, links, focus and the current class section. The light scheme uses warm paper surfaces and dark ink. The system dark scheme pairs charcoal surfaces with cream text and a lighter peach accent. The header retains its dark fill in both schemes. Use the muted foreground for account names and counts. Pair status text with its matching neutral, green, amber or red background.

Teacher and student views follow `prefers-color-scheme` on first paint and while open. Use the shared light and dark color tokens for native controls, surfaces, text and state highlights.

## Typography

Page titles and section headings inherit the body family. Use the larger page title for the class name and the smaller section title for the task. Roster names carry more weight than account handles. Counts use tabular numerals so digits line up.

**The roster name rule.** Lead each roster entry with the student’s name. Keep the GitHub account visually secondary.

## Layout

Center the teacher workspace within an 80rem shell. At 60rem and wider, class navigation occupies a 10–12rem rail beside the active panel. Below that breakpoint, section names form a wrapping strip above the panel. Overview columns stack at 53rem and below. Student pages use a centered column up to 36rem wide.

At 40rem and below, place a linked account beneath its roster name, omit the empty account placeholder and keep the state and disclosure chevron on the right. The roster filter and student action buttons span the available width.

## Elevation & Depth

A thin border separates each panel from the canvas. Horizontal rules divide neighboring records. Selection and expanded roster rows use tinted fills. Assignment dialogs add a dark translucent backdrop. Resting panels have no shadow.

## Shapes

Panel corners are softer than button and field corners. Status labels have compact, slightly rounded corners and a circular dot. Disclosure chevrons rotate when their rows open.

## Components

- **Buttons and fields.** Give controls a minimum height of 2.75rem. Use a solid accent for the primary action and an outlined surface for secondary actions. Keyboard focus gets a two-pixel outline with a three-pixel offset. Buttons shift down one pixel when pressed.
- **Section navigation.** Pair icon and label in the desktop rail. Its current section has an accent label on a tinted fill. The compact strip uses text and an accent underline.
- **Roster rows.** Align the name, GitHub account, registration state and chevron with their column headers. Each row opens in place to reveal its account details and available actions.
- **Class assignments.** Place New assignment in the section header. List the assignment title, accepted repository count, number in progress, deadline and View link. On the assignment page show the starter, edit action and Copy invite link. Keep the class registration link under Registration.
- **Student work.** Show the name, GitHub account, status and available actions in the row. Use one Details dialog per student for reviewing evidence and changing the deadline. Keep editing forms out of disclosures within disclosures.
- **Student panels.** Use one heading and a short instruction. Keep the sign-in permissions note below the action, separated by a rule.

### Deadline comparison

In each student's review details, compare the full Git IDs of the current default-branch revision and the verified revision at that student's effective deadline. Abbreviate IDs only for display. Use enough characters to distinguish the revisions.

| Comparison | Display |
| --- | --- |
| Same revision | Show one hash under **Current and at deadline**. Keep the current repository and the preserved deadline version accessible. |
| Different revisions | Show the deadline hash on its normal surface. Highlight the current hash with the theme's `--warning-bg` and `--warning` tokens and the label **Changed since deadline**. |
| No comparable deadline revision | Show the applicable state, such as a future deadline, an empty repo, no repo at the cutoff or unverified history. Omit the comparison highlight. With no deadline, show the current version only. |

Push activity has its own actor, branch and time. A late push to a side branch can coexist with **Current and at deadline**. A changed revision alone does not identify who pushed it. [Assignment review example](../docs/assignment-review-preview.html)

## Do's and Don'ts

- Do keep a status label visible beside its colored dot.
- Do place actions for a single student in that student’s row.
- Don't substitute a GitHub username for a known roster name.
- Don't rely on the desktop column headers to explain a status on a phone.
