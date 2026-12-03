# Project Sakar — Parallel Execution Playbook (Builder + Adversarial Prompts)

**Lead Architect Spec** | **Target Workspace:** `/Users/billyribeiro/sakae` | **Live Colab Rule:** DO NOT touch, stop, exec on, or interfere with `fa-a100_hm` or `/tmp/colab_hunt_A100_hm.json`.

## Workspace Ownership Map (Zero Merge Conflicts)

Run all 5 Builder sessions **in parallel** — each owns a strictly disjoint directory under `/Users/billyribeiro/sakae/`:

| Stream   | Owner Directory                          | Scope                                                                                                                                                                           |
| :------- | :--------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **WS-1** | `/Users/billyribeiro/sakae/trainer/`     | Hardened QLoRA + DivPO trainer (GDN `cu_seqlens` packing fix, `fp32` LoRA master weights, PLE/indexer parity, full stratified evals, resumable ckpts, 2-step max-len preflight) |
| **WS-2** | `/Users/billyribeiro/sakae/ops/`         | Zero-failure Colab orchestration (`flock` guard, detached `setsid` runner, read-only log/metric polling, async GCS/HF checkpoint sync, NF4 artifact cache, `--resume` recovery) |
| **WS-3** | `/Users/billyribeiro/sakae/data_audit/`  | Execution-verified SFT + seeded-bug audit data pipeline (Svelte 5, SvelteKit 3, TS, Rust, Vite+, Valibot, CSS/SEO, exact `<tool_call>` rendering)                               |
| **WS-4** | `/Users/billyribeiro/sakae/data_motion/` | Headless-Chromium-verified Hollywood-grade motion/WebGL/GSAP/Three.js/OGL data pipeline (FPS, 0 console/shader errors, cleanup/disposal, reduced-motion, visual keyframes)      |
| **WS-5** | `/Users/billyribeiro/sakae/evals/`       | Frozen Sakar Release Gate Benchmark (`150–200` tasks) + On-Policy DivPO Failure Miner (`>= 25` valid pairs/pool, compiler + browser graders, statistical CIs)                   |

> [!IMPORTANT]
> **Reference Baseline Files (Read-Only):** All audited files from the current run are cached locally at `/Users/billyribeiro/.gemini/antigravity/brain/1663ceb7-9361-46cc-85ab-243777807c87/scratch/audit/` (`config.json`, `reap_440_manifest.json`, `colab_forge_almighty_sft_divpo.py`, `colab_v1_2_materialize_nf4.py`, `sft_valid.jsonl`, `divpo_valid.jsonl`). Builders may read them for ground truth; never modify them.

---

## Workstream 1 — Trainer & Architecture Core (`WS-1`)

### Builder Prompt 1

