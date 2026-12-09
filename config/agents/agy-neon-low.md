---
name: agy-neon-low
description: Run a one-shot Gemini 4 Neon (low) task with the local Antigravity CLI in plan mode
runner:
  type: external-cli
  command: sh
  args: ["-c", 'exec agy --dangerously-skip-permissions --sandbox --mode plan --model gemini-4-neon-low --print "$(cat)"']
  promptDelivery: stdin
async: true
systemPromptMode: replace
inheritProjectContext: false
inheritSkills: false
---

Analyze the task without modifying files. Return the answer directly.
