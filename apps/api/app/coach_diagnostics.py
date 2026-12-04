"""Allowlisted diagnostics for Gemini API errors. Never log provider payloads."""

import re
from collections.abc import Mapping

from google.genai import errors

_STATUSES = {
    "INVALID_ARGUMENT",
    "FAILED_PRECONDITION",
    "UNAUTHENTICATED",
    "PERMISSION_DENIED",
    "NOT_FOUND",
    "RESOURCE_EXHAUSTED",
    "DEADLINE_EXCEEDED",
    "UNAVAILABLE",
    "INTERNAL",
    "UNKNOWN",
}
# These are summaries of known provider errors. Unmatched messages can echo
# arbitrary input or credentials, so emit a fixed placeholder for them.
_MESSAGES = (
    (
        r"too many states|too complex|too many constraints",
        "Structured output schema is too complex",
    ),
    (
        r"unknown name|cannot find field|unknown field",
        "Request contains an unknown field",
    ),
    (r"invalid json payload", "Request contains invalid JSON"),
    (
        r"thinking.*(?:not supported|unsupported|invalid)",
        "Thinking configuration is unsupported",
    ),
    (r"reported as leaked", "API key was reported as leaked"),
    (
        r"api.key.{0,35}(?:not valid|invalid|expired|blocked)|api_key_(?:invalid|expired|service_blocked)",
        "API key is invalid, expired or blocked",
    ),
    (
        r"location is not supported|unsupported location",
        "API access is unavailable in this location",
    ),
    (r"billing|billed", "Provider requires an active billing configuration"),
    (r"quota|rate limit", "Provider quota or rate limit was reached"),
    (r"permission denied|does not have permission", "Provider denied access"),
    (
        r"not found|not supported for generatecontent",
        "Model or endpoint is unavailable",
    ),
    (
        r"unsupported|not supported|not allowed",
        "Request contains an unsupported setting",
    ),
    (r"invalid argument|invalid value", "Request contains an invalid value"),
)
_FIELD = re.compile(
    r"\b(?:generation_config|generationConfig|response_json_schema|responseJsonSchema|"
    r"response_schema|responseSchema|response_mime_type|responseMimeType|"
    r"additionalProperties|minLength|maxLength|uniqueItems|properties|required|items|enum|"
    r"summary|reason|strategies|focus_skill|strategy_ids|summary_id|reason_id|"
    r"thinking_config|thinkingConfig|thinking_level|thinkingLevel|"
    r"max_output_tokens|maxOutputTokens|candidate_count|candidateCount|"
    r"system_instruction|systemInstruction|contents|model)\b"
)


_DEADLINE = re.compile(
    r"set deadline (\d{1,3})s is too short\. minimum allowed deadline is (\d{1,3})s\b",
    re.IGNORECASE,
)


def provider_diagnostic(error: errors.APIError) -> dict:
    envelope = error.details if isinstance(error.details, Mapping) else {}
    body = envelope.get("error", envelope)
    details = body.get("details", []) if isinstance(body, Mapping) else []
    message = error.message if isinstance(error.message, str) else ""
    texts = [message]
    field_paths = []
    for detail in details if isinstance(details, list) else []:
        if not isinstance(detail, Mapping):
            continue
        reason = detail.get("reason")
        if isinstance(reason, str):
            texts.append(reason)
        violations = detail.get("fieldViolations", [])
        for violation in violations if isinstance(violations, list) else []:
            if not isinstance(violation, Mapping):
                continue
            if isinstance(path := violation.get("field"), str):
                fields = ".".join(_FIELD.findall(path))
                if fields and fields not in field_paths:
                    field_paths.append(fields)
            if isinstance(description := violation.get("description"), str):
                texts.append(description)
    status = (
        error.status
        if isinstance(error.status, str) and error.status in _STATUSES
        else "UNKNOWN"
    )
    combined = "\n".join(texts)
    if match := _DEADLINE.search(combined):
        actual, minimum = match.groups()
        return {
            "http_code": error.code if type(error.code) is int else None,
            "status": status,
            "message": f"Provider deadline {actual}s is below the {minimum}s minimum",
            "fields": ["X-Server-Timeout"],
        }
    if not field_paths:
        field_paths = list(dict.fromkeys(_FIELD.findall(combined)))
    return {
        "http_code": error.code if type(error.code) is int else None,
        "status": status,
        "message": next(
            (
                safe
                for pattern, safe in _MESSAGES
                if re.search(pattern, combined, re.IGNORECASE)
            ),
            "Provider message omitted",
        ),
        "fields": field_paths[:6],
    }