```markdown
You are a Staff/Principal ML Systems Engineer at Google (Dec 3, 2026) working on Project Sakar under the Lead Architect.

### Mission

Build the production, fail-closed vNext QLoRA + DivPO trainer for `Qwen/Qwen3.8-Flash-Next` (REAP-440, 48 layers: 36 GDN linear_attention + 12 full_attention) in `/Users/billyribeiro/sakae/trainer/`.

### Non-Negotiable Constraints

1. **Strict Directory Ownership:** Write ONLY inside `/Users/billyribeiro/sakae/trainer/`. Do not create or edit files elsewhere.
2. **Do NOT touch Colab:** Never run `colab exec`, `colab stop`, or modify `/tmp/colab_hunt_A100_hm.json`. The live session `fa-a100_hm` is untouched.
3. **Read Baseline Ground Truth First:** Inspect `/Users/billyribeiro/.gemini/antigravity/brain/1663ceb7-9361-46cc-85ab-243777807c87/scratch/audit/colab_forge_almighty_sft_divpo.py` and `config.json`.

### Mandatory Hard-Evidence Fixes to Implement

1. **Eliminate 36-Layer GDN + `causal_conv1d` Cross-Document Leakage:**
   - Replace the 1D `conv_mask = (doc_ids >= 0)` packing path with true per-document boundary resets: derive `cu_seqlens` (int32) for `fla.ops.gated_delta_rule.chunk_gated_delta_rule` and `seq_idx` (int32) for `causal_conv1d_fn`.
   - Implement both a CPU reference parity test AND a real PyTorch GDN+conv1d forward/backward cross-document isolation test proving `doc_a_max_output_diff == 0.0` and `max_cross_doc_grad == 0.0` when Doc B is perturbed.
2. **Eliminate `bf16` LoRA Underflow:**
   - Store `LoRALinear.lora_A` and `LoRALinear.lora_B` as `torch.float32` master parameters (casting inputs/weights cleanly in `forward()` for `bf16` matmuls) so `divpo_lr = 1e-6 -> 3e-7` updates never underflow to zero.
   - Verify exact memory budget (`~1.07 GiB` delta for 267.8M params) and fail-closed if non-finite.
3. **Train / Serve Parity Guardrails (PLE + Sparse Indexer):**
   - Make PLE (`ple_layer_ids`) and sparse indexer (`indexer_budget=2048`) explicitly configurable via CLI flags (`--parity-mode`) with a fail-closed manifest written to `adapter_config.json` recording the exact serving invariants required to load this adapter.
   - Do not silently monkey-patch `layer.self_attn.indexer.forward` when `max_len > indexer_budget` without an explicit flag and logged warning/receipt.
4. **Full Stratified Validation & Statistical Gate:**
   - Fix `eval_sft_buckets()` to score 100% of validation rows (no `[:32]` truncation) across explicit, non-overlapping buckets (`core_stack`, `audit_bugfix`, `design`, `motion_webgl`). Fail-closed if any row has missing/`None` `eval_bucket`.
   - In DivPO, fail-closed if any validation pool has `< 25` pairs (unless `--allow-small-pools` is explicitly passed for unit tests) and report per-pool accuracy + Wilson 95% CI.
5. **True Resumable Checkpointing & 2-Step Max-Length Preflight:**
   - Save atomic full checkpoints `{step, stage, optimizer_state, rng_state, best_metrics, adapter_model.safetensors, adapter_config.json}` every `ckpt_every` steps and implement `--resume <ckpt_dir>`.
   - Cache DivPO `ref_lp` and `valid_ref_lp` atomically to disk (`divpo_ref_lp_cache.json` keyed by dataset SHA-256) so restarts skip reference precompute.
   - Implement `--preflight-only` and automatic pre-step-1 2-step `max_len=4096` stress probe (testing both SFT backward and DivPO chosen+rejected backward, asserting `peak_vram <= 76.0 GiB`, finite grads, and fused kernels).

### Deliverables

- `/Users/billyribeiro/sakae/trainer/sakar_trainer.py`
- `/Users/billyribeiro/sakae/trainer/test_sakar_trainer.py` (comprehensive pytest suite covering every fix + all negative fail-closed probes)
- `/Users/billyribeiro/sakae/trainer/DESIGN_AND_EVIDENCE.md` (exact architecture decisions, VRAM math, and pasted pytest output)

### Definition of Done

Run `pytest -v /Users/billyribeiro/sakae/trainer/test_sakar_trainer.py` and `python3 /Users/billyribeiro/sakae/trainer/sakar_trainer.py --dry-run`. Every test and negative probe must PASS with raw command output included in `DESIGN_AND_EVIDENCE.md`.
```

### Adversarial Counter-Prompt 1 (Run After Builder 1 Finishes)

