#!/usr/bin/env python3
"""Condense a Claude Code session (main transcript + subagent transcripts) into small, readable digests.

Why: a /solertia:task run leaves 5 MB+ of JSONL. The reviewer agent needs the story (what the user decided,
what each stage was briefed with, what it cost, where it stalled), not every tool result. This script
does the mechanical reading; the reviewer does the judging.

Usage (run with `python3 -I`):
  digest.py                      # newest session that holds subagent runs, in this repo's project dir
  digest.py --session <id|path>  # a specific session (full id, 8-char prefix, or .jsonl path)
  digest.py --list               # list sessions with size, age and subagent count, then exit
  digest.py --since 2026-11-13T02:00   # (UTC) only events at or after this UTC time (main timeline + subagents)
  digest.py --out DIR            # default /tmp/pipeline-review/<session-prefix>/

Output (under --out): INDEX.md (start here), main-timeline.md, agents/<label>.md, briefs/, handbacks/.
Prints the INDEX.md path as its last line.
"""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
import time
from collections import Counter
import shutil
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

STALL_SECONDS = 5 * 60  # prompt-cache TTL: a gap longer than this makes the next turn re-cache the context
GAP_MARK_SECONDS = 30 * 60
# Real invocations only (not greps or heredocs that merely mention these words).
TEST_CMD = re.compile(
    r"pnpm[^\n|;&]*?\b(test|test:bdd|test:db|lint|typecheck|e2e[\w:-]*)\b|\bcucumber-js\b|\bvitest\b|turbo run (test|lint)|playwright test|\btsc\b[^\n|;&]*--noEmit"
)
REMINDER = re.compile(r"<system-reminder>.*?</system-reminder>", re.S)


def project_dir(cwd: str) -> Path:
    return Path.home() / ".claude" / "projects" / re.sub(r"[^A-Za-z0-9]", "-", cwd)


def parse_ts(s: str | None) -> float | None:
    if not s:
        return None
    try:
        return datetime.fromisoformat(s.replace("Z", "+00:00")).timestamp()
    except ValueError:
        return None


def records(path: Path) -> Iterator[dict[str, Any]]:
    with path.open(encoding="utf-8", errors="replace") as fh:
        for line in fh:
            line = line.strip()
            if not line:
                continue
            try:
                yield json.loads(line)
            except json.JSONDecodeError:
                continue


def clip(text: str, n: int) -> str:
    text = text.strip()
    return text if len(text) <= n else text[:n] + f" …[+{len(text) - n} chars]"


def one_line(text: str, n: int = 160) -> str:
    return clip(re.sub(r"\s+", " ", text), n)


def blocks(rec: dict[str, Any]) -> list[dict[str, Any]]:
    msg = rec.get("message")
    if not isinstance(msg, dict):
        return []
    content = msg.get("content")
    if isinstance(content, str):
        return [{"type": "text", "text": content}]
    return [b for b in content or [] if isinstance(b, dict)]


def text_of(rec: dict[str, Any]) -> str:
    return "\n".join(b.get("text", "") for b in blocks(rec) if b.get("type") == "text")


def result_text(block: dict[str, Any]) -> str:
    c = block.get("content")
    if isinstance(c, str):
        return c
    return "\n".join(x.get("text", "") for x in c or [] if isinstance(x, dict))


def usage_of(rec: dict[str, Any]) -> dict[str, int]:
    u = (rec.get("message") or {}).get("usage") or {}
    return {
        "in": int(u.get("input_tokens") or 0),
        "cache_read": int(u.get("cache_read_input_tokens") or 0),
        "cache_create": int(u.get("cache_creation_input_tokens") or 0),
        "out": int(u.get("output_tokens") or 0),
    }


def is_dup(rec: dict[str, Any], seen: set[str]) -> bool:
    """Claude Code writes one transcript record per content block, each repeating the message's usage.
    Count a message's usage once: True when this record's message.id was already counted."""
    mid = (rec.get("message") or {}).get("id")
    if not mid:
        return False
    if mid in seen:
        return True
    seen.add(mid)
    return False


def cache_tiers(rec: dict[str, Any]) -> tuple[int, int]:
    """(5-minute, 1-hour) cache-creation tokens. The tier decides how long a warm context survives a pause."""
    cc = ((rec.get("message") or {}).get("usage") or {}).get("cache_creation") or {}
    return int(cc.get("ephemeral_5m_input_tokens") or 0), int(cc.get("ephemeral_1h_input_tokens") or 0)


