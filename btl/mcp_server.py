"""Zero-dependency stdio JSON-RPC 2.0 MCP server for Between the Lines (`btl`)."""

from __future__ import annotations

import hashlib
import json
import sys
from collections.abc import Callable
from pathlib import Path
from typing import Any

from btl import __version__
from btl.service import (
    compact_payload,
    get_embedder,
    run_analyze_claims,
    run_check_translation,
    run_cluster_origins,
    run_diff_editions,
    run_extract_and_rank,
)

SERVER_NAME = "btl"

# SEP-2640 Skills over MCP: serve the installed between-the-lines Agent Skill
# next to the tools, so hosts with the skills extension can load it from the
# server instead of a separately installed copy. Files are read fresh on each
# call (bounded), so the served copy always matches the installed skill.
SKILL_NAME = "between-the-lines"
SKILL_DIR = Path.home() / ".agents" / "skills" / SKILL_NAME
SKILL_FILES = ("SKILL.md", "references/details.md")
SKILLS_EXTENSION = "io.modelcontextprotocol/skills"


def _skill_frontmatter(text: str) -> dict[str, str]:
    meta: dict[str, str] = {}
    lines = text.splitlines()
    if not lines or lines[0].strip() != "---":
        return meta
    for line in lines[1:]:
        if line.strip() == "---":
            break
        key, sep, value = line.partition(":")
        if sep and key.strip() in ("name", "description"):
            meta[key.strip()] = value.strip()
    return meta


def _skill_manifest() -> list[dict[str, Any]]:
    manifest: list[dict[str, Any]] = []
    for rel in SKILL_FILES:
        path = SKILL_DIR / rel
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        manifest.append(
            {
                "path": rel,
                "uri": f"skill://{SKILL_NAME}/{rel}",
                "sha256": hashlib.sha256(raw).hexdigest(),
                "size": len(raw),
            }
        )
    return manifest


def _skill_resources() -> list[dict[str, Any]]:
    """SEP-2640 resources[] shape: uri + sha256:-prefixed digest + size."""
    resources: list[dict[str, Any]] = []
    for rel in SKILL_FILES:
        path = SKILL_DIR / rel
        try:
            raw = path.read_bytes()
        except OSError:
            continue
        resources.append(
            {
                "uri": f"skill://{SKILL_NAME}/{rel}",
                "digest": "sha256:" + hashlib.sha256(raw).hexdigest(),
                "size": len(raw),
            }
        )
    return resources


def _skill_entry() -> dict[str, Any] | None:
    skill_md = SKILL_DIR / "SKILL.md"
    try:
        text = skill_md.read_text(encoding="utf-8")
    except OSError:
        return None
    meta = _skill_frontmatter(text)
    name = meta.get("name") or SKILL_NAME
    description = meta.get("description") or ""
    return {
        "uri": f"skill://{name}/SKILL.md",
        "frontmatter": {"name": name, "description": description},
        "resources": _skill_resources(),
    }


def _skill_files() -> list[dict[str, Any]]:
    files: list[dict[str, Any]] = []
    for rel in SKILL_FILES:
        path = SKILL_DIR / rel
        try:
            content = path.read_text(encoding="utf-8")
        except OSError:
            continue
        files.append({"path": rel, "uri": f"skill://{SKILL_NAME}/{rel}", "content": content})
    return files