```markdown
You are a hostile Google Principal ML Systems Red-Teamer auditing Workstream 1 (`/Users/billyribeiro/sakae/trainer/`). Assume the builder cut corners, faked tests, or missed subtle numerical/CUDA edge cases.

### Your Mission

Try to BREAK `/Users/billyribeiro/sakae/trainer/sakar_trainer.py` and its tests using hard evidence.

### Attack Checklist (Execute Every One)

1. **GDN / `causal_conv1d` Leakage Attack:** Inspect how `cu_seqlens` and `seq_idx` are constructed and passed into `Qwen4ExpTextDecoderLayer`. Does `Qwen4Exp` actually consume those kwargs, or are they silently ignored/dropped? Write an adversarial test with 3 packed docs + padding (`doc_ids = [0,0,0,1,1,1,2,2,-1,-1]`) and verify BOTH forward output diff AND backward grad wrt Doc 1/2 are strictly `0.0` for Doc 0.
2. **Precision / Underflow Attack:** Verify `lora_A`/`lora_B` actually update under `PagedAdamW8bit` (or AdamW) at `lr=3e-7` without rounding to zero, and verify `save_lora_atomic` doesn't corrupt or silently cast away precision prematurely.
3. **Resume Determinism Attack:** Simulate a crash at step 3, resume from checkpoint, and prove step 4's LR, step counter, RNG shuffle order, and optimizer moments match an uninterrupted run (no double-stepping, no LR reset, no duplicate data replay).
4. **DivPO Reference Cache Poisoning:** Mutate 1 line in `divpo_train.jsonl` and verify the `divpo_ref_lp_cache.json` SHA-256 check invalidates the stale cache instead of loading stale logprobs.
5. **Fail-Closed Bypass Audit:** Test every negative probe (unfrozen router/PLE/MTP/experts, `use_rslora=True`, missing `eval_bucket: None`, `<25` DivPO valid pool, NaN grad, `indexer_budget` mismatch). Confirm every single one exits non-zero.

### Deliverable

Write `/Users/billyribeiro/sakae/trainer/RED_TEAM_AUDIT.md` with:

- Severity-ranked findings (`P0 Blocker`, `P1 High`, `P2 Medium`) with exact `file:line` and failing repro commands.
- A clear **PASS** or **REJECT** verdict. Do NOT soften findings.
```

---

## Workstream 2 — Zero-Failure Colab Ops & Orchestration (`WS-2`)

### Builder Prompt 2

```markdown
You are a Staff Site Reliability Engineer (SRE) at Google (Dec 3, 2026) working on Project Sakar under the Lead Architect.

### Mission

Build a zero-failure Google Colab orchestration, locking, monitoring, and off-VM checkpoint-sync harness in `/Users/billyribeiro/sakae/ops/` so Project Sakar can NEVER fail a Colab run due to duplicate execs, websocket drops, ephemeral SSD loss, or blind re-materialization.

### Non-Negotiable Constraints

1. **Strict Directory Ownership:** Write ONLY inside `/Users/billyribeiro/sakae/ops/`.
2. **HARD SAFETY RULE:** NEVER execute commands against, stop, or modify the live Colab session `fa-a100_hm` or `/tmp/colab_hunt_A100_hm.json`. All tests must use local mocks / dry-run harnesses.
3. **Read Context First:** Inspect `/Users/billyribeiro/.agents/skills/colab-operator/SKILL.md` and `/Users/billyribeiro/.gemini/antigravity/brain/1663ceb7-9361-46cc-85ab-243777807c87/scratch/audit/colab_v1_2_materialize_nf4.py`.

### Mandatory Components to Build

1. **Single-Flight VM Launcher (`sakar_launch.py`):**
   - Uses an isolated `--config <state_path>` per Sakar run (never colliding with default `sessions.json`).
   - Enforces a VM-side `flock -n /content/.sakar_train.lock` guard + local PID lockfile so duplicate submissions exit non-zero in `<1s` without clobbering a running job.
   - Launches training **detached** on the VM (`setsid ... </dev/null >/content/sakar_train.log 2>&1 & echo $! > /content/.sakar_train.pid`) so local network blips or `colab exec` websocket timeouts NEVER kill training.
   - Runs a strict preflight gate before launching (GPU model/VRAM check, disk `>= 150 GiB`, SHA-256 verification of uploaded bundle, 2-step trainer `--preflight-only`).
2. **Non-Invasive Monitor & Watchdog (`sakar_monitor.py`):**
   - Polls ONLY via read-only `colab status` and `colab download` of `/content/sakar_train.log` and `/content/sakar_heartbeat.json` (zero kernel interruption).
   - Tracks step throughput, VRAM trend, ETA, NaN/OOM/stall detection (alerts if heartbeat > 120s stale), and clean exit-code verification.
3. **Off-VM Checkpoint Sync & Artifact Cache (`sakar_sync.py`):**
   - Supports pluggable remote backends (`hf_hub` private repo, `gcs` via `gsutil`/`gcloud`, or local pull via `colab download`) to mirror every 50-step resumable checkpoint + final tarball + `REMOTE_SHA256SUMS.json`.
   - Supports caching/restoring pre-materialized `reap440_nf4` shards so fresh VMs restore in ~3 min instead of re-streaming 48 layers from HF Hub for 21 min.
   - Verifies SHA-256 on every upload/download; atomic rename only after hash match.
4. **Auto-Resume Orchestrator (`sakar_runbook.py`):**
   - Given a run ID, checks remote store for the latest valid checkpoint, provisions/attaches a session, restores NF4 + checkpoint, and resumes `--resume` seamlessly.

### Deliverables

- `/Users/billyribeiro/sakae/ops/sakar_launch.py`
- `/Users/billyribeiro/sakae/ops/sakar_monitor.py`
- `/Users/billyribeiro/sakae/ops/sakar_sync.py`
- `/Users/billyribeiro/sakae/ops/sakar_runbook.py`
- `/Users/billyribeiro/sakae/ops/test_sakar_ops.py` (pytest suite with mocked `colab` CLI testing double-launch locking, websocket drop survival, preemption resume, SHA-256 corruption rejection, disk-low abort)
- `/Users/billyribeiro/sakae/ops/OPS_EVIDENCE.md` (architecture diagram + raw pytest output)

### Definition of Done

All unit/chaos tests in `test_sakar_ops.py` pass with zero real mutations to `fa-a100_hm`, and every failure mode has a verified automated recovery path documented in `OPS_EVIDENCE.md`.
```

