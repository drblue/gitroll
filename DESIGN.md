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

<!-- impeccable:design-map -->
The student's roster name leads each row. Keep the GitHub account secondary, write out each status beside its dot and group student-specific actions with their row. Show the clone folder in the roster row. On an assignment, open one Details dialog for the student’s work and individual deadline. Allow dismissal by clicking the backdrop, pressing Escape or cancelling. Confirm only when field values differ from their saved values. Teacher and student views follow the device’s light or dark appearance.

[Full design system](.impeccable/design-full.md) · [Interactive assignment review example](docs/assignment-review-preview.html)

## Deadline comparison

Compare full Git IDs. Matching revisions share one hash labelled **Current and at deadline**. When they differ, highlight the current revision and label it **Changed since deadline**. Keep the push actor, branch and time separate from the revision comparison. [Full comparison rules and unresolved states](.impeccable/design-full.md#deadline-comparison)
