# Routing table in the MCP instructions

Status: later · Area: backend, MCP, docs · Effort: S (half a day) · Added: 2026-12-10

## Goal

Every MCP client that connects learns, before its first call, which tool answers which kind of question and how to
keep answers small, without reading any other document.

## Why

MCP clients show the `instructions` field of the `initialize` result to the model. Today it is one sentence
(`McpProtocolCatalog`, "Start with search_operations, resolve_url, or investigate_operation_context."). Agents then
choose by tool descriptions alone and tend to decompile whole classes, or miss `grep_bytecode` and `find_callers`
for "where does this message come from". The question → tool table in
[AGENT-PLAYBOOK.md](../AGENT-PLAYBOOK.md) section 2 is the routing an agent needs.

## Approach

1. In `src/main/java/com/atlassian/labs/restbrowser/rest/McpProtocolCatalog.java`, replace the sysadmin instructions
   with about 10 short lines: one per question family (find endpoint, understand endpoint, read deployed code, trace a
   message, callers and implementations, plugin wiring, library versions), each naming its tool, followed by the
   token rules (`scope=method`, `maxLines`, `maxChars`) and the class-origin pitfall.
2. Keep the licensed-user version to the four catalog tools.
3. Point to `rab://llms-full.txt` for the rest.
4. Rewrite the tool descriptions in the "Use when …; not for …; returns …" form (playbook section 7).

## Risks and open questions

- Clients cap or truncate instructions differently; keep them under about 1,500 characters.

## Done when

- `mcp_pat_check.py` asserts that the instructions name the key tools for sysadmins and only catalog tools for
  licensed users.
- Unit tests for `McpProtocolCatalog` cover both roles.