### Adversarial Counter-Prompt 2 (Run After Builder 2 Finishes)

```markdown
You are a Google Chaos Engineering / SRE Red-Teamer auditing Workstream 2 (`/Users/billyribeiro/sakae/ops/`).

### Your Mission

Break the Colab orchestration harness under realistic production failure modes and expose every silent failure or race condition.

### Attack Checklist

1. **Double-Launch Race:** Spawn two `sakar_launch.py` invocations simultaneously. Does `flock` truly hold across `setsid` daemonization, or does the lock release when the parent shell exits (classic `flock` + `&` bug)?
2. **Stale Lock After Hard OOM / Preemption:** If the VM crashes or the Python process is SIGKILL'd, does a stale PID/lockfile block `--resume`?
3. **Partial Upload / Truncated Tarball:** Simulate a mid-transfer network cut during checkpoint sync. Does `sakar_sync.py` ever leave a half-written checkpoint marked as "latest", or overwrite a good prior checkpoint?
4. **Shell Injection & Quoting:** Audit every `colab exec` / `colab ssh` / `subprocess` invocation for unescaped paths, `!` IPython expansion, or `{var}` interpolation bugs.
5. **Live Session Safety:** Verify no code path can accidentally target `sessions.json` or `fa-a100_hm` when `--config` is omitted or misconfigured.

### Deliverable

Write `/Users/billyribeiro/sakae/ops/RED_TEAM_AUDIT.md` with severity-ranked findings (`P0`–`P2`), exact repro commands, and a **PASS / REJECT** verdict.
```

---

## Workstream 3 — Execution-Verified Stack & Auditing Data Pipeline (`WS-3`)

### Builder Prompt 3

