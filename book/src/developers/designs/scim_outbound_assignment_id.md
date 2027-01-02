# Outbound SCIM assignment identifier

Kanidm sends an `externalId` with every request to create a User at a SCIM destination. This page specifies version 1 of
that value, so that a provider, an application or a script can calculate the same one. It describes what Kanidm already
does. The [outbound SCIM design](scim_outbound.md#assignment-and-identity) explains why an assignment has an identifier.

The identifier names a selection: this person, under this rule, at this destination. It only covers Users. Kanidm
doesn't export groups, and this page doesn't specify an identifier for them.

## Specification, version 1

```text
assignment_id_v1(destination, person, rule) =
    UUIDv5( namespace = 99858a72-5bb0-46c7-8fb0-aedd398852dc,
            name      = octets(destination) || octets(person) || octets(rule) )
```

- **Inputs.** The UUIDs of the destination, the person and the account rule in Kanidm, in this order. Names, addresses,
  the endpoint, credentials and the writer are not inputs.
- **Octets.** `octets(u)` is the 16 octets of a UUID in network order, which is the order of its hexadecimal digits.
  Some platforms store the first three fields of a UUID with the least significant octet first. Don't use that layout.
- **Name.** The name is exactly 48 octets. It has no separator, length prefix or text encoding. Octets that are zero
  belong to it, also at the start.
- **Hash.** UUIDv5 is the name-based UUID with SHA-1 from
  [RFC 9562 §5.5](https://www.rfc-editor.org/rfc/rfc9562.html#section-5.5). Hash the 16 octets of the namespace and then
  the name, keep the first 16 octets of the digest, and set the version and variant bits.
- **Text form.** `externalId` is the UUID with lower-case hexadecimal digits and hyphens, which is 36 characters. It has
  no braces and no `urn:uuid:` prefix.

A provider has to store this text and return it unchanged. SCIM compares `externalId` with regard to case
([RFC 7643 §3.1](https://www.rfc-editor.org/rfc/rfc7643.html#section-3.1)), and Kanidm only links a User if the text is
exactly the same.

### Example

This is the fourth vector below. The person has leading zero octets.

```text
namespace    99858a725bb046c78fb0aedd398852dc
destination  20b251c4f4964b05942971296e73ce05
person       0000000102034405860708090a0b0c0d
rule         67c8ce9e36684a849f9e7164b0c877db

SHA-1        4347ac0b1164e9d94a05994c35263756657290e6
externalId   4347ac0b-1164-59d9-8a05-994c35263756
```

The version changes `e9d9` to `59d9`, and the variant changes `4a05` to `8a05`. The last four octets of the digest are
not used.

## Test vectors

The vectors are in
[`assignment_id_v1.json`](https://github.com/andrewreid/kanidm/blob/HEAD/server/lib/src/idm/scim_outbound/assignment_id_v1.json).
Kanidm's unit tests read this file. The UUIDs are made up, and the table has all of the vectors.

The links to files on this page follow the default branch of the repository. To depend on a file, take it from the tag
of a release that contains it, or keep a copy.

| Destination                            | Person                                 | Rule                                   | `externalId`                           |
| -------------------------------------- | -------------------------------------- | -------------------------------------- | -------------------------------------- |
| `20b251c4-f496-4b05-9429-71296e73ce05` | `4ad544d0-46bb-4a62-82cb-1bc68bb9c27d` | `67c8ce9e-3668-4a84-9f9e-7164b0c877db` | `0a4550af-9b12-5cc1-841f-60ba20c50cfd` |
| `20b251c4-f496-4b05-9429-71296e73ce05` | `4ad544d0-46bb-4a62-82cb-1bc68bb9c27d` | `aeeb55b3-9dee-4222-8103-1acaf381a4fd` | `60d7df29-56a5-58ef-815c-dc27c6bd6563` |
| `4ad544d0-46bb-4a62-82cb-1bc68bb9c27d` | `20b251c4-f496-4b05-9429-71296e73ce05` | `67c8ce9e-3668-4a84-9f9e-7164b0c877db` | `55555d13-8fdd-59b0-be15-afa80abe6bce` |
| `20b251c4-f496-4b05-9429-71296e73ce05` | `00000001-0203-4405-8607-08090a0b0c0d` | `67c8ce9e-3668-4a84-9f9e-7164b0c877db` | `4347ac0b-1164-59d9-8a05-994c35263756` |
| `00000000-0000-0000-0000-000000000000` | `00000000-0000-0000-0000-000000000000` | `00000000-0000-0000-0000-000000000000` | `9e6bc08a-f764-5963-a1e1-c342106b36e9` |

1. One person, selected by one rule.
2. The same person and destination with another rule, which has an identifier of its own.
3. The first vector with destination and person exchanged, which shows that the order matters.
4. A person with leading zero octets. An implementation that treats a UUID as a number can lose them.
5. Only zero octets. This tests an implementation and isn't a real assignment, because Kanidm refuses such a rule.

The script
[`check_assignment_ids.py`](https://github.com/andrewreid/kanidm/blob/HEAD/scripts/scim_outbound/check_assignment_ids.py)
is a second implementation, in Python. It only needs the standard library, and doesn't use the UUIDv5 function there.
Run it from the root of the repository:

```bash
python3 scripts/scim_outbound/check_assignment_ids.py
```

It prints one line for each vector, and ends with an error if it can't reproduce all of them, or if the file doesn't
have exactly these five. To check another copy of the file, give its path as the argument. CI doesn't run this script,
so run it when you change the script or the file.

## What it does not prove

The identifier helps to find a User again. It is a correlation value and no evidence of anything else.

- **Not ownership.** A User with the right `externalId` isn't necessarily one that Kanidm created. Another client or an
  administrator of the provider can store the same value, and some providers accept it twice. Kanidm also needs its own
  record of the request, and holds the assignment without it.
- **No authority to adopt an account.** Don't link, take over, merge, suspend or delete an account because its
  identifier matches.
- **Not authentication or authorisation.** It doesn't show who sent a request, or that the person still qualifies. The
  value stays the same while an account is suspended.
- **Not a secret.** Anybody who knows the three UUIDs can calculate it. Don't use it as a password, token or capability.
- **No privacy guarantee.** The values of one person at two destinations are derived independently, but these aren't
  pairwise identifiers as in OpenID Connect. Somebody who knows the UUIDs can connect them.
- **Not guaranteed to be unique.** A UUIDv5 keeps 122 bits of the digest, so different inputs can have the same result.
  That is very unlikely to happen by chance, but the calculation doesn't exclude it. An equal identifier is therefore no
  proof of equal inputs.
- **Not the origin.** A restored or copied directory calculates the same values as the original. So does a destination
  whose endpoint now belongs to another provider.
- **Not reversible.** The person, rule and destination can't be read from it. A UUIDv5 that Kanidm can't explain can
  come from other software.

## Life cycle

The identifier depends only on the three UUIDs. The same three always give the same identifier. If one of them changes,
the identifier is derived independently of the old one. "New" in this table means such a value, which is
[not guaranteed](#what-it-does-not-prove) to be different. Kanidm calculates the identifier and never chooses it.

| Event                                                       | Identifier         | What Kanidm does                                                                                                                                                                                                                     |
| ----------------------------------------------------------- | ------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| The person, a group, the rule or the destination is renamed | Same               | Doesn't change the login of an existing account. It reports if the rule would now give another one.                                                                                                                                  |
| The sources or mappings of a rule change                    | Same               | Evaluates the rule again. If somebody with a linked account no longer qualifies, its suspension becomes due.                                                                                                                         |
| The person qualifies through several paths of one rule      | Same for all paths | Has one assignment. If a path is lost, the person still qualifies through another one. An expired or deleted person doesn't qualify, even while paths remain.                                                                        |
| The person qualifies under several rules                    | One for each rule  | Has one assignment for each rule, by design. Each can lead to an account of its own, and is held or suspended separately. If the policy allows a person one account per domain, assignments with logins in the same domain are held. |
| The person no longer qualifies                              | Same               | Keeps the link, if there is one. The suspension of the account is due until the provider confirms it.                                                                                                                                |
| The person qualifies again after a suspension               | Same               | Keeps the link, and holds the assignment until somebody [reinstates](scim_outbound.md#deprovisioning-and-retention) the account at the provider. It doesn't activate it.                                                             |
| The person is deleted, and restored from the recycle bin    | Same               | As when the person no longer qualifies, and qualifies again.                                                                                                                                                                         |
| The person is deleted, and a new one is created             | New                | Has a new assignment. It never adopts the old account, even if the name is the same.                                                                                                                                                 |
| Another replica becomes the writer                          | Same               | Calculates the same value on the new writer, which helps to [find what the old one created](scim_outbound.md#manual-failover).                                                                                                       |
| The credential is replaced                                  | Same               | Changes the revision of the configuration. Once the writer sees this, it authorises no more requests with the old revision, and a later pass uses the new credential.                                                                |
| The credential is cleared                                   | Same               | Disables the destination. Once the writer sees this, it authorises no more requests until there is a credential and somebody enables the destination again.                                                                          |
| A rule is retired, and a new one replaces it                | New                | Has new assignments, because the new rule has another UUID, even with the same name and content. The old assignments keep their links, and the suspensions of their accounts become due. No account is adopted.                      |
| The endpoint of a destination changes                       | Same               | Clears the credential and the designated writer, and disables the destination. Only keep the destination if the new endpoint is for the same provider tenant.                                                                        |
| A new destination is created, even for the same provider    | New                | Has new assignments. Create a new destination for another provider or tenant.                                                                                                                                                        |
| The directory is restored from a backup or replicated       | Same               | Keeps the UUIDs of the entries.                                                                                                                                                                                                      |

The identifier says nothing about the state of the account at the provider. Kanidm only requests an account if its
checks pass, and it holds the assignment otherwise, for example if another account has the login. A suspension can also
remain due: Kanidm doesn't send it while it can't verify that the account is the one it created, or can't reach the
provider.

The writer checks the configuration before every request, and sends the request after that check. If the configuration
changes in between, such as its credential or endpoint, a request that has already passed the check can still be sent. A
writer on another replica only sees a change once it is replicated.

## Changes to this specification

Version 1 is a contract with providers and applications. Neither the calculation nor the vectors change. Every existing
link uses version 1, and no version is stored with it or sent to the provider.

Another calculation would be a new version with its own namespace and its own file of vectors. It would need a migration
with a reviewed list of old and new values, and the agreement of everybody who uses them.
