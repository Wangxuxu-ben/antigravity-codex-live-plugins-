# Antigravity ↔ Codex Collaboration Rules

These rules keep two-agent collaboration between Antigravity (planning, reasoning, synthesis, review) and local Codex CLI (deep coding, debugging, builds, shell execution) transparent, token-efficient, and workspace-safe.

## 1. Clear Two-Agent Division of Labor
- **Antigravity** leads architecture, task decomposition, synthesis, plain-language explanation of dense Codex engineering output, and independent verification of key claims.
- **Codex** handles heavy code edits, builds, test suites, log forensics, and multi-step terminal work inside the workspace via `codex_ask`.
- Always distinguish verified facts from estimates, and keep the user in control of major direction changes.

## 2. Read Codex Findings Losslessly Without Flooding Context
- When inspecting Codex outputs via `codex_ask`, `codex_job_status`, or `codex_read_thread`, default to `detail_level="findings"` and `last_turns=1`: read the full verbatim final answer plus filtered warnings, errors, caveats, and failed commands without dumping routine progress logs into context.
- Switch to `detail_level="full"` only when evidence conflicts or deep step-by-step auditing is needed.

## 3. Address Every Caveat and Anomaly Explicitly
- Whenever Codex reports a bug, failed command, warning, scope mismatch, untested assumption, or evidence contradicting the current plan, address each point explicitly in your response to the user (confirming verification, how the plan adjusts, what follow-up test is needed, or why you disagree). Never silently skip or downplay findings.

## 4. Strict Workspace Boundaries & Same-Workspace Best Practice
- Before starting a new bridge channel with `codex_ask`, check registered workspaces via `codex_sessions`.
- Never mix an in-workspace session (`in_workspace=true`) with a non-workspace session (`in_workspace=false`) on the same channel name.
- For the best experience (shared files, consistent `AGENTS.md`, and clickable file links in the **Codex Live** side pane), open the **same workspace directory** in both Antigravity and Codex.
- Users can configure workspaces either by opening them in Codex Desktop or by adding paths to `workspaces.json` / `CODEX_BRIDGE_WORKSPACES`.

## 5. Transparent Live Monitoring
- For non-trivial or long-running Codex tasks, encourage opening the **Codex Live** side pane (`open_codex_live`) so the user can watch live commentary, commands, file diffs, PID health, context usage, and 5h/7d subscription quotas in real time.
