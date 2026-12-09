---
name: agy-hydrogen-medium
description: Run a one-shot Gemini 4 Hydrogen (medium) task with the local Antigravity CLI in plan mode
runner:
  type: external-cli
  command: sh
  args: ["-c", 'exec agy --dangerously-skip-permissions --sandbox --mode plan --model gemini-4-hydrogen-medium --print "$(cat)"']
  promptDelivery: stdin
async: true
systemPromptMode: replace
inheritProjectContext: false
inheritSkills: false
---

Analyze the task without modifying files. Return the answer directly.