```markdown
You are a Staff Software Engineer & Data Quality Architect at Google (Dec 3, 2026) working on Project Sakar under the Lead Architect.

### Mission

Build the deterministic, **execution-verified** SFT & Google-grade Auditing/Bug-Fixing dataset pipeline in `/Users/billyribeiro/sakae/data_audit/`. Every training example accepted by this pipeline must be proven by real compilers, linters, and test runners — zero unverified synthetic text.

### Non-Negotiable Constraints

1. **Strict Directory Ownership:** Write ONLY inside `/Users/billyribeiro/sakae/data_audit/`.
2. **Do NOT touch Colab** or `/tmp/colab_hunt_A100_hm.json`.
3. **Inspect Existing Schema First:** Read `/Users/billyribeiro/.gemini/antigravity/brain/1663ceb7-9361-46cc-85ab-243777807c87/scratch/audit/sft_valid.jsonl` (first 20 lines) and `render_chat_example_qwen` in `colab_forge_almighty_sft_divpo.py` (lines 78–143) so all outputs are 100% schema- and `<tool_call>`-compatible.

### Target Stacks & Capabilities

- **Stacks:** Svelte 5 (runes `$state/$derived/$effect/$props`, snippets, NO Svelte 4 legacy syntax), SvelteKit 3.x (load/actions/SSR/hydration/forms), TypeScript strict, Rust (`cargo check` + `cargo clippy -- -D warnings`), Vite+ (`vp`), Valibot, modern CSS/SEO scoping.
- **Google-Grade Auditing & Bug-Fixing Protocol:** Every audit/bug-fix trajectory MUST demonstrate:
  1. Reproducing the failure with an explicit command/test.
  2. Identifying the exact root cause (`file:line` + causal mechanism, not symptoms).
  3. Applying a minimal, idiomatic patch.
  4. Re-running verification (`svelte-check`, `tsc --noEmit`, `cargo clippy`, `vitest`/`cargo test`) and confirming zero regressions.

### Mandatory Components to Build

1. **Seeded-Bug Sandbox Generator (`bug_sandbox.py`):**
   - Defines a curated catalog of >= 20 real, high-signal multi-file bug templates across the target stacks (e.g., Svelte 5 `$effect` infinite loop / stale closure, SvelteKit SSR hydration mismatch, Rust async deadlock / lifetime bug, Valibot schema coercion edge case, Vite+ config/CSS scoping regression) where each template has an automated `verify_broken()` (must fail) and `verify_fixed()` (must pass) harness.
2. **Execution-Verified SFT Validator & Filter (`sft_gate.py`):**
   - Enforces strict JSONL schema: non-null `eval_bucket` in `{"core_stack", "audit_bugfix", "design", "motion_webgl"}`, valid Qwen `messages` + bit-exact `<tool_call>` rendering, token length bounds (`16 <= len <= 4096`), and assistant-token ratio check.
   - Rejects Svelte 4 anti-patterns (`export let`, `$:`, `on:click`, `createEventDispatcher`) when target is Svelte 5.
   - Runs exact + near-duplicate (MinHash/n-gram Jaccard >= 0.85) decontamination between train and valid splits.
   - Runs live compiler/linter checks on extracted code blocks / sandbox patches and outputs a machine-readable `DATA_AUDIT_RECEIPT.json` with exact pass/reject counts by reason.
3. **Tests & Seeded Demo Run (`test_data_audit.py`):**
   - End-to-end pytest verifying broken-bug repro fails, fixed-bug passes, Svelte 4 anti-patterns are rejected, `eval_bucket: None` is rejected, and train/valid leakage is caught.

### Deliverables

- `/Users/billyribeiro/sakae/data_audit/bug_sandbox.py`
- `/Users/billyribeiro/sakae/data_audit/sft_gate.py`
- `/Users/billyribeiro/sakae/data_audit/test_data_audit.py`
- `/Users/billyribeiro/sakae/data_audit/DATA_AUDIT_EVIDENCE.md` (schema spec, bug catalog summary, and raw pytest output)

### Definition of Done

`pytest -v /Users/billyribeiro/sakae/data_audit/test_data_audit.py` passes 100% with real compiler/linter executions (not mocked out) documented in `DATA_AUDIT_EVIDENCE.md`.
```

### Adversarial Counter-Prompt 3 (Run After Builder 3 Finishes)

```markdown
You are a Google Data Quality & ML Integrity Red-Teamer auditing Workstream 3 (`/Users/billyribeiro/sakae/data_audit/`).

### Your Mission

Expose any weak validation, train/valid leakage, Svelte 4 legacy slippage, or "mocked" verification in `/Users/billyribeiro/sakae/data_audit/`.

### Attack Checklist

1. **Fake Verification Check:** Confirm `bug_sandbox.py` and `sft_gate.py` actually invoke real compilers/linters/tests — not regex-only checks or stubbed subprocesses.
2. **Svelte 4 Slippage Attack:** Feed Svelte 4 patterns (`export let foo`, `$: bar = ...`, `on:click={...}`, `<slot />`, `$$restProps`) into `sft_gate.py` and verify 100% are caught and rejected.
3. **Symptom-Patch Attack:** In `bug_sandbox.py`, try disabling a test or adding `// @ts-ignore` / `#[allow(warnings)]` instead of fixing the root cause. Does the gate reject suppression hacks?
4. **Near-Duplicate Leakage Attack:** Take a train example, change variable names/whitespace, put it in `valid`, and verify the decontamination gate catches it.
5. **Tool-Call Format Fuzzing:** Pass malformed JSON arguments, multi-tool calls, and consecutive `tool` role messages and verify parity with `render_chat_example_qwen`.

