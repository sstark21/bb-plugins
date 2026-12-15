---
name: ask-owner
description: "Owner decisions (plugin ask-owner, tool ask_owner, `bb decisions`): agents' questions to the human from every thread, answered in one place. Use when a child thread reports it waits on an owner decision, when a `[bb decisions]` message arrives, when you have no ask_owner tool but need the owner to decide, or when the user asks what waits for their decision (RU: какие решения ждут меня, спроси владельца, ответ владельца)."
---

A question to the owner goes through the `ask_owner` tool (the rule about it arrives with the tool). It shows as a card in the thread and on the Decisions page, and the owner gets a push. Only the owner answers, in one of those two places. The answer reaches the asking agent as the tool result.

## You are the parent and a child thread waits on a decision

The child's question is already on the Decisions page and the push is sent. Leave the answer to the owner and carry on with other threads; the child resumes by itself. One exception: a question about a fact you know for certain (a path, a PR number, a choice the user already made). Close it with `bb decisions withdraw <id> --reason "<the fact>"`; the child receives the reason and continues.

## You have no ask_owner tool

Ask with `bb decisions ask --question "…" --option "…" --option "…" --recommend N --why "…"`, then end your turn. The answer arrives as a message starting with `[bb decisions]`; continue from it.

## Commands

- `bb decisions list [--all]`: open questions; `--all` adds recent answered and withdrawn ones.
- `bb decisions withdraw <id> --reason TEXT`: take back your own or your child's question once the answer is no longer needed. It is neither an answer nor an approval.
- The push on a new question is a setting: `bb plugin config ask-owner set push off`.