def utc(ts: float | None, fmt: str = "%H:%M") -> str:
    return datetime.fromtimestamp(ts, timezone.utc).strftime(fmt) if ts else "?"


def fmt_dur(sec: float) -> str:
    sec = int(sec)
    return f"{sec // 3600}h{sec % 3600 // 60:02d}m" if sec >= 3600 else f"{sec // 60}m{sec % 60:02d}s"


def fmt_k(n: int) -> str:
    return f"{n / 1000:.1f}k" if n >= 1000 else str(n)


def tool_summary(block: dict[str, Any]) -> str:
    name, inp = block.get("name", "?"), block.get("input") or {}
    if name == "Bash":
        return f"Bash: {one_line(str(inp.get('command', '')), 200)}"
    if name in ("Read", "Write", "Edit", "NotebookEdit"):
        return f"{name}: {inp.get('file_path', inp.get('notebook_path', ''))}"
    if name in ("Grep", "Glob"):
        return f"{name}: {one_line(str(inp.get('pattern', '')), 80)} {inp.get('path', '')}".strip()
    if name in ("Agent", "Task"):
        return f"Agent[{inp.get('subagent_type', 'general')}] name={inp.get('name')} desc={inp.get('description')!r} prompt={len(str(inp.get('prompt', '')))} chars"
    if name == "SendMessage":
        return f"SendMessage to={inp.get('to')} msg={len(str(inp.get('message', '')))} chars: {one_line(str(inp.get('summary', '')), 80)}"
    if name == "AskUserQuestion":
        qs = inp.get("questions") or []
        return "AskUserQuestion: " + " | ".join(one_line(str(q.get("question", "")), 90) for q in qs)
    return f"{name}: {one_line(json.dumps(inp, default=str), 120)}"


def pick_session(proj: Path, wanted: str | None) -> Path:
    sessions = sorted(proj.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True)
    if not sessions:
        sys.exit(f"No sessions found in {proj}")
    if wanted:
        p = Path(wanted)
        if p.is_file():
            return p
        for s in sessions:
            if s.stem.startswith(wanted):
                return s
        sys.exit(f"No session matching {wanted!r} in {proj}")
    # Default: the newest session. If it holds no subagent runs (a fresh session started after the pipeline
    # ran), fall back to the newest one that does, because that is where the pipeline history lives.
    if (proj / sessions[0].stem / "subagents").is_dir():
        return sessions[0]
    for s in sessions:
        if (proj / s.stem / "subagents").is_dir():
            print(f"note: newest session {sessions[0].stem[:8]} has no subagent runs; using {s.stem[:8]}", file=sys.stderr)
            return s
    return sessions[0]


def list_sessions(proj: Path) -> None:
    for s in sorted(proj.glob("*.jsonl"), key=lambda p: p.stat().st_mtime, reverse=True):
        sub = proj / s.stem / "subagents"
        n = len(list(sub.glob("*.jsonl"))) if sub.is_dir() else 0
        age = fmt_dur(time.time() - s.stat().st_mtime)
        print(f"{s.stem}  {s.stat().st_size / 1e6:6.2f} MB  modified {age} ago  subagents={n}")


def load_meta(sub: Path) -> dict[str, dict[str, Any]]:
    """agent file stem (agent-<id>) -> {label, type, model, name, tool_use_id, id, path}."""
    out: dict[str, dict[str, Any]] = {}
    for jl in sorted(sub.glob("agent-*.jsonl")):
        meta_path = jl.with_suffix(".meta.json")
        meta: dict[str, Any] = {}
        if meta_path.is_file():
            try:
                meta = json.loads(meta_path.read_text())
            except json.JSONDecodeError:
                pass
        agent_id = jl.stem.removeprefix("agent-")
        name = meta.get("name")
        # customAgentType is the real stage agent for named teammates; agentType is the stage agent for older runs.
        a_type = meta.get("customAgentType") or meta.get("agentType") or "?"
        label = f"{name or a_type}-{agent_id[-6:]}"
        out[jl.stem] = {
            "label": label, "type": a_type, "name": name, "id": agent_id, "path": jl,
            "model": meta.get("model") or "default", "tool_use_id": meta.get("toolUseId"),
            "description": meta.get("description") or "",
        }
    return out


