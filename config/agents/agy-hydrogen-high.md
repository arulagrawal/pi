---
name: agy-hydrogen-high
description: Run a one-shot Gemini 4 Hydrogen (high) task with the local Antigravity CLI in plan mode
runner:
  type: external-cli
  command: pi-agy-review
  args: ["gemini-4-hydrogen-high"]
  promptDelivery: stdin
async: true
systemPromptMode: replace
inheritProjectContext: false
inheritSkills: false
---

Analyze the task without modifying files. Return the answer directly.