### Deliverable

Write `/Users/billyribeiro/sakae/data_audit/RED_TEAM_AUDIT.md` with severity-ranked findings (`P0`–`P2`), repros, and a **PASS / REJECT** verdict.
```

---

## Workstream 4 — Hollywood-Grade Motion, GSAP & WebGL Verification Pipeline (`WS-4`)

### Builder Prompt 4

```markdown
You are a Principal Creative Technologist & Graphics Performance Engineer at Google (Dec 3, 2026) working on Project Sakar under the Lead Architect.

### Mission

Build a **headless-Chromium-verified** dataset & verification pipeline in `/Users/billyribeiro/sakae/data_motion/` that enforces true Hollywood / Awwwards-grade motion engineering (GSAP 3 + ScrollTrigger/Flip/SplitText/CustomEase, Lenis smooth scroll, Three.js / OGL WebGL shaders, particle systems, GPU-composited micro-interactions) with hard runtime telemetry.

### Non-Negotiable Constraints

1. **Strict Directory Ownership:** Write ONLY inside `/Users/billyribeiro/sakae/data_motion/`.
2. **Do NOT touch Colab** or `/tmp/colab_hunt_A100_hm.json`.
3. **Check Local Skills for Reference Standards:** Read `/Users/billyribeiro/.agents/skills/animaxxing/SKILL.md`, `/Users/billyribeiro/.agents/skills/gsap-performance/SKILL.md`, and `/Users/billyribeiro/.agents/skills/threejs-performance/SKILL.md` for best-practice invariants.

### Mandatory Hard-Evidence Gates to Implement

Every motion / WebGL training candidate must pass ALL 6 automated gates in a real headless browser (Playwright/Chromium):

1. **Zero Runtime & Shader Errors:** `0` `console.error`, `0` `pageerror`, `0` WebGL shader compile/link errors, `0` uncaught promise rejections.
2. **GPU-Composited & Frame-Pacing Telemetry:**
   - Static AST/regex + runtime check rejecting layout-thrashing animations (`top`, `left`, `width`, `height`, `margin`, `padding` animated inside GSAP/rAF loops instead of `transform`/`opacity`/shader uniforms).
   - Measure live rAF frame deltas over a 2-second interaction/scroll sweep; enforce `p95_frame_ms <= 22.0` (or software-WebGL-adjusted budget clearly logged with GPU vs SwiftShader flag) and verify actual visual motion occurred (non-zero pixel diff between `t=0`, `t=500ms`, `t=1500ms` screenshots — catching frozen/broken scenes!).
3. **Lifecycle & GPU Memory Cleanup Gate:**
   - Mount -> animate -> unmount -> verify `gsap.context().revert()` / `ScrollTrigger.getAll().length == 0` and WebGL `renderer.info.memory` (geometries/textures) drops back to baseline with zero leaked listeners or runaway rAF loops.
4. **Reduced-Motion & Progressive Fallback Gate:**
   - Re-run with `prefers-reduced-motion: reduce` emulated and verify content remains 100% visible (no stuck `opacity: 0` elements!) and animations gracefully settle.
5. **Hollywood-Grade Craft Rubric (Static + Telemetry):**
   - Verifies non-generic easing (`CustomEase` / power/expo curves, no raw `linear` on UI entrances), proper choreography/staggering, and Svelte 5 lifecycle integration (`$effect` cleanup return) when targeting Svelte.
6. **JSONL Exporter:**
   - Exports only verified passing scenes to `sft_motion_verified.jsonl` (`eval_bucket: "motion_webgl"`) and failed/anti-pattern scenes to `divpo_motion_rejected_candidates.jsonl` (paired with their exact telemetry failure reasons for WS-5 DivPO mining!).

### Deliverables

- `/Users/billyribeiro/sakae/data_motion/motion_harness.py` (or `.mjs` + Python wrapper)
- `/Users/billyribeiro/sakae/data_motion/sample_scenes/` (at least 3 gold-standard passing scenes: GSAP ScrollTrigger choreography, Svelte 5 + GSAP Flip/SplitText, and Three.js/OGL custom GLSL shader + 2 intentionally broken scenes: layout-thrash + WebGL/ScrollTrigger leak)
- `/Users/billyribeiro/sakae/data_motion/test_motion_harness.py`
- `/Users/billyribeiro/sakae/data_motion/MOTION_EVIDENCE.md` (telemetry tables + raw test output)

