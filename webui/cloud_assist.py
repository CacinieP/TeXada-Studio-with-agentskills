"""Optional, job-scoped second opinion for unresolved scalar formulas."""
import urllib.request

from docforensics.formula_repair import can_attempt_structural_repair
from docforensics.tex_context import extract_math
from docforensics.vlm import OpenAICompatibleProvider

MODEL = "MiniCPM5-15B-A2.5B"
BASE_URL = "https://api.modelbest.cn/v1"
MAX_FRAGMENTS = 3
MAX_CHARS = 512


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


class ModelBestFormulaProvider(OpenAICompatibleProvider):
    force_no_thinking = True

    def _system_prompt(self, loaded_skill=None):
        return (super()._system_prompt(loaded_skill)
                + " This second pass may only INSERT missing braces or paired LaTeX delimiters. "
                  "Keep the existing token sequence, including every delimiter command. "
                  "Use the visible matching delimiter as evidence. If grouping is ambiguous, abstain "
                  "by returning the original formula.")


def make_provider(api_key):
    return ModelBestFormulaProvider(BASE_URL, MODEL, skill_mode="off", max_tokens=1024,
                                    api_key=api_key, opener=urllib.request.build_opener(_NoRedirect()))


def propose(content, source, *, attempted_nodes, provider, verify, check_candidate, emit):
    """Match unchanged occurrences after local edits and send only their formula body."""
    original = extract_math(source)
    nodes = extract_math(content)
    edits, calls = [], 0
    if len(original) != len(nodes):
        return content, edits, calls
    for previous, node in zip(original, nodes):
        latex = node["latex"]
        if (not node["checkable"] or previous["latex"] != latex
                or (attempted_nodes is not None and previous["id"] not in attempted_nodes)
                or len(latex) > MAX_CHARS or not can_attempt_structural_repair(latex)):
            continue
        check = verify(latex)
        if check.get("status") != "RETRY":
            continue
        # emit also checks cancellation before contacting the external service.
        emit("CLOUD_FORMULA_START", node_id=previous["id"], model=MODEL, characters=len(latex))
        context = {"checker": {"status": "RETRY", "reason": check.get("reason", "")}}
        candidate = provider.repair_formula({"data": {"latex": latex, "repair_context": context}}, timeout=30)
        calls += 1
        trace = provider.last_trace
        reason = "model_abstained" if candidate == latex else trace.get("reason")
        complete = trace.get("finish_reason") == "stop"
        emit("CLOUD_FORMULA_RESULT", node_id=previous["id"], model=MODEL,
             reason=reason, complete=complete)
        if candidate and complete and candidate != latex:
            outcome = check_candidate(latex, candidate, node_id=previous["id"], attempt="cloud", emit=emit)
            if outcome["accepted"]:
                edits.append({"start": node["body_start"], "end": node["body_end"], "before": latex,
                              "after": candidate, "line": node["line"], "node_id": previous["id"],
                              "skill": "doc-formula-verify", "provider": MODEL})
        if calls >= MAX_FRAGMENTS or reason in {"http_error", "timeout", "network_error", "provider_error"}:
            break
    for edit in reversed(edits):
        content = content[:edit["start"]] + edit["after"] + content[edit["end"]:]
    return content, edits, calls
