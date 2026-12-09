---
name: agy-neon-medium
description: Run a one-shot Gemini 4 Neon (medium) task with the local Antigravity CLI in plan mode
runner:
  type: external-cli
  command: pi-agy-review
  args: ["gemini-4-neon-medium"]
  promptDelivery: stdin
async: true
systemPromptMode: replace
inheritProjectContext: false
inheritSkills: false
---

Analyze the task without modifying files. Return the answer directly.
