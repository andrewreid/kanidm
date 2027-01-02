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
DESTINATION = "20b251c4-f496-4b05-9429-71296e73ce05"
PERSON = "4ad544d0-46bb-4a62-82cb-1bc68bb9c27d"
RULE = "67c8ce9e-3668-4a84-9f9e-7164b0c877db"
NIL = "00000000-0000-0000-0000-000000000000"
# The destination, person and rule of every vector of version 1. The file must have exactly these.
INPUTS = {
    (DESTINATION, PERSON, RULE),
    (DESTINATION, PERSON, "aeeb55b3-9dee-4222-8103-1acaf381a4fd"),
    (PERSON, DESTINATION, RULE),
    (DESTINATION, "00000001-0203-4405-8607-08090a0b0c0d", RULE),
    (NIL, NIL, NIL),
}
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
    version, vectors = published["version"], published["vectors"]
    # `True == 1` in Python, so look at the type too.
    if type(version) is not int or version != 1 or published["namespace"] != NAMESPACE:
        print(f"{path} is not for version 1 and its namespace", file=sys.stderr)
        return 1
    inputs = [(vector["destination"], vector["person"], vector["rule"]) for vector in vectors]
    if len(set(inputs)) != len(inputs):
        print(f"{path} has the same inputs twice", file=sys.stderr)
        return 1
    if set(inputs) != INPUTS:
        print(f"{path} doesn't have exactly the {len(INPUTS)} vectors of version 1", file=sys.stderr)
        return 1

    failed = 0
    for vector in vectors:
        actual = assignment_id(vector["destination"], vector["person"], vector["rule"])
        matches = actual == vector["externalId"]
        failed += not matches
        print(f"{'ok    ' if matches else 'FAILED'} {actual}  {vector['description']}")
    print(f"{len(vectors) - failed} of {len(vectors)} vectors reproduced")
    return 1 if failed else 0


if __name__ == "__main__":
    sys.exit(main())