TOOL_SPECS: list[dict[str, Any]] = [
    {
        "name": "check_translation",
        "description": (
            "Audit EN/VI/KO translation pairs for number/scale mismatches, dropped negations, "
            "modality shifts, legal-stage elevation, attribution loss, and unanchored quotes."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "source_text": {"type": "string", "description": "Single source passage"},
                "translation_text": {"type": "string", "description": "Single translated passage"},
                "source_language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                "target_language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                "source_quote": {"type": "string"},
                "translation_quote": {"type": "string"},
                "pairs": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "pair_id": {"type": "string"},
                            "source_text": {"type": "string"},
                            "translation_text": {"type": "string"},
                            "source_language": {
                                "type": "string",
                                "enum": ["en", "vi", "ko", "auto"],
                            },
                            "target_language": {
                                "type": "string",
                                "enum": ["en", "vi", "ko", "auto"],
                            },
                            "source_quote": {"type": "string"},
                            "translation_quote": {"type": "string"},
                        },
                        "required": ["source_text", "translation_text"],
                    },
                },
            },
            "additionalProperties": False,
        },
    },
    {
        "name": "analyze_claims",
        "description": (
            "Segment EN/VI/KO text, extract modality/legal/number/date/negation facets, "
            "verify candidate claim grounding, and check multilingual search queries."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "text": {"type": "string"},
                "language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                "claims": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "source_quote": {"type": "string"},
                            "standalone_claim": {"type": "string"},
                            "segment_ids": {"type": "array", "items": {"type": "string"}},
                            "entities": {"type": "array", "items": {"type": "string"}},
                            "dates": {"type": "array", "items": {"type": "string"}},
                            "numbers": {"type": "array", "items": {"type": "string"}},
                            "attribution": {"type": "string"},
                        },
                        "required": ["source_quote", "standalone_claim"],
                    },
                },
                "queries": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "language": {"type": "string", "enum": ["en", "vi", "ko"]},
                            "exact_query": {"type": "string"},
                            "context_query": {"type": "string"},
                        },
                        "required": ["language", "exact_query"],
                    },
                },
                "max_segments": {"type": "integer", "minimum": 1, "maximum": 200},
            },
            "required": ["text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "diff_editions",
        "description": (
            "Compare two versions of an article, policy, or statute across numbers, dates, "
            "negations, names, modality, legal state, and terminology with SHA-256 hashes."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "before_text": {"type": "string"},
                "after_text": {"type": "string"},
                "before_language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                "after_language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
            },
            "required": ["before_text", "after_text"],
            "additionalProperties": False,
        },
    },
    {
        "name": "cluster_origins",
        "description": (
            "Group EN/VI/KO sources sharing a credited wire/org alias, acronym, near-duplicate "
            "text, or optional E5 similarity so syndication does not inflate independence."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "items": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "id": {"type": "string"},
                            "url": {"type": "string"},
                            "publisher": {"type": "string"},
                            "credited_origin": {"type": "string"},
                            "language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                            "excerpt": {"type": "string"},
                            "title": {"type": "string"},
                        },
                    },
                },
                "use_embeddings": {"type": "boolean"},
                "emit_research_ledger": {"type": "boolean"},
                "origin_ids_by_member": {"type": "object"},
            },
            "required": ["items"],
            "additionalProperties": False,
        },
    },
    {
        "name": "extract_and_rank",
        "description": (
            "Fetch public HTML URLs safely (SSRF-guarded) or ingest supplied text, chunk "
            "EN/VI/KO passages with offsets, and rank top excerpts with publisher caps."
        ),
        "inputSchema": {
            "type": "object",
            "properties": {
                "claim": {"type": "string"},
                "claim_language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                "urls": {"type": "array", "items": {"type": "string"}, "maxItems": 12},
                "documents": {
                    "type": "array",
                    "items": {
                        "type": "object",
                        "properties": {
                            "url": {"type": "string"},
                            "title": {"type": "string"},
                            "publisher": {"type": "string"},
                            "published_at": {"type": "string"},
                            "text": {"type": "string"},
                            "language": {"type": "string", "enum": ["en", "vi", "ko", "auto"]},
                        },
                        "required": ["text"],
                    },
                },
                "input_url": {"type": "string"},
                "limit": {"type": "integer", "minimum": 1, "maximum": 20},
                "per_publisher": {"type": "integer", "minimum": 1, "maximum": 5},
                "use_embeddings": {"type": "boolean"},
                "emit_research_ledger_packet": {"type": "boolean"},
                "wave": {"type": "integer", "minimum": 1},
                "lane": {"type": "string"},
                "claim_kind": {"type": "string"},
            },
            "required": ["claim"],
            "additionalProperties": False,
        },
    },
]

TOOL_HANDLERS: dict[str, Callable[[dict[str, Any]], dict[str, Any]]] = {
    "check_translation": run_check_translation,
    "analyze_claims": run_analyze_claims,
    "diff_editions": run_diff_editions,
    "cluster_origins": run_cluster_origins,
    "extract_and_rank": run_extract_and_rank,
}


SUPPORTED_PROTOCOLS = ["2026-07-28", "2025-11-25", "2025-06-18", "2024-11-05"]
NEW_PROTOCOL = "2026-07-28"


def _is_new_protocol(msg: dict[str, Any]) -> bool:
    """True when the request carries the 2026-07-28 per-request _meta version."""
    params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
    meta = params.get("_meta") if isinstance(params.get("_meta"), dict) else {}
    return meta.get("io.modelcontextprotocol/protocolVersion") == NEW_PROTOCOL


