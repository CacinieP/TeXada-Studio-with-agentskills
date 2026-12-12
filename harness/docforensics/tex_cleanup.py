"""Document-level conservative TeX cleanup inspection and source-preservation guard.

Detects and validates fixes for:
1. Zero-width format noise (``\\ufeff``, ``\\u200b``, ``\\u200c``, ``\\u200d``) outside
   comments, opaque blocks, and math spans;
2. Unclosed single-line prose/section brace commands (``\\section{...``, ``\\textbf{...``, etc.);
3. Unclosed common prose environments (``itemize``, ``enumerate``, ``center``, ``quote``, etc.).

All prose text, author comments, opaque code blocks, and math bodies remain
authoritative and may never be altered or deleted by a cleanup candidate.
"""

from bisect import bisect_right
from functools import lru_cache
import re

from .tex_context import (
    OPAQUE_ENVIRONMENTS,
    _DEFINITIONS,
    _ENVIRONMENT,
    _balanced_end,
    _command,
    _line_end,
    _skip_definition,
    _skip_opaque,
    _skip_verb,
    analyze_math,
    mask_opaque,
)

MAX_CLEANUP_CHARS = 262144
ZERO_WIDTH_CHARS = frozenset({"\ufeff", "\u200b", "\u200c", "\u200d"})
PROSE_BRACE_COMMANDS = frozenset({
    "section", "subsection", "subsubsection",
    "title", "author",
    "textbf", "textit", "emph",
})
PROSE_ENVIRONMENTS = frozenset({
    "itemize", "enumerate", "description",
    "center", "flushleft", "flushright",
    "quote", "quotation", "abstract",
})


def _line_starts(text):
    return [0] + [idx + 1 for idx, ch in enumerate(text) if ch == "\n"]


def _line_of(starts, offset):
    return bisect_right(starts, offset)


# Literal pairing becomes uncertain after these commands. Definitions that
# supply structural tokens are also barriers, even when called under an alias.
_PAIR_BARRIERS = frozenset({
    "input", "include", "subfile", "import", "subimport", "endinput",
    "catcode", "string", "detokenize", "scantokens", "csname", "let", "futurelet", "newif",
    "else", "or", "fi", "DefineVerbatimEnvironment", "lstnewenvironment",
})
_STRUCTURAL_BODY = re.compile(r"\\(?:begin|end|begingroup|endgroup|catcode|csname)(?![A-Za-z@])")


def _scan_protected(content, math_report):
    """Mark comments, raw/opaque regions, definitions, and math spans as protected."""
    protected = bytearray(len(content))
    comments = []
    pair_limit = len(content)
    cursor = 0
    while cursor < len(content):
        start, end = cursor, None
        if content[cursor] == "%":
            end = _line_end(content, cursor)
            comments.append(content[start:end])
        elif content[cursor] == "\\":
            command, after = _command(content, cursor)
            if command.startswith("if") or command in _PAIR_BARRIERS:
                pair_limit = min(pair_limit, cursor)
            if command == "verb":
                end, _ = _skip_verb(content, after)
            elif command in _DEFINITIONS:
                def_end, valid = _skip_definition(content, cursor, command, after)
                if valid or def_end > after:
                    end = def_end
                if not valid or _STRUCTURAL_BODY.search(content, after, def_end):
                    pair_limit = min(pair_limit, cursor)
            elif command == "begin":
                match = _ENVIRONMENT.match(content, cursor)
                if match and match.group(2) in OPAQUE_ENVIRONMENTS:
                    end, _ = _skip_opaque(content, match.end(), match.group(2))
            if end is None:
                cursor = after
                continue
        if end is None:
            cursor += 1
            continue
        for pos in range(start, min(end, len(content))):
            if content[pos] not in "\r\n":
                protected[pos] = 1
        cursor = max(end, start + 1)

    for node in math_report["nodes"]:
        for pos in range(node["start"], min(node["end"], len(content))):
            protected[pos] = 1
    for diag in math_report["diagnostics"]:
        if diag.get("code") in {"unclosed_math", "mismatched_environment"}:
            for pos in range(diag["start"], len(content)):
                protected[pos] = 1
    return protected, comments, pair_limit