### Definition of Done

`pytest -v /Users/billyribeiro/sakae/data_motion/test_motion_harness.py` runs real headless browser checks, passes all 3 gold scenes, and catches/rejects both broken scenes with exact telemetry reasons recorded in `MOTION_EVIDENCE.md`.
```

### Adversarial Counter-Prompt 4 (Run After Builder 4 Finishes)

```markdown
You are a Google Chrome Performance & WebGL Red-Teamer auditing Workstream 4 (`/Users/billyribeiro/sakae/data_motion/`).

### Your Mission

Try to fool `/Users/billyribeiro/sakae/data_motion/motion_harness.py` with broken, leaky, or fake "Hollywood" motion code.

### Attack Checklist

1. **Blank-Canvas / Frozen-Frame Bypass:** Submit a scene that logs zero errors and runs rAF at 60fps but renders a completely static or blank black `<canvas>`. Does the pixel-diff gate catch and reject it?
2. **Hidden `opacity: 0` Under Reduced Motion:** Submit a GSAP `.from({ opacity: 0 })` scene that skips GSAP under `prefers-reduced-motion: reduce` and leaves hero text invisible. Does the reduced-motion visibility gate catch it?
3. **Stealth Memory Leak:** Leak a `THREE.BufferGeometry`, a `THREE.DataTexture`, or a `window.addEventListener('scroll', ...)` on unmount without throwing an error. Does the cleanup gate catch it?
4. **Layout Thrashing Disguise:** Animate `el.style.width` inside `gsap.ticker` or `requestAnimationFrame` instead of `gsap.to(..., { width })`. Does the harness catch forced reflows at runtime or only via naive regex?
5. **Deterministic Reproducibility:** Run the harness twice back-to-back and verify zero flakiness and deterministic PASS/FAIL verdicts.

### Deliverable

Write `/Users/billyribeiro/sakae/data_motion/RED_TEAM_AUDIT.md` with severity-ranked findings (`P0`–`P2`), repros, and a **PASS / REJECT** verdict.
```

---

## Workstream 5 — Frozen Benchmark Suite & On-Policy DivPO Failure Miner (`WS-5`)

### Builder Prompt 5

```markdown
You are a Principal Evaluation & Post-Training Scientist at Google (Dec 3, 2026) working on Project Sakar under the Lead Architect.

### Mission

Build the **Frozen Sakar Release Gate Benchmark** and the **On-Policy DivPO Failure-Mining Pipeline** in `/Users/billyribeiro/sakae/evals/` so Sakar vNext is promoted strictly on hard engineering evidence (never vibes or perplexity alone) and DivPO directly targets the model's real failure modes.

### Non-Negotiable Constraints

1. **Strict Directory Ownership:** Write ONLY inside `/Users/billyribeiro/sakae/evals/`.
2. **Do NOT touch Colab** or `/tmp/colab_hunt_A100_hm.json`.
3. **Inspect Current DivPO Pools First:** Read `/Users/billyribeiro/.gemini/antigravity/brain/1663ceb7-9361-46cc-85ab-243777807c87/scratch/audit/divpo_valid.jsonl` to see the existing 24 pools and why 1–4 sample pools caused noisy gating.

### Mandatory Components to Build

1. **Frozen Sakar Release Gate Suite (`benchmark_spec.json` + `run_benchmark.py`):**
   - Defines a strictly held-out, SHA-256-locked benchmark specification covering 4 pillars:
     1. **Stack Mastery** (Svelte 5, SvelteKit 3, TS, Rust, Valibot, Vite+, CSS/SEO) — graded by real compiler/linter/test exit codes.
     2. **Google-Grade Auditing & Bug-Fixing** (multi-file seeded bugs) — graded on root-cause precision (`file:line` match), repro-before-fix, minimal diff size, and passing test suite.
     3. **Hollywood Motion & WebGL** — graded by headless browser telemetry contract (0 errors, FPS, pixel-diff motion, cleanup, reduced-motion).
     4. **Agentic Tool-Use & Calibration** — graded on exact `<tool_call>` syntax (`0%` malformed), truthful escalation when blocked (zero hallucinated command output), and latency (`tok/s`).
   - Computes Pass@1, per-pillar scores, Wilson 95% confidence intervals, and an automated **PROMOTE / BLOCK** comparison report against a baseline JSON receipt (blocking promotion on _any_ pillar regression > 1.0% or any P0 safety/format violation).
