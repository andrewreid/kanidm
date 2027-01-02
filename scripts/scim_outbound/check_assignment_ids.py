#!/usr/bin/env python3
"""Reproduce the published vectors of outbound SCIM assignment identifiers, version 1.

This is a second implementation of the specification in
book/src/developers/designs/scim_outbound_assignment_id.md. It shares no code with the server, and
builds the UUID from a SHA-1 digest instead of using Python's own UUIDv5 function.

Usage: check_assignment_ids.py [VECTORS.json]
"""

import hashlib
import json
import re
import sys
from pathlib import Path

NAMESPACE = "99858a72-5bb0-46c7-8fb0-aedd398852dc"
VECTORS = Path(__file__).resolve().parents[2] / "server/lib/src/idm/scim_outbound/assignment_id_v1.json"
TEXT_FORM = re.compile(r"[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")


def octets(text: str) -> bytes:
    """The 16 octets of a UUID, in the order of its hexadecimal digits."""
    if not TEXT_FORM.fullmatch(text):
        raise ValueError(f"not a UUID in lower-case hyphenated form: {text!r}")
    return bytes.fromhex(text.replace("-", ""))


def assignment_id(destination: str, person: str, rule: str) -> str:
    name = octets(destination) + octets(person) + octets(rule)
    value = bytearray(hashlib.sha1(octets(NAMESPACE) + name).digest()[:16])
    value[6] = (value[6] & 0x0F) | 0x50  # version 5
    value[8] = (value[8] & 0x3F) | 0x80  # the variant of RFC 9562
    text = value.hex()
    return "-".join((text[:8], text[8:12], text[12:16], text[16:20], text[20:]))


def main() -> int:
    path = Path(sys.argv[1]) if len(sys.argv) > 1 else VECTORS
    published = json.loads(path.read_text(encoding="utf-8"))
    if published["version"] != 1 or published["namespace"] != NAMESPACE or not published["vectors"]:
        print(f"{path} has no vectors for version 1 and its namespace", file=sys.stderr)
        return 1

    failed = 0
    for vector in published["vectors"]:
        actual = assignment_id(vector["destination"], vector["person"], vector["rule"])
        matches = actual == vector["externalId"]
        failed += not matches
        print(f"{'ok    ' if matches else 'FAILED'} {actual}  {vector['description']}")
    print(f"{len(published['vectors']) - failed} of {len(published['vectors'])} vectors reproduced")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