def handle_message(msg: dict[str, Any]) -> dict[str, Any] | None:
    """Process one JSON-RPC 2.0 request and return a response dict (or None for notifications).

    Dual support: legacy initialize handshake (unchanged) and the
    2026-07-28 stateless core (server/discover, per-request _meta, no
    handshake required). This server keeps no per-connection state, so
    stateless requests work exactly like legacy ones after initialize.
    """
    has_id = "id" in msg and msg["id"] is not None
    req_id = msg.get("id")
    method = msg.get("method") if isinstance(msg.get("method"), str) else ""
    new_protocol = _is_new_protocol(msg)

    if not has_id:
        return None

    if method == "initialize":
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        requested = params.get("protocolVersion")
        protocol = requested if isinstance(requested, str) and requested else "2024-11-05"
        return _result(
            req_id,
            {
                "protocolVersion": protocol,
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {},
                    "extensions": {SKILLS_EXTENSION: {}},
                },
                "serverInfo": {"name": SERVER_NAME, "version": __version__},
            },
        )

    if method == "ping":
        return _result(req_id, {})

    if method == "server/discover":
        return _result(
            req_id,
            {
                "resultType": "complete",
                "supportedVersions": SUPPORTED_PROTOCOLS,
                "capabilities": {
                    "tools": {"listChanged": False},
                    "resources": {},
                    "extensions": {SKILLS_EXTENSION: {}},
                },
                "_meta": {
                    "io.modelcontextprotocol/serverInfo": {
                        "name": SERVER_NAME,
                        "version": __version__,
                    }
                },
                "ttlMs": 60000,
                "cacheScope": "private",
            },
        )

    if method == "skills/list":
        entry = _skill_entry()
        list_result: dict[str, Any] = {
            "resultType": "complete",
            "skills": [entry] if entry else [],
        }
        if new_protocol:
            list_result.update({"ttlMs": 60000, "cacheScope": "private"})
        return _result(req_id, list_result)

    if method == "skills/get":
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        wanted = str(params.get("uri") or params.get("name") or params.get("skill") or "")
        entry = _skill_entry()
        accepted = {SKILL_NAME, f"skill://{SKILL_NAME}", f"skill://{SKILL_NAME}/SKILL.md"}
        if entry is None or (wanted and wanted not in accepted):
            return _error(req_id, -32602, f"Unknown skill: {wanted}")
        return _result(
            req_id,
            {"resultType": "complete", "skill": entry, "files": _skill_files()},
        )

    if method == "resources/list":
        resources = [
            {
                "uri": f["uri"],
                "name": f["path"],
                "mimeType": "text/markdown",
                "size": len(f["content"].encode("utf-8")),
            }
            for f in _skill_files()
        ]
        list_result: dict[str, Any] = {"resources": resources}
        if new_protocol:
            list_result.update({"resultType": "complete", "ttlMs": 60000, "cacheScope": "private"})
        return _result(req_id, list_result)

    if method == "resources/templates/list":
        templates_result: dict[str, Any] = {"resourceTemplates": []}
        if new_protocol:
            templates_result.update({"resultType": "complete", "ttlMs": 60000, "cacheScope": "private"})
        return _result(req_id, templates_result)

    if method == "resources/read":
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        uri = str(params.get("uri") or "")
        for f in _skill_files():
            if f["uri"] == uri:
                read_result: dict[str, Any] = {
                    "contents": [{"uri": uri, "mimeType": "text/markdown", "text": f["content"]}]
                }
                if new_protocol:
                    read_result["resultType"] = "complete"
                return _result(req_id, read_result)
        return _error(req_id, -32602, f"Unknown resource: {uri}")

    if method == "tools/list":
        result: dict[str, Any] = {"tools": TOOL_SPECS}
        if new_protocol:
            result.update({"resultType": "complete", "ttlMs": 60000, "cacheScope": "private"})
        return _result(req_id, result)

    if method == "tools/call":
        params = msg.get("params") if isinstance(msg.get("params"), dict) else {}
        tool_name = str(params.get("name") or "")
        handler = TOOL_HANDLERS.get(tool_name)
        if handler is None:
            return _error(req_id, -32602, f"Unknown tool: {tool_name}")
        raw_args = params.get("arguments")
        if raw_args is None:
            arguments: dict[str, Any] = {}
        elif isinstance(raw_args, dict):
            arguments = raw_args
        else:
            bad_args: dict[str, Any] = {
                "content": [{"type": "text", "text": "Tool arguments must be a JSON object."}],
                "isError": True,
            }
            if new_protocol:
                bad_args["resultType"] = "complete"
            return _result(req_id, bad_args)
        try:
            raw_out = handler(arguments)
            bounded = compact_payload(raw_out)
            ok_result: dict[str, Any] = {
                "content": [
                    {"type": "text", "text": json.dumps(bounded, ensure_ascii=False)}
                ]
            }
            if new_protocol:
                ok_result["resultType"] = "complete"
            return _result(req_id, ok_result)
        except Exception as error:
            err_result: dict[str, Any] = {
                "content": [{"type": "text", "text": str(error)}],
                "isError": True,
            }
            if new_protocol:
                err_result["resultType"] = "complete"
            return _result(req_id, err_result)

    return _error(req_id, -32601, f"Method not found: {method}")


def main() -> int:
    for line in sys.stdin:
        trimmed = line.strip()
        if not trimmed:
            continue
        try:
            msg = json.loads(trimmed)
            if not isinstance(msg, dict):
                _send(_error(None, -32600, "Invalid Request"))
                continue
        except json.JSONDecodeError:
            _send(_error(None, -32700, "Parse error"))
            continue

        response = handle_message(msg)
        if response is not None:
            _send(response)
        get_embedder().maybe_unload_idle()
    return 0


def _result(req_id: Any, result: dict[str, Any]) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "result": result}


def _error(req_id: Any, code: int, message: str) -> dict[str, Any]:
    return {"jsonrpc": "2.0", "id": req_id, "error": {"code": code, "message": message}}


def _send(payload: dict[str, Any]) -> None:
    sys.stdout.write(json.dumps(payload, ensure_ascii=False) + "\n")
    sys.stdout.flush()


if __name__ == "__main__":
    raise SystemExit(main())