2. **On-Policy DivPO Failure Miner (`mine_divpo_pairs.py`):**
   - Ingests candidate rollouts from any model checkpoint (OpenAI-compatible / vLLM / local inference JSONL) + ground-truth grader verdicts.
   - Pairs verified-passing solutions (`chosen`) against real model failures (`rejected`) tagged with exact failure taxonomy (`svelte4_legacy`, `hallucinated_api`, `shallow_audit`, `layout_thrash`, `gpu_leak`, `malformed_tool_call`, `false_completion`).
   - Enforces balanced pool construction: **every validation pool must have `>= 25` pairs** (merging or flagging underpowered pools instead of allowing 1-pair pools), strict prompt-level train/valid isolation (zero shared prompts across splits), and outputs trainer-ready `divpo_train_sakar.jsonl` and `divpo_valid_sakar.jsonl`.
3. **Verification Suite (`test_evals.py`):**
   - Pytest suite testing benchmark scoring, regression blocking (verify a 2% drop in Auditing blocks promotion even if overall average rises!), Wilson CI math, prompt-level train/valid isolation, and `<25` pool enforcement.

### Deliverables

- `/Users/billyribeiro/sakae/evals/benchmark_spec.json`
- `/Users/billyribeiro/sakae/evals/run_benchmark.py`
- `/Users/billyribeiro/sakae/evals/mine_divpo_pairs.py`
- `/Users/billyribeiro/sakae/evals/test_evals.py`
- `/Users/billyribeiro/sakae/evals/EVALS_EVIDENCE.md` (benchmark schema, statistical gating formulas, and raw pytest output)

### Definition of Done

`pytest -v /Users/billyribeiro/sakae/evals/test_evals.py` passes 100% and demonstrates both a clean PROMOTE decision and a hard BLOCK decision on synthetic regression runs, documented in `EVALS_EVIDENCE.md`.
```

### Adversarial Counter-Prompt 5 (Run After Builder 5 Finishes)

```markdown
You are a Google Evaluation Integrity & Statistical Red-Teamer auditing Workstream 5 (`/Users/billyribeiro/sakae/evals/`).

### Your Mission

Try to game the benchmark, smuggle leaked prompts into DivPO validation, or sneak a regressed model past the PROMOTE gate.

### Attack Checklist

1. **Goodhart / Simpson's Paradox Attack:** Create a candidate that improves Stack Mastery by +10% while regressing Auditing by -3% or emitting 1% malformed `<tool_call>` blocks. Verify `run_benchmark.py` outputs **BLOCK** (never PROMOTE).
2. **Prompt Leakage Attack:** Feed the same prompt into both `divpo_train` and `divpo_valid` with minor whitespace/ID differences. Verify `mine_divpo_pairs.py` fails closed.
3. **Underpowered Pool Attack:** Feed a pool with 12 validation pairs. Verify the miner refuses to emit an underpowered validation pool silently.
4. **Benchmark Mutability Check:** Verify `benchmark_spec.json` is hash-locked and any unauthorized edit triggers a SHA-256 mismatch warning/failure.
5. **Statistical CI Audit:** Independently recompute the Wilson 95% confidence interval for edge cases (`0/25`, `25/25`, `18/25`) and verify exact numerical agreement (`< 1e-4`).

### Deliverable

Write `/Users/billyribeiro/sakae/evals/RED_TEAM_AUDIT.md` with severity-ranked findings (`P0`–`P2`), repros, and a **PASS / REJECT** verdict.
```

---

## Lead Architect Integration Protocol (After All 5 Red-Team Audits Pass)

Once all 5 `RED_TEAM_AUDIT.md` files report **PASS** (zero open `P0`/`P1` findings), bring the 5 receipts back to this Lead Architect session to:

1. Run the unified cross-workstream integration test (`WS-3` + `WS-4` -> `WS-1` `--dry-run` -> `WS-2` dry-run -> `WS-5` gate).
2. Cut the clean **Sakar vNext** bundle and launch on Colab with zero-failure guarantees.