def _protected_mask(content, math_report):
    protected, comments, _ = _scan_protected(content, math_report)
    return protected, comments


def _line_code_end(content, offset):
    """Return the end offset of non-comment code on the line starting at ``offset``."""
    limit = _line_end(content, offset)
    if limit > offset and content[limit - 1] == "\r":
        limit -= 1
    cursor = offset
    while cursor < limit:
        ch = content[cursor]
        if ch == "\\":
            command, after = _command(content, cursor)
            if command == "verb":
                after, _ = _skip_verb(content, after)
            cursor = max(after, cursor + 1)
            continue
        if ch == "%":
            return cursor
        cursor += 1
    return limit


def _command_brace_start_same_line(content, protected, after):
    line_limit = _line_end(content, after)
    cursor = after
    if cursor < line_limit and not protected[cursor] and content[cursor] == "*":
        cursor += 1
    while cursor < line_limit and not protected[cursor] and content[cursor] in " \t":
        cursor += 1
    while cursor < line_limit and not protected[cursor] and content[cursor] == "[":
        end = _balanced_end(content, cursor, "[", "]")
        if end is None or end > line_limit:
            return None
        cursor = end
        while cursor < line_limit and not protected[cursor] and content[cursor] in " \t":
            cursor += 1
    if cursor < line_limit and not protected[cursor] and content[cursor] == "{":
        return cursor
    return None


