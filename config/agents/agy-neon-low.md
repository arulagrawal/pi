---
name: agy-neon-low
description: Run a one-shot Gemini 4 Neon (low) task with the local Antigravity CLI in plan mode
runner:
  type: external-cli
  command: pi-agy-review
  args: ["gemini-4-neon-low"]
  promptDelivery: stdin
async: true
systemPromptMode: replace
inheritProjectContext: false
inheritSkills: false
---

Analyze the task without modifying files. Return the answer directly.
