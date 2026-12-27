#!/usr/bin/env python3
"""Fail-closed privacy scan for a release artifact."""

from __future__ import annotations

import argparse
import json
import re
import sys
import tarfile
import zipfile
from dataclasses import asdict, dataclass
from pathlib import Path, PurePosixPath
from typing import BinaryIO, Iterable, Iterator, Pattern


@dataclass(frozen=True)
class Entry:
    path: str
    data: bytes


@dataclass(frozen=True)
class Finding:
    severity: str
    kind: str
    path: str
    line: int | None
    evidence: str


TEXT_CHECKS: tuple[tuple[str, str, Pattern[str]], ...] = (
    ("high", "private key", re.compile(r"-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----")),
    ("high", "OpenAI-style secret", re.compile(r"\bsk-[A-Za-z0-9_-]{16,}\b")),
    ("high", "GitHub-style secret", re.compile(r"\bgh[pousr]_[A-Za-z0-9]{20,}\b")),
    ("high", "Google-style secret", re.compile(r"\bAIza[0-9A-Za-z_-]{20,}\b")),
    ("high", "AWS access key", re.compile(r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b")),
    ("high", "bearer token", re.compile(r"\bBearer\s+[A-Za-z0-9._~+/-]{16,}", re.IGNORECASE)),
    ("medium", "macOS home path", re.compile(r"/Users/[A-Za-z0-9._-]+/")),
    ("medium", "Linux home path", re.compile(r"/home/[A-Za-z0-9._-]+/")),
    ("medium", "Windows home path", re.compile(r"[A-Za-z]:\\Users\\[^\\\s]+\\", re.IGNORECASE)),
    ("medium", "email address", re.compile(r"\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b", re.IGNORECASE)),
)

SENSITIVE_FILE_CHECKS: tuple[tuple[str, Pattern[str]], ...] = (
    ("environment file", re.compile(r"(^|/)\.env$", re.IGNORECASE)),
    ("private key file", re.compile(r"(^|/)(?:id_rsa|id_ed25519|id_ecdsa|[^/]+\.(?:pem|key|p12|pfx))$", re.IGNORECASE)),
    (
        "memory or conversation data",
        re.compile(
            r"(^|/)(?:memory|memories|memory_store|scene|scenes|session|sessions|trace|traces|conversation|conversations)[^/]*\.(?:db|sqlite3?|jsonl?|ndjson)$",
            re.IGNORECASE,
        ),
    ),
)


def parse_args() -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Scan an exact release artifact for personal or private material.")
    parser.add_argument("artifact", type=Path, help="Directory, file, ZIP/wheel, or tar archive to scan")
    parser.add_argument("--personal-term", action="append", default=[], help="Personal name, alias, handle, path fragment, or phrase to flag")
    parser.add_argument("--allow-regex", action="append", default=[], help="Narrow regex allowed to match the full finding record")
    parser.add_argument("--max-bytes", type=int, default=2_000_000, help="Maximum bytes of any one file to inspect as text")
    parser.add_argument("--json", action="store_true", dest="as_json", help="Emit JSON")
    return parser.parse_args()


def safe_archive_path(name: str) -> bool:
    candidate = PurePosixPath(name.replace("\\", "/"))
    return not candidate.is_absolute() and ".." not in candidate.parts


def directory_entries(root: Path) -> Iterator[Entry]:
    for path in sorted(item for item in root.rglob("*") if item.is_file()):
        yield Entry(path.relative_to(root).as_posix(), path.read_bytes())


def zip_entries(artifact: Path) -> Iterator[Entry]:
    with zipfile.ZipFile(artifact) as archive:
        for member in sorted(archive.infolist(), key=lambda item: item.filename):
            if member.is_dir():
                continue
            if not safe_archive_path(member.filename):
                yield Entry(f"[unsafe archive path] {member.filename}", b"")
                continue
            yield Entry(member.filename, archive.read(member))


def tar_entries(artifact: Path) -> Iterator[Entry]:
    with tarfile.open(artifact, mode="r:*") as archive:
        for member in sorted(archive.getmembers(), key=lambda item: item.name):
            if not member.isfile():
                continue
            if not safe_archive_path(member.name):
                yield Entry(f"[unsafe archive path] {member.name}", b"")
                continue
            extracted: BinaryIO | None = archive.extractfile(member)
            if extracted is not None:
                yield Entry(member.name, extracted.read())


def artifact_entries(artifact: Path) -> Iterable[Entry]:
    if artifact.is_dir():
        return directory_entries(artifact)
    if not artifact.is_file():
        raise FileNotFoundError(f"Artifact does not exist: {artifact}")
    if zipfile.is_zipfile(artifact):
        return zip_entries(artifact)
    if tarfile.is_tarfile(artifact):
        return tar_entries(artifact)
    return (Entry(artifact.name, artifact.read_bytes()),)


def text_from_bytes(data: bytes, max_bytes: int) -> str | None:
    if len(data) > max_bytes or b"\x00" in data:
        return None
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError:
        return None


def redacted_line(line: str, match: re.Match[str], label: str) -> str:
    replaced = f"{line[:match.start()]}[REDACTED:{label}]{line[match.end():]}"
    return " ".join(replaced.strip().split())[:240]


def personal_checks(terms: list[str]) -> Iterator[tuple[str, str, Pattern[str]]]:
    for term in terms:
        normalized = term.strip()
        if not normalized:
            continue
        escaped = re.escape(normalized)
        if normalized[0].isalnum() and normalized[-1].isalnum():
            escaped = rf"(?<![\w-]){escaped}(?![\w-])"
        yield ("medium", "personal term", re.compile(escaped, re.IGNORECASE))


def scan(entries: Iterable[Entry], personal_terms: list[str], max_bytes: int) -> list[Finding]:
    findings: list[Finding] = []
    checks = (*TEXT_CHECKS, *tuple(personal_checks(personal_terms)))
    for entry in entries:
        if entry.path.startswith("[unsafe archive path]"):
            findings.append(Finding("high", "unsafe archive path", entry.path, None, "archive member escapes package root"))
            continue
        for label, pattern in SENSITIVE_FILE_CHECKS:
            if pattern.search(entry.path):
                findings.append(Finding("high", label, entry.path, None, "sensitive file is present in artifact"))
        text = text_from_bytes(entry.data, max_bytes)
        if text is None:
            continue
        for line_number, line in enumerate(text.splitlines(), start=1):
            for severity, label, pattern in checks:
                match = pattern.search(line)
                if match:
                    findings.append(Finding(severity, label, entry.path, line_number, redacted_line(line, match, label)))
    return list(dict.fromkeys(findings))


def allowed(finding: Finding, allow_patterns: list[Pattern[str]]) -> bool:
    record = f"{finding.kind} {finding.path}:{finding.line or 0} {finding.evidence}"
    return any(pattern.search(record) for pattern in allow_patterns)


def main() -> int:
    args = parse_args()
    try:
        allow_patterns = [re.compile(pattern, re.IGNORECASE) for pattern in args.allow_regex]
        findings = scan(artifact_entries(args.artifact), args.personal_term, max(1, args.max_bytes))
        unresolved = [finding for finding in findings if not allowed(finding, allow_patterns)]
    except (OSError, re.error, tarfile.TarError, zipfile.BadZipFile) as exc:
        print(f"release privacy scan failed: {exc}", file=sys.stderr)
        return 2

    payload = {
        "artifact": str(args.artifact.resolve()),
        "verdict": "ship" if not unresolved else "do not ship",
        "finding_count": len(unresolved),
        "allowed_count": len(findings) - len(unresolved),
        "findings": [asdict(finding) for finding in unresolved],
    }
    if args.as_json:
        print(json.dumps(payload, indent=2, sort_keys=True))
    else:
        print(f"Artifact: {payload['artifact']}")
        print(f"Verdict: {payload['verdict']}")
        for finding in unresolved:
            location = f"{finding.path}:{finding.line}" if finding.line else finding.path
            print(f"- [{finding.severity}] {finding.kind}: {location} — {finding.evidence}")
        if not unresolved:
            print(f"No unresolved findings ({payload['allowed_count']} narrowly allowed).")
    return 0 if not unresolved else 1


if __name__ == "__main__":
    raise SystemExit(main())