def inspect_tex_cleanup(content):
    """Inspect ``content`` for conservative format noise or unclosed prose structures."""
    empty = {
        "problems": [],
        "structure_problems": [],
        "zero_width_offsets": [],
        "unclosed_commands": [],
        "unclosed_environments": [],
        "brace_balanced": False,
        "env_balanced": False,
    }
    if not isinstance(content, str) or not content or len(content) > MAX_CLEANUP_CHARS:
        return empty
    if any((ord(ch) < 32 and ch not in "\n\r\t") or ord(ch) == 127 for ch in content):
        return empty

    math_report = analyze_math(content)
    protected, _, pair_limit = _scan_protected(content, math_report)
    starts = _line_starts(content)

    zero_width_offsets = [
        idx for idx, ch in enumerate(content)
        if not protected[idx] and ch in ZERO_WIDTH_CHARS
    ]

    def location(offset):
        line = _line_of(starts, offset)
        # Monaco positions count UTF-16 code units, including astral characters.
        prefix = content[starts[line - 1]:offset]
        return {"line": line, "column": 1 + len(prefix.encode("utf-16-le", "surrogatepass")) // 2}

    first_env_error = None
    first_extra_group = None
    group_depth = 0
    document_ended = False
    brace_stack = []
    brace_negative = False
    env_stack = []
    unclosed_envs = []
    env_mismatch = False
    other_unclosed_env = False

    cursor = 0
    while cursor < len(content):
        if protected[cursor]:
            cursor += 1
            continue
        ch = content[cursor]
        if ch == "\\":
            unknown_group = bool(brace_stack and brace_stack[-1]["command"] is None)
            env_match = _ENVIRONMENT.match(content, cursor)
            if env_match and not any(protected[pos] for pos in range(cursor, env_match.end())):
                direction, raw_name = env_match.groups()
                name = raw_name.strip()
                # A braced macro argument may be stored or discarded by its
                # caller; the enclosed tokens need not execute at this point.
                if unknown_group or not re.fullmatch(r"[A-Za-z0-9@*_.:-]+", raw_name):
                    pair_limit = min(pair_limit, cursor)
                if direction == "begin":
                    env_stack.append({
                        "name": name,
                        "line": _line_of(starts, cursor),
                        "offset": cursor,
                    })
                else:
                    if env_stack and env_stack[-1]["name"] == name:
                        env_stack.pop()
                        if name == "document":
                            document_ended = True
                    else:
                        if not document_ended and cursor < pair_limit and first_env_error is None:
                            first_env_error = (cursor, name, env_stack[-1] if env_stack else None)
                        match_idx = next(
                            (idx for idx in range(len(env_stack) - 1, -1, -1)
                             if env_stack[idx]["name"] == name),
                            None,
                        )
                        if (match_idx is not None
                                and all(item["name"] in PROSE_ENVIRONMENTS
                                        for item in env_stack[match_idx + 1:])):
                            for item in reversed(env_stack[match_idx + 1:]):
                                unclosed_envs.append(item)
                            del env_stack[match_idx:]
                        else:
                            env_mismatch = True
                cursor = env_match.end()
                continue

            command, after = _command(content, cursor)
            if command in {"begin", "end"}:
                # Computed name or an argument outside the literal grammar.
                pair_limit = min(pair_limit, cursor)
            elif unknown_group and command in {"begingroup", "endgroup"}:
                pair_limit = min(pair_limit, cursor)
            elif cursor < pair_limit and command == "begingroup":
                group_depth += 1
            elif not document_ended and cursor < pair_limit and command == "endgroup":
                if group_depth:
                    group_depth -= 1
                elif first_extra_group is None:
                    first_extra_group = cursor
            if command in PROSE_BRACE_COMMANDS:
                brace_pos = _command_brace_start_same_line(content, protected, after)
                if brace_pos is not None:
                    brace_stack.append({
                        "command": command,
                        "line": _line_of(starts, cursor),
                        "offset": cursor,
                        "brace_offset": brace_pos,
                        "line_code_end": _line_code_end(content, brace_pos + 1),
                    })
                    cursor = brace_pos + 1
                    continue
            cursor = max(after, cursor + 1)
            continue

        if ch == "{":
            brace_stack.append({
                "command": None,
                "line": _line_of(starts, cursor),
                "offset": cursor,
                "brace_offset": cursor,
            })
        elif ch == "}":
            if brace_stack:
                brace_stack.pop()
            else:
                brace_negative = True
        cursor += 1

    for item in reversed(env_stack):
        if item["name"] in PROSE_ENVIRONMENTS:
            unclosed_envs.append(item)
        else:
            other_unclosed_env = True

    unclosed_envs.sort(key=lambda item: item["offset"])

    unclosed_tail_diagnostics = [
        diag for diag in math_report["diagnostics"]
        if diag.get("code") in {"unclosed_math", "mismatched_environment"}
    ]
    unclosed_commands = []
    if (not brace_negative
            and not unclosed_tail_diagnostics
            and brace_stack
            and all(item["command"] in PROSE_BRACE_COMMANDS
                    and content[item["brace_offset"] + 1:item["line_code_end"]].strip()
                    for item in brace_stack)):
        unclosed_commands = list(brace_stack)

    problems = []
    if zero_width_offsets:
        first_line = _line_of(starts, zero_width_offsets[0])
        problems.append({
            "id": f"c-{first_line:03d}-zwsp",
            "type": "cleanup",
            "kind": "zero_width_noise",
            "line": first_line,
            "count": len(zero_width_offsets),
            "status": "RETRY",
            "deterministic": True,
            "reason": "文档含零宽格式噪声字符，可安全清理",
        })
    if not brace_negative and unclosed_commands:
        for idx, item in enumerate(unclosed_commands, 1):
            problems.append({
                "id": f"c-{item['line']:03d}-brace-{idx}",
                "type": "cleanup",
                "kind": "unclosed_command_brace",
                "command": item["command"],
                "line": item["line"],
                "status": "RETRY",
                "deterministic": False,
                "reason": f"命令 \\{item['command']} 缺少闭合右花括号，可尝试结构补全",
            })
    # A dynamic suffix can close an apparently open environment. Do not send
    # such openings down the existing cleanup repair path.
    repairable_envs = unclosed_envs if pair_limit == len(content) and not env_mismatch and not other_unclosed_env else []
    if repairable_envs:
        for idx, item in enumerate(repairable_envs, 1):
            problems.append({
                "id": f"c-{item['line']:03d}-env-{idx}",
                "type": "cleanup",
                "kind": "unclosed_environment",
                "environment": item["name"],
                "line": item["line"],
                "status": "RETRY",
                "deterministic": False,
                "reason": f"正文环境 {item['name']} 缺少闭合 \\end{{{item['name']}}}，可尝试结构补全",
            })

    structure = []
    if first_env_error:
        offset, name, opening = first_env_error
        if opening not in repairable_envs:
            problem = {"id": f"s-env-{offset}", "type": "structure", "kind": "unexpected_end",
                       "status": "NEEDS_HUMAN", **location(offset),
                       "reason": rf"结束命令 \end{{{name}}} 没有对应的开始环境"}
            if opening and opening["name"] != "document":
                expected = opening["name"]
                problem.update(kind="environment_mismatch", related=location(opening["offset"]),
                               reason=rf"遇到 \end{{{name}}} 时，当前环境 {expected} 仍需 \end{{{expected}}}")
            structure.append(problem)
    if first_extra_group is not None:
        structure.append({"id": f"s-group-{first_extra_group}", "type": "structure",
                          "kind": "unexpected_endgroup", "status": "NEEDS_HUMAN",
                          **location(first_extra_group), "reason": r"多余的 \endgroup，未找到对应的 \begingroup"})

    return {
        "problems": problems,
        "structure_problems": structure,
        "zero_width_offsets": zero_width_offsets,
        "unclosed_commands": unclosed_commands,
        "unclosed_environments": repairable_envs,
        "brace_balanced": not brace_negative and not brace_stack,
        "env_balanced": not env_mismatch and not other_unclosed_env and not unclosed_envs and not env_stack,
    }


def _strip_offsets(text, offsets):
    skip = set(offsets)
    if not skip:
        return text
    return "".join(ch for idx, ch in enumerate(text) if idx not in skip)


def strip_zero_width_candidate(content):
    """Strip zero-width format noise outside protected regions even when structural deficits coexist."""
    report = inspect_tex_cleanup(content)
    if not report["zero_width_offsets"]:
        return None
    return _strip_offsets(content, report["zero_width_offsets"])


def deterministic_cleanup_candidate(content):
    """Strip zero-width format noise outside protected regions when no structural closure is needed."""
    report = inspect_tex_cleanup(content)
    if not report["zero_width_offsets"]:
        return None
    if report["unclosed_commands"] or report["unclosed_environments"]:
        return None
    return _strip_offsets(content, report["zero_width_offsets"])


def _is_unescaped(text, pos):
    slashes = 0
    cursor = pos - 1
    while cursor >= 0 and text[cursor] == "\\":
        slashes += 1
        cursor -= 1
    return slashes % 2 == 0


def _decompose_cleanup(original, candidate):
    """Return ``(zw_offsets, insertions, reason, method)`` when valid, else ``(None, None, reason, None)``."""
    if not isinstance(original, str) or not original.strip():
        return None, None, "invalid_original", None
    if not isinstance(candidate, str) or not candidate.strip():
        return None, None, "invalid_candidate", None
    if len(candidate) > MAX_CLEANUP_CHARS:
        return None, None, "candidate_too_large", None
    if any((ord(ch) < 32 and ch not in "\n\r\t") or ord(ch) == 127 for ch in candidate):
        return None, None, "control_character_in_candidate", None
    if original == candidate:
        return None, None, "unchanged_candidate", None

    orig_report = inspect_tex_cleanup(original)
    if not orig_report["problems"]:
        return None, None, "no_cleanup_needed", None

    orig_math = analyze_math(original)
    cand_math = analyze_math(candidate)
    if ([(n["opening"], n["latex"], n["closing"]) for n in orig_math["nodes"]]
            != [(n["opening"], n["latex"], n["closing"]) for n in cand_math["nodes"]]
            or [d.get("code") for d in orig_math["diagnostics"]]
            != [d.get("code") for d in cand_math["diagnostics"]]):
        return None, None, "math_content_modified", None

    protected, orig_comments = _protected_mask(original, orig_math)
    _, cand_comments = _protected_mask(candidate, cand_math)
    if orig_comments != cand_comments:
        return None, None, "comment_modified", None

    zw_offsets = orig_report["zero_width_offsets"]
    zw_set = set(zw_offsets)
    base_chars = []
    base_to_orig = []
    for idx, ch in enumerate(original):
        if idx not in zw_set:
            base_chars.append(ch)
            base_to_orig.append(idx)
    base_to_orig.append(len(original))
    base = "".join(base_chars)

    need_braces = len(orig_report["unclosed_commands"])
    need_envs = tuple(item["name"] for item in orig_report["unclosed_environments"])

    if need_braces == 0 and not need_envs:
        if candidate != base:
            return None, None, "unauthorized_cleanup_change", None
        after_report = inspect_tex_cleanup(candidate)
        if after_report["problems"]:
            return None, None, "cleanup_incomplete", None
        return zw_offsets, (), "deterministic_cleanup", "strip_zero_width"

    if need_braces + len(need_envs) > 16:
        return None, None, "cleanup_deficit_too_large", None

    env_patterns = {
        env: re.compile(r"(?:\r?\n)?[ \t]*\\end\{" + re.escape(env) + r"\}(?:\r?\n)?")
        for env in set(need_envs)
    }
    tab_ranges = _tabular_ranges(original)

    def safe_insert_position(base_idx):
        orig_pos = base_to_orig[base_idx]
        if orig_pos > 0 and orig_pos < len(original) and protected[orig_pos - 1] and protected[orig_pos]:
            return False
        if not _is_unescaped(base, base_idx):
            return False
        for node in orig_math["nodes"]:
            if node["start"] < orig_pos < node["end"]:
                return False
        for tab_s, tab_e in tab_ranges:
            if tab_s < orig_pos < tab_e:
                return False
        return True

    @lru_cache(maxsize=16384)
    def dfs(i, j, rem_b, rem_envs):
        if rem_b == 0 and not rem_envs:
            return () if base[i:] == candidate[j:] else None
        min_extra = rem_b + sum(len(env) + 6 for env in rem_envs)
        if len(candidate) - j < (len(base) - i) + min_extra:
            return None
        if j < len(candidate) and safe_insert_position(i):
            if rem_b > 0 and candidate[j] == "}" and _is_unescaped(candidate, j):
                tail = dfs(i, j + 1, rem_b - 1, rem_envs)
                if tail is not None:
                    return ((j, j + 1, base_to_orig[i], "brace"),) + tail
            seen_envs = set()
            for idx_env, env in enumerate(rem_envs):
                if env in seen_envs:
                    continue
                seen_envs.add(env)
                match = env_patterns[env].match(candidate, j)
                if match:
                    rest_envs = rem_envs[:idx_env] + rem_envs[idx_env + 1:]
                    tail = dfs(i, match.end(), rem_b, rest_envs)
                    if tail is not None:
                        return ((j, match.end(), base_to_orig[i], "env"),) + tail
        if i < len(base) and j < len(candidate) and base[i] == candidate[j]:
            return dfs(i + 1, j + 1, rem_b, rem_envs)
        return None

    raw_insertions = dfs(0, 0, need_braces, need_envs)
    if raw_insertions is None:
        return None, None, "unauthorized_cleanup_change", None

    brace_insertions = sorted(
        (item for item in raw_insertions if item[3] == "brace"),
        key=lambda item: item[2],
    )
    if len(brace_insertions) != len(orig_report["unclosed_commands"]):
        return None, None, "unauthorized_cleanup_change", None
    for cmd_info, (_js, _je, orig_pos, _kind) in zip(orig_report["unclosed_commands"], brace_insertions):
        if not (cmd_info["brace_offset"] < orig_pos <= cmd_info["line_code_end"]):
            return None, None, "cross_line_command_closure", None
        if not original[cmd_info["brace_offset"] + 1:orig_pos].strip():
            return None, None, "empty_command_closure", None

    insertions = tuple((js, je, orig_pos) for js, je, orig_pos, _kind in raw_insertions)

    after_report = inspect_tex_cleanup(candidate)
    if after_report["problems"] or not after_report["brace_balanced"] or not after_report["env_balanced"]:
        return None, None, "cleanup_incomplete", None
    return zw_offsets, insertions, "structural_cleanup_repair", "structural_cleanup_insertion"


def _decompose_zero_width_only(original, candidate):
    """Validate deterministic zero-width-only stripping when structural deficits remain untouched."""
    if not isinstance(original, str) or not original.strip():
        return None, None, "invalid_original", None
    if not isinstance(candidate, str) or not candidate.strip():
        return None, None, "invalid_candidate", None
    if len(candidate) > MAX_CLEANUP_CHARS:
        return None, None, "candidate_too_large", None
    if any((ord(ch) < 32 and ch not in "\n\r\t") or ord(ch) == 127 for ch in candidate):
        return None, None, "control_character_in_candidate", None
    if original == candidate:
        return None, None, "unchanged_candidate", None
    orig_report = inspect_tex_cleanup(original)
    zw_offsets = orig_report["zero_width_offsets"]
    if not zw_offsets:
        return None, None, "no_zero_width_noise", None
    orig_math = analyze_math(original)
    cand_math = analyze_math(candidate)
    if ([(n["opening"], n["latex"], n["closing"]) for n in orig_math["nodes"]]
            != [(n["opening"], n["latex"], n["closing"]) for n in cand_math["nodes"]]
            or [d.get("code") for d in orig_math["diagnostics"]]
            != [d.get("code") for d in cand_math["diagnostics"]]):
        return None, None, "math_content_modified", None
    _, orig_comments = _protected_mask(original, orig_math)
    _, cand_comments = _protected_mask(candidate, cand_math)
    if orig_comments != cand_comments:
        return None, None, "comment_modified", None
    if candidate != _strip_offsets(original, zw_offsets):
        return None, None, "unauthorized_cleanup_change", None
    if inspect_tex_cleanup(candidate)["zero_width_offsets"]:
        return None, None, "cleanup_incomplete", None
    return zw_offsets, (), "deterministic_zero_width_cleanup", "strip_zero_width"


def assess_zero_width_cleanup(original, candidate):
    """Authorize conservative zero-width-only removal even when structural issues remain for human review."""
    _zw_offsets, _insertions, reason, method = _decompose_zero_width_only(original, candidate)
    if method is None:
        return {"allowed": False, "reason": reason, "method": "none"}
    return {"allowed": True, "reason": reason, "method": method}


def assess_cleanup_candidate(original, candidate):
    """Authorize only conservative zero-width stripping and/or exact structural closures."""
    zw_offsets, insertions, reason, method = _decompose_cleanup(original, candidate)
    if method is None:
        return {"allowed": False, "reason": reason, "method": "none"}
    return {"allowed": True, "reason": reason, "method": method}


def _tabular_ranges(content):
    masked = mask_opaque(content)
    ranges = []
    begin_re = re.compile(r"\\begin\s*\{tabular\}")
    end_re = re.compile(r"\\end\s*\{tabular\}")
    cursor = 0
    while cursor < len(masked):
        b_match = begin_re.search(masked, cursor)
        if not b_match:
            break
        e_match = end_re.search(masked, b_match.end())
        if e_match:
            ranges.append((b_match.start(), e_match.end()))
            cursor = e_match.end()
        else:
            ranges.append((b_match.start(), len(masked)))
            break
    return ranges


def cleanup_edits(original, candidate):
    """Build disjoint span edits ``(line, start, end, before, after, skill)`` transforming ``original`` into ``candidate``."""
    zw_offsets, insertions, _reason, method = _decompose_cleanup(original, candidate)
    if method is None:
        zw_offsets, insertions, _reason, method = _decompose_zero_width_only(original, candidate)
    if method is None:
        return []

    atomic = []
    for offset in zw_offsets:
        atomic.append((offset, offset + 1, ""))
    for j_start, j_end, orig_pos in insertions:
        atomic.append((orig_pos, orig_pos, candidate[j_start:j_end]))
    atomic.sort(key=lambda item: (item[0], item[1]))

    merged = []
    for s, e, text in atomic:
        if merged and s <= merged[-1][1]:
            prev_s, prev_e, prev_text = merged[-1]
            overlap_suffix = original[prev_e:max(prev_e, s)]
            merged[-1] = (prev_s, max(prev_e, e), prev_text + overlap_suffix + text)
        else:
            merged.append((s, e, text))

    starts = _line_starts(original)
    math_ranges = [(n["start"], n["end"]) for n in analyze_math(original)["nodes"]]
    forbidden = sorted(math_ranges + _tabular_ranges(original))

    def overlaps_forbidden(span_s, span_e):
        return any(f_s < span_e and span_s < f_e for f_s, f_e in forbidden)

    line_bounds = []
    for idx, l_start in enumerate(starts):
        next_start = starts[idx + 1] - 1 if idx + 1 < len(starts) else len(original)
        if next_start > l_start and original[next_start - 1] == "\r":
            next_start -= 1
        line_bounds.append((l_start, next_start))

    expanded = []
    for s, e, text in merged:
        line_no = _line_of(starts, min(s, max(len(original) - 1, 0)))
        l_start, l_end = line_bounds[line_no - 1]
        if l_start <= s and e <= l_end and not overlaps_forbidden(l_start, l_end):
            if expanded and expanded[-1]["start"] == l_start and expanded[-1]["end"] == l_end:
                prev = expanded[-1]
                rel_s = s - prev["_cursor"]
                prev["_pieces"].append(original[prev["_cursor"]:s])
                prev["_pieces"].append(text)
                prev["_cursor"] = e
            else:
                expanded.append({
                    "line": line_no,
                    "start": l_start,
                    "end": l_end,
                    "_pieces": [original[l_start:s], text],
                    "_cursor": e,
                })
        else:
            expanded.append({
                "line": line_no,
                "start": s,
                "end": e,
                "_pieces": [text],
                "_cursor": e,
            })

    edits = []
    for item in expanded:
        after_text = "".join(item["_pieces"]) + original[item["_cursor"]:item["end"]]
        before_text = original[item["start"]:item["end"]]
        if before_text != after_text:
            edits.append({
                "line": item["line"],
                "before": before_text,
                "after": after_text,
                "skill": "latex-cleanup",
                "start": item["start"],
                "end": item["end"],
            })

    rebuilt = original
    for edit in sorted(edits, key=lambda item: (item["start"], item["end"]), reverse=True):
        rebuilt = rebuilt[:edit["start"]] + edit["after"] + rebuilt[edit["end"]:]
    if rebuilt != candidate:
        edits = [{
            "line": _line_of(starts, min(s, max(len(original) - 1, 0))),
            "before": original[s:e],
            "after": text,
            "skill": "latex-cleanup",
            "start": s,
            "end": e,
        } for s, e, text in merged if original[s:e] != text]
    return edits
