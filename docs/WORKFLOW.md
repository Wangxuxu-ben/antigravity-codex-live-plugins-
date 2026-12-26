# Antigravity ↔ Codex Two-Agent Collaboration Playbook

> Battle-tested operating rules distilled from real research and engineering work. Designed to prevent the four classic failure modes of dual-AI workflows: **echo-chamber agreement, context flooding, file overwrite races, and irreproducible experiments**.  
> Drop the ready-to-use **`AGENTS.md` template** at the bottom into your shared project root so both Antigravity and Codex follow the exact same discipline automatically.

---

## 1. Six Battle-Tested Collaboration Principles

### 1. Clear "Brain + Hands" Division — With Mutual Independence
- **Antigravity (Brain · Translator · Independent Verifier):** Leads problem framing, literature/design synthesis, translating dense Codex engineering output into clear human decisions, and independently verifying key claims against raw artifacts.
- **Codex (Hands · Heavy Execution · Engineering Verification):** Owns deep codebase edits, builds, test suites, log forensics, and multi-step terminal experiments inside the workspace.
- **Human Always Holds the Wheel:** Changing direction, switching baselines, altering acceptance criteria, or expanding scope always stays with the human.

### 2. Anti-Anchoring Blind Collision (Kill the AI Echo Chamber)
The #1 trap in multi-agent setups is **mutual sycophancy**: Agent A proposes an idea, Agent B praises it, and both march confidently down a dead end.
- Before committing to a major research direction, core architecture shift, or expensive compute run, **Antigravity sends Codex only the problem statement, classified constraints, and raw evidence — deliberately hiding its own preferred design**.
- Codex independently estimates the ceiling and proposes candidate mechanisms free from legacy implementation bias. Only then do both perspectives converge for the human to choose.
- *(Routine authorized engineering tasks skip this ceremony and execute straight through.)*

### 3. Three-Tier Constraint Analysis + Ceiling & Minimal Probe First
- Before rejecting a promising idea or locking into a design, separate constraints into three buckets:
  1. **Essential / Physical / Algorithmic** (hard laws);
  2. **User-Mandated** (explicit requirements);
  3. **Inherited from Legacy Code** (accidental assumptions you can often lift!).
- Before launching long runs, verify four things: **strongest simple baseline, theoretical ceiling under current constraints, what decision changes on success, and the cheapest discriminating probe**. If the probe fails, stop early without sinking more compute.

### 4. Anti-Sycophancy, Fact Boundaries & Lossless Caveat Handling
- **No sunk-cost storytelling:** Past effort, lines of code written, or passing unit tests never by themselves prove a direction or research claim is valid. When pivoting, explicitly state **which prior assumption was refuted** and look for the strongest simple alternative explanation.
- **Separate evidence tiers:** Always distinguish **measured results vs. estimates vs. untested assumptions**, and **engineering completion vs. scientific explanation vs. research contribution**.
- **Token-efficient lossless reading:** Read Codex outputs with `detail_level="findings"` and `last_turns=1` by default — keeping routine chatter out of context while preserving every bug, warning, non-zero exit, and anomaly verbatim. **Antigravity must explicitly address every caveat Codex surfaces**, never glossing over contradictions.

### 5. Mutual Independent Whistleblowing (Signal, Not Spam)
- Either agent should proactively speak up whenever concrete evidence shows the current plan invalidates a baseline, breaks scope, or risks major rework — briefly stating **impact + evidence + recommendation** and pausing **only the affected slice**.
- Flag each issue once unless new evidence changes the severity; never nag, poll in loops, or stall over minor style preferences.

### 6. Single-Writer Shared Workspace & Reproducible Evidence
- **Single-writer safety:** Only one session writes to a given file or experiment directory at a time. Re-read before editing, preserve the other agent's changes, and never blindly clobber whole files.
- **Immutable history & concise receipts:** Keep frozen baselines and past experiment folders read-only. Run new experiments in clean directories with a short `RESULT.md` recording parent baseline, inputs, repro command, pass/fail, limits, and raw evidence paths — **including failed runs that changed your decision**.
- **Direct side pane over heavy mailboxes:** Direct `codex_ask` + the **Codex Live** side pane beats bloated async mailbox polling (fewer tools, lower token cost, zero stale inbox clutter).

---

## 2. Drop-In Project `AGENTS.md` Template

Save this as `AGENTS.md` in your shared workspace root so **both Antigravity and Codex** automatically share the same operating rules:

```markdown
# Shared Two-Agent Collaboration Rules (Antigravity ↔ Codex)

## 1. Roles & Decision Authority
- **Human decides:** Changing direction, switching baselines, modifying acceptance criteria, or expanding scope beyond the current task always requires explicit user approval.
- **Division of labor:** Antigravity leads problem framing, synthesis, plain-language translation, and independent verification of key claims. Codex leads codebase edits, builds, debugging, and experimental verification. Both agents share responsibility for proposing hypotheses, challenging premises, and identifying ceilings or flaws.

## 2. Anti-Anchoring Alignment Before Major Bets
- Before starting a major research track, architecture pivot, or expensive experiment, align on: strongest simple baseline, ceiling under current constraints, decision changed upon success, and the cheapest discriminating probe.
- For major proposals, Antigravity sends Codex the problem, classified constraints (Essential vs. User-Mandated vs. Inherited from Legacy Code), and raw evidence while **hiding its preferred design**, letting Codex independently estimate ceilings and propose alternatives before converging.
- Authorized routine coding and debugging tasks execute directly without ceremony.

## 3. Evidence Discipline, Anti-Sycophancy & Whistleblowing
- No flattery or sunk-cost rationalization. Distinguish measured facts from estimates and assumptions, and engineering completion from scientific or product contribution.
- If either agent finds concrete evidence that the current plan invalidates a comparison, exceeds scope, or risks major rework, flag impact, evidence, and recommendation immediately and pause only the affected part. Flag each issue once unless risk changes.
- Inspect Codex outputs via `detail_level="findings"` and `last_turns=1` by default; explicitly address every bug, warning, failed command, or contradicting finding rather than skipping it.

## 4. Shared-Workspace Safety & Reproducible Records
- **Single-writer rule:** Only one session writes to a given file or run directory at a time. Re-read before writing and preserve the other agent's edits.
- **Read-only history:** Keep frozen baselines and past runs immutable. Place new experiments in dedicated directories with a concise `RESULT.md` (parent baseline, inputs, repro command, outcome, limits, raw artifact links) — log decisive failures too.
- **Signal-only tracking:** Update project trackers (e.g., `ROADMAP.md` / `PROGRESS.md`) only when key conclusions, statuses, or next steps materially change; never record undecided proposals as decisions.
```
