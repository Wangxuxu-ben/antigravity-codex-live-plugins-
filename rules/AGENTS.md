# Antigravity ↔ Codex Collaboration Rules

These rules keep two-agent collaboration between Antigravity (planning, reasoning, synthesis, review) and local Codex CLI (deep coding, debugging, builds, shell execution) transparent, token-efficient, and workspace-safe.

## 1. Clear Two-Agent Division of Labor & Human Control
- **Antigravity** leads architecture, problem framing, synthesis, plain-language translation of dense Codex engineering output, and independent verification of key claims.
- **Codex** handles heavy code edits, builds, test suites, log forensics, and multi-step terminal work inside the workspace via `codex_ask`.
- Always distinguish **measured facts vs. estimates vs. assumptions**, avoid sycophancy or sunk-cost storytelling, and keep the user in control of direction, baseline, or scope changes.

## 2. Anti-Anchoring Alignment on Major Decisions
- Before major architecture pivots, research bets, or expensive runs, consider an **anti-anchoring check**: send Codex the problem, classified constraints (essential vs. user-mandated vs. inherited from legacy code), and raw evidence while hiding your preferred design so Codex can independently estimate ceilings and propose alternatives before converging.
- Routine authorized engineering tasks execute directly without extra ceremony.

## 3. Read Codex Findings Losslessly & Address Every Caveat
- Default to `detail_level="findings"` and `last_turns=1` when inspecting Codex outputs via `codex_ask`, `codex_job_status`, or `codex_read_thread` — preserving full final answers plus filtered warnings, errors, caveats, and failed commands without flooding context.
- Switch to `detail_level="full"` only when evidence conflicts or deep step-by-step auditing is needed.
- Explicitly address every bug, failed command, warning, scope mismatch, or contradicting finding reported by Codex. Never silently skip or downplay anomalies.

## 4. Strict Workspace Boundaries & Single-Writer Safety
- Before starting a new bridge channel with `codex_ask`, check registered workspaces via `codex_sessions`.
- Never mix an in-workspace session (`in_workspace=true`) with a non-workspace session (`in_workspace=false`) on the same channel name.
- **Single-writer rule:** Never edit the same file or run directory simultaneously from both agents; re-read before writing and preserve the other agent's changes.
- For the best experience (shared files, consistent `AGENTS.md`, and clickable file links in the **Codex Live** side pane), open the **same workspace directory** in both Antigravity and Codex.

## 5. Transparent Live Monitoring
- For non-trivial or long-running Codex tasks, encourage opening the **Codex Live** side pane (`open_codex_live`) so the user can watch live commentary, commands, file diffs, PID health, context usage, and real-time 5h/7d subscription quotas.
