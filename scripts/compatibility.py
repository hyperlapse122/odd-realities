#!/usr/bin/env python3
"""Validate the offline compatibility inventory and its local evidence links."""
import argparse
import datetime
import json
from pathlib import Path
import sys
from sdk_release import PACKAGE_DIRS, package_records

ROOT = Path(__file__).resolve().parent.parent
SDK_COMPONENTS = {f"sdk-{package}" for package in PACKAGE_DIRS}
COMPONENTS = {"official-app", "g2-firmware", "r1-firmware", "protocol-specification"} | SDK_COMPONENTS
STATUSES = {"unverified", "analysis", "emulator-partial", "hardware-partial", "hardware-verified"}


def validate(path: Path) -> list[str]:
    errors: list[str] = []
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return [f"cannot read inventory: {exc}"]
    if not isinstance(data, dict):
        return ["inventory must be an object"]
    if data.get("schemaVersion") != 1:
        errors.append("schemaVersion must be 1")
    try:
        datetime.date.fromisoformat(data.get("updated", ""))
    except (ValueError, TypeError):
        errors.append("updated must be an ISO date")
    records = data.get("records")
    if not isinstance(records, list) or not records:
        return errors + ["records must be a nonempty list"]
    seen: set[tuple[str, str]] = set()
    for index, record in enumerate(records):
        label = f"record {index + 1}"
        if not isinstance(record, dict):
            errors.append(f"{label}: expected object")
            continue
        component, version = record.get("component"), record.get("version")
        if not isinstance(component, str) or component not in COMPONENTS:
            errors.append(f"{label}: invalid component")
        if not isinstance(version, str) or not version.strip():
            errors.append(f"{label}: missing version")
        if isinstance(component, str) and isinstance(version, str):
            key = component, version
            if key in seen:
                errors.append(f"{label}: duplicate component/version")
            seen.add(key)
        if not isinstance(record.get("status"), str) or record["status"] not in STATUSES:
            errors.append(f"{label}: invalid status")
        if not isinstance(record.get("notes"), str) or not record["notes"].strip():
            errors.append(f"{label}: missing notes")
        evidence = record.get("evidence")
        if not isinstance(evidence, str) or not evidence:
            errors.append(f"{label}: missing evidence")
        else:
            resolved = (ROOT / evidence).resolve()
            if not resolved.is_relative_to(ROOT) or not resolved.is_file():
                errors.append(f"{label}: evidence must be an existing repository file")
    for component in COMPONENTS - {name for name, _ in seen}:
        errors.append(f"missing component: {component}")
    for package, record in package_records().items():
        version = record["version"]
        if (f"sdk-{package}", version) not in seen:
            errors.append(f"missing SDK version {version} for {package}")
    for metadata in (ROOT / "knowledge/specs/firmware").glob("*.metadata.json"):
        component = metadata.name.split("-")[0] + "-firmware"
        version = json.loads(metadata.read_text())["version"]
        if (component, version) not in seen:
            errors.append(f"missing {component} version {version}")
    return errors


def main() -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--file", type=Path, default=ROOT / "knowledge/compatibility.json")
    args = parser.parse_args()
    errors = validate(args.file)
    if errors:
        for error in errors:
            print(error, file=sys.stderr)
        return 1
    print("Compatibility inventory is structurally valid. Evidence claims require review.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