def digest_subagent(info: dict[str, Any], since: float | None, out_dir: Path, main_handbacks: dict[str, str]) -> dict[str, Any] | None:
    tools: Counter[str] = Counter()
    test_runs: list[str] = []
    files_written: list[str] = []
    bash_edits = 0  # file edits made through Bash (sed -i, python heredocs, redirects), invisible to the Write/Edit list
    errors: list[str] = []
    stalls: list[str] = []
    resumes: list[str] = []
    seen_msgs: set[str] = set()
    totals = Counter()
    cold = Counter()
    efforts: Counter[str] = Counter()
    first_ts = last_ts = None
    prev_ts: float | None = None
    brief = ""
    last_assistant = ""
    turns = 0
    prev_ctx = 0  # previous turn's total context (fresh + cache read + cache create)
    prev_assistant_ts: float | None = None  # when the prompt cache was last written or read
    tier5 = tier1 = 0
    last_send = ""  # body of the agent's last SendMessage: how named teammates hand back
    models: Counter[str] = Counter()
    cold_gaps: list[str] = []
    for rec in records(info["path"]):
        ts = parse_ts(rec.get("timestamp"))
        if since and ts and ts < since:
            continue
        t = rec.get("type")
        if t not in ("user", "assistant"):
            continue
        if ts:
            first_ts = first_ts or ts
            last_ts = ts
        gap = (ts - prev_ts) if (ts and prev_ts) else 0
        if gap > STALL_SECONDS:
            stalls.append(f"{fmt_dur(gap)} gap before {rec.get('timestamp', '')[11:19]}Z ({t})")
        if ts:
            prev_ts = ts
        if t == "user":
            bs = blocks(rec)
            for b in bs:
                if b.get("type") == "tool_result" and b.get("is_error"):
                    errors.append(f"{rec.get('timestamp', '')[11:19]}Z {one_line(result_text(b), 200)}")
            txt = REMINDER.sub("", text_of(rec)).strip()
            if txt and not any(b.get("type") == "tool_result" for b in bs):
                if not brief:
                    brief = txt
                else:
                    resumes.append(f"{rec.get('timestamp', '')[11:19]}Z (after {fmt_dur(gap)}): {one_line(txt, 300)}")
        else:
            if not is_dup(rec, seen_msgs):
                turns += 1
                u = usage_of(rec)
                totals.update(u)
                ctx = u["in"] + u["cache_read"] + u["cache_create"]
                # Cold = the cache served under half of the prior context, so most of it was paid for again.
                # Measured from usage, not inferred from the gap, so it tests the TTL rule instead of assuming it.
                if prev_ctx and u["cache_read"] < 0.5 * prev_ctx:
                    cold.update(u)
                    cold["turns"] += 1
                    # The cache TTL runs from the previous model call, not from the tool result that followed it:
                    # a long tool run leaves a short record gap but an expired cache.
                    cold_gaps.append(fmt_dur((ts - prev_assistant_ts) if (ts and prev_assistant_ts) else 0))
                prev_ctx = ctx
                if ts:
                    prev_assistant_ts = ts
                t5, t1 = cache_tiers(rec)
                tier5 += t5
                tier1 += t1
            if (rec.get("message") or {}).get("model"):
                models[rec["message"]["model"]] += 1
            if rec.get("effort"):
                efforts[str(rec["effort"])] += 1
            for b in blocks(rec):
                if b.get("type") == "tool_use":
                    tools[b.get("name", "?")] += 1
                    inp = b.get("input") or {}
                    if b.get("name") == "Bash" and TEST_CMD.search(str(inp.get("command", ""))):
                        test_runs.append(f"{rec.get('timestamp', '')[11:19]}Z {one_line(str(inp.get('command', '')), 140)}")
                    if b.get("name") == "Bash" and re.search(r"sed -i|python3? -|<<\s*['\"]?EOF|\btee\b|[^>0-9&]>{1,2}\s*[\w./~-]", str(inp.get("command", ""))):
                        bash_edits += 1
                    if b.get("name") == "SendMessage":
                        last_send = str(inp.get("message", ""))
                    if b.get("name") in ("Write", "Edit"):
                        files_written.append(str(inp.get("file_path", "")))
            txt = text_of(rec)
            if txt.strip():
                last_assistant = txt
    if since and turns == 0:
        return None  # idle in the window: write nothing so stale files cannot mislead the reviewer
    label = info["label"]
    model = models.most_common(1)[0][0] if models else info["model"]
    # Candidates, most to least reliable. A task-notification can describe an interrupted run (usage limit,
    # earlier resume), so it ranks last; the agent's own final words rank first.
    cands = [("its last SendMessage", last_send), ("its last assistant text", last_assistant),
             ("the main session's task-notification", main_handbacks.get(label, ""))]
    hb_src, handback = next(((n, t) for n, t in cands if t.strip()), ("none", ""))
    others = "; ".join(f"{n}: {t.count(chr(10)) + 1} lines" for n, t in cands if t.strip() and n != hb_src) or "none"
    (out_dir / "briefs").mkdir(exist_ok=True)
    (out_dir / "handbacks").mkdir(exist_ok=True)
    (out_dir / "briefs" / f"{label}.md").write_text(brief or "(no brief found)")
    (out_dir / "handbacks" / f"{label}.md").write_text(handback or "(no hand-back found)")
    dur = (last_ts - first_ts) if (first_ts and last_ts) else 0
    uniq_files = sorted(set(files_written))
    lines = [
        f"# {label}",
        f"- stage agent: {info['type']}   model: {model}   effort (most common): {efforts.most_common(1)[0][0] if efforts else 'unknown'}",
        f"- description: {info['description']}",
        f"- turns: {turns}   wall-clock: {fmt_dur(dur)}   started: {utc(first_ts)}Z",
        f"- tokens: out {fmt_k(totals['out'])}, fresh input {fmt_k(totals['in'])}, cache-create {fmt_k(totals['cache_create'])}, cache-read {fmt_k(totals['cache_read'])}",
        f"- cache tiers (creation tokens): 5-minute {fmt_k(tier5)}, 1-hour {fmt_k(tier1)}",
        f"- cold turns (cache read under 50% of the prior turn's context): {cold['turns']} turns, {fmt_k(cold['cache_create'])} cache-create tokens; gaps before them: {', '.join(cold_gaps[:10]) or 'n/a'}",
        f"- brief: {len(brief)} chars, {brief.count(chr(10)) + 1} lines -> briefs/{label}.md",
        f"- hand-back (from {hb_src}): {len(handback)} chars, {handback.count(chr(10)) + 1 if handback else 0} lines -> handbacks/{label}.md (limit: the Output section of the agent file). Other candidates: {others}",
        f"- tool calls: " + ", ".join(f"{k}×{v}" for k, v in tools.most_common()),
        "",
        f"## Test/lint/typecheck-looking commands (approximate match) ({len(test_runs)})",
        *(f"- {r}" for r in test_runs[:40]),
        *([f"- …{len(test_runs) - 40} more"] if len(test_runs) > 40 else []),
        "",
        f"## Files written or edited via Write/Edit ({len(uniq_files)} distinct); Bash commands that look like file edits: {bash_edits}",
        *(f"- {f}" for f in uniq_files[:60]),
        "",
        f"## Stalls (gaps over 5 min between records) ({len(stalls)})",
        *(f"- {s}" for s in stalls),
        "",
        f"## Follow-up messages after the brief (resumes, user or lead corrections) ({len(resumes)})",
        *(f"- {r}" for r in resumes),
        "",
        f"## Tool errors ({len(errors)})",
        *(f"- {e}" for e in errors[:25]),
        "",
        "## First 1500 chars of the brief",
        clip(brief, 1500),
        "",
        f"## Hand-back from {hb_src} (first 2500 chars)",
        clip(handback, 2500),
    ]
    (out_dir / "agents").mkdir(exist_ok=True)
    (out_dir / "agents" / f"{label}.md").write_text("\n".join(lines) + "\n")
    return {
        "label": label, "type": info["type"], "model": model, "turns": turns, "dur": dur,
        "out": totals["out"], "cache_create": totals["cache_create"], "cache_read": totals["cache_read"],
        "cold_turns": cold["turns"], "tests": len(test_runs), "stalls": len(stalls), "errors": len(errors),
        "handback_lines": handback.count("\n") + 1 if handback else 0, "brief_chars": len(brief), "tier5": tier5, "tier1": tier1,
        "start": first_ts or 0, "files": len(uniq_files),
    }


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--session")
    ap.add_argument("--project-dir", help="override ~/.claude/projects/<cwd-slug>")
    ap.add_argument("--list", action="store_true")
    ap.add_argument("--since", help="UTC ISO time, e.g. 2026-11-13T02:00 (all times in the digests are UTC)")
    ap.add_argument("--out")
    args = ap.parse_args()

    proj = Path(args.project_dir) if args.project_dir else project_dir(os.getcwd())
    if not proj.is_dir():
        sys.exit(f"No Claude project dir at {proj}. Run from the repo root or pass --project-dir.")
    if args.list:
        list_sessions(proj)
        return
    session = pick_session(proj, args.session)
    sid = session.stem
    since = parse_ts(args.since + ("Z" if args.since and not args.since.endswith("Z") else "")) if args.since else None
    out_dir = Path(args.out) if args.out else Path("/tmp/pipeline-review") / sid[:8]
    out_dir.mkdir(parents=True, exist_ok=True)
    # Start clean: a previous run (maybe with a different --since) must not leave files for the reviewer to find.
    for sub_name in ("agents", "briefs", "handbacks"):
        shutil.rmtree(out_dir / sub_name, ignore_errors=True)
    for stale in ("INDEX.md", "main-timeline.md", "REPORT.md"):
        (out_dir / stale).unlink(missing_ok=True)

    sub_dir = proj / sid / "subagents"
    agents = load_meta(sub_dir) if sub_dir.is_dir() else {}
    by_tool_use = {a["tool_use_id"]: a for a in agents.values() if a["tool_use_id"]}
    by_name = {a["name"]: a for a in agents.values() if a["name"]}
    by_id = {a["id"]: a for a in agents.values()}

    # ---- main timeline ----
    tl: list[str] = []
    spawn_ids: dict[str, str] = {}  # tool_use id -> label for Agent/SendMessage calls
    handbacks: list[str] = []
    main_handbacks: dict[str, str] = {}
    main_seen_msgs: set[str] = set()
    main_usage = Counter()
    main_tier5 = main_tier1 = 0
    main_tools: Counter[str] = Counter()
    main_test_runs = 0
    user_prompts = 0
    prev_ts: float | None = None
    first_ts = last_ts = None
    brief_n = 0
    (out_dir / "briefs").mkdir(exist_ok=True)
    (out_dir / "handbacks").mkdir(exist_ok=True)

    def resolve(target: str | None) -> str:
        if not target:
            return "?"
        a = by_name.get(target) or by_id.get(target)
        return a["label"] if a else target

    for rec in records(session):
        t = rec.get("type")
        ts = parse_ts(rec.get("timestamp"))
        if since and ts and ts < since:
            continue
        if t not in ("user", "assistant"):
            continue
        if rec.get("isSidechain"):
            continue
        hhmm = (rec.get("timestamp") or "")[11:19] + "Z"
        if ts:
            first_ts = first_ts or ts
            last_ts = ts
            if prev_ts and ts - prev_ts > GAP_MARK_SECONDS:
                tl.append(f"\n--- {fmt_dur(ts - prev_ts)} idle (session paused or resumed) ---\n")
            prev_ts = ts
        if t == "user":
            bs = blocks(rec)
            for b in bs:
                if b.get("type") == "tool_result":
                    rt = result_text(b)
                    tid = b.get("tool_use_id")
                    if b.get("is_error"):
                        tl.append(f"{hhmm}   ! tool error: {one_line(rt, 220)}")
                    elif tid in spawn_ids:
                        tl.append(f"{hhmm}   <- result of {spawn_ids[tid]}: {len(rt)} chars, {rt.count(chr(10)) + 1} lines: {one_line(rt, 160)}")
            if any(b.get("type") == "tool_result" for b in bs):
                continue
            raw = text_of(rec)
            txt = REMINDER.sub("", raw).strip()
            if "<task-notification>" in raw or "<teammate-message" in raw:
                who = re.search(r"<task-id>(.*?)</task-id>", raw) or re.search(r'teammate_id="(.*?)"', raw)
                who_s = resolve(who.group(1)) if who else "?"
                n = len(handbacks) + 1
                handbacks.append(who_s)
                res = re.search(r"<result>(.*?)</result>", raw, re.S)
                main_handbacks[who_s] = res.group(1).strip() if res else raw
                (out_dir / "handbacks" / f"main-{n:02d}-from-{who_s}.md").write_text(raw)
                tl.append(f"{hhmm} HAND-BACK from {who_s}: {len(raw)} chars, {raw.count(chr(10)) + 1} lines -> handbacks/main-{n:02d}-from-{who_s}.md")
                continue
            if rec.get("isMeta") or not txt:
                continue
            user_prompts += 1
            tl.append(f"{hhmm} USER: {clip(txt, 1800)}")
        else:
            if not is_dup(rec, main_seen_msgs):
                u = usage_of(rec)
                main_usage.update(u)
                t5, t1 = cache_tiers(rec)
                main_tier5 += t5
                main_tier1 += t1
            for b in blocks(rec):
                if b.get("type") == "text" and b.get("text", "").strip():
                    tl.append(f"{hhmm} ASSISTANT: {clip(b['text'], 500)}")
                elif b.get("type") == "tool_use":
                    name, inp = b.get("name", "?"), b.get("input") or {}
                    main_tools[name] += 1
                    if name in ("Agent", "Task", "SendMessage"):
                        target = resolve(inp.get("name") or inp.get("to")) if name == "SendMessage" else (inp.get("name") or inp.get("subagent_type") or "agent")
                        spawn_ids[b["id"]] = f"{name}->{target}"
                        brief_n += 1
                        body = str(inp.get("prompt") or inp.get("message") or "")
                        (out_dir / "briefs" / f"main-{brief_n:02d}-{name}-{re.sub(r'[^A-Za-z0-9]+', '_', str(target))[:30]}.md").write_text(body)
                        tl.append(f"{hhmm} {tool_summary(b)}  -> briefs/main-{brief_n:02d}-*")
                    else:
                        if name == "Bash" and TEST_CMD.search(str(inp.get("command", ""))):
                            main_test_runs += 1
                            tl.append(f"{hhmm}   [main ran test/lint] {tool_summary(b)}")
                        elif name in ("AskUserQuestion", "Skill"):
                            tl.append(f"{hhmm}   {tool_summary(b)}")
                        elif name == "Bash" and re.search(r"\bgit (commit|push|add)\b", str(inp.get("command", ""))):
                            tl.append(f"{hhmm}   {tool_summary(b)}")
    (out_dir / "main-timeline.md").write_text(
        f"# Main-session timeline ({sid})\n\nUser prompts in full (up to 1800 chars), assistant text clipped, tool calls as one-liners, "
        "Agent/SendMessage briefs saved under briefs/, hand-backs under handbacks/.\n\n" + "\n".join(tl) + "\n"
    )

    # ---- subagents ----
    rows = [r for r in (digest_subagent(a, since, out_dir, main_handbacks) for a in agents.values()) if r]
    rows.sort(key=lambda r: r["start"])
    idx = [
        f"# Pipeline review digest: session {sid}",
        f"- source: {session}",
        f"- window (UTC): {utc(first_ts, '%Y-%m-%d %H:%M')} -> {utc(last_ts)}"
        + (f" (filtered since {args.since})" if args.since else ""),
        f"- main session: {user_prompts} user prompts, tokens out {fmt_k(main_usage['out'])}, cache-create {fmt_k(main_usage['cache_create'])} (5m {fmt_k(main_tier5)} / 1h {fmt_k(main_tier1)}), cache-read {fmt_k(main_usage['cache_read'])}",
        f"- main-session test/lint/tsc invocations: {main_test_runs} (a count only; see main-timeline.md for why each ran: a gate, a hook, or a double-check of a subagent)",
        f"- main tool calls: " + ", ".join(f"{k}×{v}" for k, v in main_tools.most_common(12)),
        f"- subagents: {len(rows)}",
        "",
        "## Read order",
        "1. This table. 2. `main-timeline.md` (the user's decisions and corrections are the USER lines). 3. `agents/<label>.md` for the stages that look expensive or odd. 4. `briefs/` and `handbacks/` for the exact text. 5. Raw JSONL (paths below) only to settle a specific question; grep, do not read whole files.",
        "",
        "## Subagents (chronological)",
        "| agent | stage type | model | turns | wall | out | cache-create (5m / 1h) | cache-read | cold turns | tests | stalls | errors | hand-back lines | brief chars |",
        "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|",
        *(
            f"| {r['label']} | {r['type']} | {r['model']} | {r['turns']} | {fmt_dur(r['dur'])} | {fmt_k(r['out'])} | {fmt_k(r['cache_create'])} ({fmt_k(r['tier5'])} / {fmt_k(r['tier1'])}) | {fmt_k(r['cache_read'])} | {r['cold_turns']} | {r['tests']} | {r['stalls']} | {r['errors']} | {r['handback_lines']} | {r['brief_chars']} |"
            for r in rows
        ),
        "",
        "## Raw sources (grep only)",
        f"- main: {session}",
        *(f"- {a['label']}: {a['path']}" for a in agents.values()),
    ]
    (out_dir / "INDEX.md").write_text("\n".join(idx) + "\n")
    print(out_dir / "INDEX.md")


if __name__ == "__main__":
    main()
