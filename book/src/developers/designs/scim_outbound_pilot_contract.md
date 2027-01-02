# Outbound SCIM pilot contract

| Version | Status                                                                                          |
| ------- | ----------------------------------------------------------------------------------------------- |
| 1       | proposed — awaiting agreement with the consumer and the maintainer's Baseline decision (DEC-01) |

Sam joins a team in Kanidm, and an account for Sam appears in an application. Later Sam signs in to that application,
and it has to recognise the account that is already there. When Sam leaves the team, the account has to stop working.

This page says what Kanidm sends for that, and what the application must do. It covers one pilot, with Users only. The
application is the **consumer**. Its SCIM service is the **provider**. Any application can take this role. Vaultwarden
is the first, and nothing here is specific to it. Kanidm has no setting or code for a particular consumer.

The contract describes the exporter as it is. An independent provider played every case below against it, and the
[recorded exchanges](https://github.com/andrewreid/kanidm/tree/HEAD/server/testkit/tests/testkit/scim_outbound/golden/pilot)
were then replayed. [How this was verified](#how-this-was-verified) names the case for each statement. Where the
exporter differs from a design page or from what the consumer expects, this page says what it does, and
[lists the difference](#where-expectations-and-behaviour-differ).

## Change control

A change to a pinned value, a request, a required response or a consequence below needs a new version of this page. Both
sides then run their cases again. A correction of the text that changes none of these keeps the version.

The links to the tests and records follow the default branch while version 1 is proposed. Point them to the agreed
revision when it is frozen.

## What is pinned

All values are synthetic. A deployment replaces them with its own, and both sides then configure the same ones.

| Item                  | Value                                                                                      |
| --------------------- | ------------------------------------------------------------------------------------------ |
| Exporter build        | `f964db29a23f7678a662f52ca1a0e47a66a629c9` (`1.13.0-dev`), domain level 18, patch level 11 |
| Destination           | `20b251c4-f496-4b05-9429-71296e73ce05`                                                     |
| Account rule          | `67c8ce9e-3668-4a84-9f9e-7164b0c877db`                                                     |
| First person, Sam     | `4ad544d0-46bb-4a62-82cb-1bc68bb9c27d`, login `sam@example.org`                            |
| Second person, Kai    | `00000001-0203-4405-8607-08090a0b0c0d`, login `kai@example.org`                            |
| Login domains         | `example.org` only. The login is `<name>@example.org`, in ASCII and lower case             |
| Email profile         | `contacts`, without aliases. Kanidm never sends `emails`                                   |
| Issuer                | `https://idm.example.org/oauth2/openid/pilot-app`                                          |
| OpenID Connect client | `pilot-app`, a confidential client registered by an administrator                          |
| Redirect address      | `https://app.example.org/callback`                                                         |
| Assignment identifier | [Version 1](#assignment-identifier)                                                        |

The pilot has exactly one of each of these:

- **One destination, used by nobody else.** The provider's endpoint is an exclusive namespace for it. No other directory
  client writes there. Local administrators can, and the cases below include that.
- **One account rule.** It can have several source groups. A person who is in more than one still has one assignment.
- **One connection.** One endpoint over HTTPS, one bearer credential, and one organisation at the consumer.
- **One static client.** Dynamic registration is not used. The consumer must not accept a token for another client.

### Assignment identifier

Kanidm calculates the identifier from three UUIDs and sends it as `externalId`:

```text
externalId = UUIDv5( namespace = 99858a72-5bb0-46c7-8fb0-aedd398852dc,
                     name      = octets(destination) || octets(person) || octets(rule) )
```

`octets` gives the 16 octets of a UUID in network order, so the name always has 48 octets. The text form is lower case
with hyphens. The [specification of version 1](scim_outbound_assignment_id.md) (AID-01) has the details, and its
[data file](https://github.com/andrewreid/kanidm/blob/HEAD/server/lib/src/idm/scim_outbound/assignment_id_v1.json) has
these five vectors. Kanidm's unit tests read them from that file.

| Destination | Person                    | Rule                                   | `externalId`                           | Used for           |
| ----------- | ------------------------- | -------------------------------------- | -------------------------------------- | ------------------ |
| Pinned      | Sam                       | Pinned                                 | `0a4550af-9b12-5cc1-841f-60ba20c50cfd` | The first person   |
| Pinned      | Sam                       | `aeeb55b3-9dee-4222-8103-1acaf381a4fd` | `60d7df29-56a5-58ef-815c-dc27c6bd6563` | The recreated rule |
| Sam's UUID  | Pinned destination's UUID | Pinned                                 | `55555d13-8fdd-59b0-be15-afa80abe6bce` | The order matters  |
| Pinned      | Kai                       | Pinned                                 | `4347ac0b-1164-59d9-8a05-994c35263756` | The second person  |
| All zero    | All zero                  | All zero                               | `9e6bc08a-f764-5963-a1e1-c342106b36e9` | Zero octets count  |

The identifier names an assignment. It is not a secret and proves nothing about who is asking.

## What Kanidm sends

| Request                                                              | When                                                                                                    |
| -------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| `GET /Users?startIndex=1&count=1`                                    | An administrator tests the credential                                                                   |
| `GET /Users?startIndex=N&count=100`                                  | To read the whole list. A list with more than one page is read twice                                    |
| `GET /Users?filter=externalId eq "…"&startIndex=1&count=10`          | Before a create, and to settle an uncertain one. The value is an assignment identifier                  |
| `GET /Users?filter=userName eq "…"&startIndex=1&count=10`            | The same                                                                                                |
| `GET /Users?filter=externalId eq "20b251c4-…"&startIndex=1&count=10` | To see whether the provider answers again. This is the UUID of the destination, which no User has       |
| `GET /Users/{id}`                                                    | Before and after each change, to read a new User, and if the provider can't answer the previous request |
| `POST /Users`                                                        | At least 3 seconds after the lookups. Again only after a refusal                                        |
| `PATCH /Users/{id}`, `replace` of `active` with `false`              | The person has no path left. It never has `If-Match`                                                    |
| `PATCH /Users/{id}`, `replace` of `displayName`                      | The name changed in Kanidm. It always has `If-Match`                                                    |

A create has `schemas`, `externalId`, `userName`, `active: true` and, if the rule maps it, `displayName`. It has nothing
else. Every request has `Authorization: Bearer`, `Accept: application/scim+json`, `Cache-Control: no-cache` and a new
`X-Correlation-Id`.

Kanidm never sends `DELETE`, `PUT`, `active: true` in a PATCH, or a change of `userName`. It never uses `/Groups`,
`/Bulk` or `/.search`, and doesn't read `/ServiceProviderConfig`, `/ResourceTypes` or `/Schemas`.

## What the provider must do

### Reads

- Return a SCIM list for an empty result, with status 200.
- List every User in the namespace, including suspended ones, in a stable order. Report `totalResults` for the whole
  list on each page. Pages can be shorter than `count`. Kanidm then continues from the number of Users that it got. If
  two readings differ, it makes no create in that pass. It still sends suspensions.
- Support both filters. Compare `externalId` exactly, and `userName` without regard to case. An ignored filter is an
  error.
- Return `id`, `userName`, `active` and `meta.created` for every User, also in lists. `id` and `meta.created` never
  change. Return `externalId` for each User that has one, exactly as Kanidm sent it. List local Users too. They don't
  have one.
- Send one `Date` on each response, as an IMF-fixdate such as `Sat, 02 Jan 2027 10:00:00 GMT`. Kanidm makes no create
  after a lookup whose date is missing, repeated, or in one of the two obsolete forms.
- Don't answer from a cache. Kanidm refuses each read that has an `Age` header, even `Age: 0`.
- Keep the clock that sets `Date` and the clock that sets `meta.created` together. They can be on different machines.
  After a lost response, Kanidm links a User only if it was created at least 2 seconds after the `Date` of the later
  lookup. With `Date` ahead by a minute, the User exists and can never be linked. With `Date` behind, an older User can
  seem to be new enough.

### Creates

- Return 201 with the full User and a `Location` under the endpoint.
- Keep `externalId` unique in the namespace, and `userName` too. Return 409 with `scimType` `uniqueness`.
- Finish or refuse a request completely. A create without a clear refusal can still be applied later, and the account is
  then active whatever has happened to the person since. Kanidm suspends it only after it has verified that the account
  belongs to this create, while the person is still not eligible, and after the provider has confirmed the suspension.
  There is **no limit on how long that takes**. So a new account gives no access until somebody at the consumer has
  confirmed it, or the consumer accepts this risk.

### Changes

- Return 200 with the full updated User, or 204. Kanidm reads the User again in both cases.
- Accept a suspension without `If-Match`, always. Repeating it has no further effect.
- Send a strong `ETag` on each User. Change it with every change of the User, whoever made it. Kanidm takes the version
  only from this header. It ignores `meta.version`, which should have the same value.
- Compare `If-Match` exactly, in the same transaction as the change. Return 412 if it is not the current version. Kanidm
  then reads the User and sends the name again with the new version. So a local change of another attribute is kept, and
  a local change of the name is replaced. If the User was suspended in between, Kanidm stops and waits for a review.

### Refusal by the provider's own policy

**A provider that refuses a request because of its own policy returns 403 for that write.** This covers closed
admission, a limit on departures, a protected account and similar rules. The body is a SCIM error without personal data.
Nothing may have changed.

Kanidm records the refusal and holds that request. It continues with other people, and doesn't send the same request
again by itself, also when the provider would now accept it. There are two ways to another attempt:

- An operator uses **Retry**. It applies to one person and one rule.
- The request itself changes, for example because the person has another display name. Kanidm then sends the new
  request, without an operator. A refused edit is also sent again if the person leaves and qualifies again while Kanidm
  can't send the suspension, such as during a pause or an outage. So the provider has to apply its policy to each
  request.

A refused suspension stays due and visible, and **the person keeps the access until somebody acts.**

Other statuses mean something else, so don't use them for a policy:

| Status                                   | What Kanidm concludes                                                                                                                                                             |
| ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 400, 404, 409 and other 4xx, on a write  | Refused. The same as 403                                                                                                                                                          |
| 401                                      | The credential is wrong. Kanidm quarantines the whole destination at once                                                                                                         |
| 403, 408 or any 5xx, on a **read**       | The provider doesn't work. The current operation can stop. After three failures in a row, Kanidm quarantines the destination                                                      |
| 412                                      | The version is not current                                                                                                                                                        |
| 429                                      | Nothing was done. Kanidm tries again by itself after `Retry-After`, or after 60 seconds without it                                                                                |
| 408, any 5xx, or no response, on a write | Uncertain. A suspension is sent again. **A create is never sent again**, and **Retry** or another command doesn't change that. That person gets no account until the User appears |

So a provider that can't commit a create has to know whether it did. If it is certain that nothing was created and that
nothing will be, it returns 429, or 403 if somebody has to act first. 503 and 408 are only right when it doesn't know.

### Quarantine

During a quarantine, Kanidm sends no change, and **no suspension**. Either of these ends it:

- **The scheduled check.** It runs after a minute, and then with growing intervals of up to an hour. It also runs after
  the configuration changed. It is a lookup with the destination's own UUID as `externalId`, and an empty list is a good
  answer. If the provider can't answer that, Kanidm reads one User that it knows by its `id`. Either answer is enough.
- **Test Credential.** An administrator starts it, and it reads `GET /Users?startIndex=1&count=1`. If that succeeds, the
  quarantine ends at once, without a scheduled check.

A provider has to support the filtered lookup and the read by `id`, and not only the list. Otherwise the quarantine
doesn't end by itself.

For departures, a quarantine is like a pause. Kanidm records them and sends nothing, so deny access at the consumer as
described in [Pause the exporter](#pause-the-exporter).

## Identity and sign-in

Provisioning and sign-in are separate. The exporter takes no part in a sign-in, and Kanidm issues a token to everybody
whom the client's scope map allows. The token doesn't say whether the person is assigned.

What a client gets from Kanidm:

- `iss` is `https://<origin>/oauth2/openid/<client name>`. **Renaming the client changes the issuer**, and the old
  address stops working.
- `aud` is the name of the client.
- `sub` is the UUID of the person's account. It is the same for every client, so a token for another client has the same
  `sub`. Only `iss` and `aud` are different.
- `nonce` is the value from the request.

`sub` is not equal to `externalId`. The consumer calculates the identifier from its configured destination and rule, and
the verified `sub`.

### Obligations of the consumer

Kanidm can't check any of this. The consumer's own tests have to.

1. Pin the issuer, the client, the destination and the rule in the configuration of its operator. Take none of them from
   a request or a token.
2. Verify the signature, `iss`, `aud`, the lifetime and `nonce`, and `azp` if it is present. Refuse a correct token of
   another issuer or client.
3. Calculate the identifier, and require exactly one active User with it in this connection. Refuse if there is none, if
   it is suspended or if there are several. Create nothing at sign-in.
4. Never bind by name or address. `userName` at the provider doesn't follow a rename in Kanidm, so the name in a token
   and the login of the account can differ.
5. Bind an account to one `iss` and `sub`, once. A different rule or destination needs a reviewed migration.
6. Check at each decision that the account is active. A token that was issued earlier stays valid in itself.
7. Keep its own holds. Kanidm can't see them, and a reinstatement must not lift them.

## What happens in the remaining cases

| Event                                                       | Result                                                                                                                                                                        |
| ----------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| One of two source groups is removed                         | Nothing is sent                                                                                                                                                               |
| The last one is removed                                     | The account is suspended                                                                                                                                                      |
| The person qualifies again                                  | `PendingReinstatement`. Kanidm sends nothing. An operator reviews the link and reinstates the same User at the provider. Kanidm then sees it active                           |
| The login is renamed in Kanidm                              | The login at the provider stays the same                                                                                                                                      |
| The login is renamed at the provider                        | The assignment is held as `DisputedLogin`. A later suspension still goes to the same User                                                                                     |
| The rule is replaced by a new one                           | The old account is suspended. The new assignment has a new identifier and the same login, so it is held. There is no second account, and no access until a reviewed migration |
| The response to a create is lost                            | Kanidm finds the User with both lookups and links it. There is no second POST                                                                                                 |
| The request of a create is lost                             | Uncertain for good, as Kanidm can't know that it was lost. That person is blocked                                                                                             |
| A suspension is lost, or its response                       | Kanidm reads the User. If it is inactive, the suspension is settled, whoever caused it. If it is active, Kanidm sends the suspension again                                    |
| A delayed edit arrives after the suspension                 | The provider refuses it with 412, because the suspension changed the version                                                                                                  |
| A delayed suspension arrives after a reviewed reinstatement | **It applies**, as it has no version. Kanidm reports `PendingReinstatement`, and an operator has to reinstate the account again                                               |

## Two ways to stop

The first is the normal one. Use the second only if Kanidm might change the wrong account.

### Stop new grants at the consumer

People who leave still lose their access.

1. At the consumer, close admission for this connection. It then answers each `POST /Users` with 403, and grants nobody
   new access. It must still answer reads, and accept suspensions.
2. Leave the destination in Kanidm enabled and not paused.
3. In Kanidm, check that the pending suspensions are confirmed. Remove a synthetic person from the source group and see
   the account suspended.
4. To continue, open admission at the consumer. This alone changes nothing for the people who were refused. Use
   **Retry** for each of them. There is no command for all, so a long stop is work for the operator. A person whose
   request has changed since is tried again without this.

### Pause the exporter

Kanidm sends nothing at all, so **it doesn't remove anybody's access**. Operators deny access at the consumer themselves
for everybody who leaves during the pause.

The writer keeps running and records who leaves, and keeps the record even if the person's Kanidm account is deleted for
good. After **Resume**, it handles the suspensions that are due before anything else, and confirms each when it can. One
can still stay due, for example because the provider refuses it or the destination is quarantined. The person then keeps
the access.

If somebody returns before the suspension was sent, Kanidm removes the record. The account stays active, and nobody is
asked to review the return. An outage of the provider has the same result. If the User is already inactive at the
provider, it stays inactive until an operator reinstates it.

1. Before the pause, start a list of departures outside Kanidm. Everybody who loses the last path to this destination,
   or whose Kanidm account expires or is deleted, goes on it. Include those whose suspension isn't confirmed yet, and
   keep people on it who return.
2. Use **Pause** on the destination. A request that was already sent can still be applied.
3. For each departure on the list, deny access at the consumer at once. Do the same for an account that appears during
   the pause for somebody on the list.
4. Find and correct the cause.
5. Use **Resume**. Kanidm sends the suspensions that are due first, and then the creates.
6. After the next complete pass, check in Kanidm that no suspension is due. If one is, keep the access denied at the
   consumer until it is confirmed. We recommend that you also compare the list with the accounts at the consumer. This
   comparison is **required** if anything in [When departures aren't recorded](#when-departures-arent-recorded)
   happened.

**A disabled destination** is different at step 5. Clearing the credential disables it, and its writer also keeps
recording who leaves. **Resume** doesn't work there, and a new credential alone doesn't enable it. An operator sets the
credential, reviews the destination and then enables it. Changing the endpoint also disables it, but then nobody records
departures, as described below.

### When departures aren't recorded

Only a designated and activated writer records departures. These events leave a time without one:

| Event                                      | Until                                                                   |
| ------------------------------------------ | ----------------------------------------------------------------------- |
| The endpoint of the destination is changed | A writer is designated and activated again. The destination is disabled |
| The writer is deactivated                  | It is activated again                                                   |
| The writer is drained for a handover       | Its successor is activated                                              |
| The writer's server is down                | It runs again                                                           |
| Kanidm is restored from a backup           | A writer is designated and activated again                              |

The next pass of an activated writer still finds everybody who isn't eligible at that moment. It misses these:

- **Somebody whose Kanidm account was deleted, if both of these are true:** the directory has purged the entry, and no
  earlier pass saved the removal. The assignment is then held as `UnknownPerson`. No suspension is sent, and the account
  stays active. A deleted account is at least 7 days in the recycle bin, and then at least 7 days a tombstone, before it
  is purged. The time counts from the deletion. Two such events without a pass in between act as one, so the last one
  can be short.
- **After a restore, everything that the backup doesn't have.** This includes departures that Kanidm had recorded, and
  the departures themselves. Somebody who left after the backup can be eligible again.

So there is no duration that is safe in general. Keep the list of departures during each of these events, and deny
access at the consumer. Compare the list with the accounts there **before** the writer sends anything again, and once
more after the next complete pass. Everybody on it must be denied both times. For a restore, the list starts at the time
of the backup.

## What the pilot does not cover

- Groups, roles, collections or any other permission in the consumer. A group in Kanidm only selects people.
- Managed aliases, `emails`, and every attribute except `userName`, `displayName`, `active` and `externalId`.
- `DELETE`, `PUT`, and reactivation by Kanidm. Other clients of the provider can use them, and need their own tests.
- Adoption of accounts that existed before. Kanidm holds an assignment whose login is taken.
- More than one destination, rule, connection or client, and dynamic registration.
- Logins that are not ASCII. Kanidm compares logins in lower case, without Unicode preparation.
- Handover between writers, restore, and rotation of the credential. The
  [independent-host rehearsal](https://github.com/andrewreid/kanidm/blob/HEAD/server/testkit/tests/testkit/scim_outbound/independent_hosts.md)
  covers the exporter's side of the first two.
- The consumer's own behaviour. This page and its tests are not evidence of it. PIL-03 tests both together.

## How this was verified

The tests are in
[`scim_outbound/pilot`](https://github.com/andrewreid/kanidm/tree/HEAD/server/testkit/tests/testkit/scim_outbound/pilot).
Their
[README](https://github.com/andrewreid/kanidm/blob/HEAD/server/testkit/tests/testkit/scim_outbound/README.md#pilot-contract-pil-02)
explains why the provider is independent, and has the commands and results.

| Case                                                                                          | Test                                       | Record                  |
| --------------------------------------------------------------------------------------------- | ------------------------------------------ | ----------------------- |
| Requests and outcomes, two people, a fresh edit, a return                                     | `pilot_two_people`                         | `two_people.json`       |
| Paging, a list that changes between pages, and two readings that differ                       | `pilot_paging`                             | `paging.json`           |
| A stale edit, in three forms                                                                  | `pilot_stale_edits`                        | `stale_edits.json`      |
| Dropped requests and responses                                                                | `pilot_dropped_delivery`                   | `dropped_delivery.json` |
| Delayed requests                                                                              | `pilot_delayed_delivery`                   | `delayed_delivery.json` |
| Dates at the ingress, its clock, and caching                                                  | `pilot_ingress_dates`                      | `ingress_dates.json`    |
| A renamed login, on each side                                                                 | `pilot_renamed_login`                      | `renamed_login.json`    |
| A recreated rule                                                                              | `pilot_recreated_rule`                     | `recreated_rule.json`   |
| Several paths through one rule                                                                | `pilot_several_paths`                      | `several_paths.json`    |
| 403, 429, 408 and 503, and a request that changes after a refusal                             | `pilot_refusals`                           | `refusals.json`         |
| Both ways to stop, a disabled destination, and a deletion without a writer                    | `pilot_stop_procedures`                    | `stop_procedures.json`  |
| Two people sign in, a wrong issuer, another client, and local denial while paused or disabled | `pilot_sign_in`                            | `sign_in.json`          |
| Both ways to stop with the running server and its API                                         | `pilot_operator_procedures`                | None                    |
| The five vectors                                                                              | `derivation_matches_the_published_vectors` | None                    |

The sign-in tests use signed tokens from Kanidm. Their relying party is a small model of the obligations above, which
shows that they can be met with the pinned values. `sign_in.json` has the verified claims and the decision for each
token, and no token. Its replay gets new ones.

These statements come from the exporter's source and its other tests, and have no case here: 401, a failed read and the
quarantine after it with its checks, 4xx statuses other than 403, 408, 412 and 429, the time between passes, and that no
command settles an uncertain create. The same is true for the events that leave a time without a writer, for a restore,
and for a refused edit after a return. The tests of FIX-01 in
[`paused.rs`](https://github.com/andrewreid/kanidm/blob/HEAD/server/lib/src/server/scim_outbound/tests/paused.rs),
[`handover.rs`](https://github.com/andrewreid/kanidm/blob/HEAD/server/lib/src/server/scim_outbound/tests/handover.rs)
and
[`operations.rs`](https://github.com/andrewreid/kanidm/blob/HEAD/server/lib/src/server/scim_outbound/tests/operations.rs)
cover a handover, a drain, a restore and the refused edit.

## Where expectations and behaviour differ

### From the design pages

**F1. Corrected.** Builds before `f4d49ec67130cc9a8b3bcfcb24def430b8ba70b8`, including 1.14.0-rc.5, don't record who
leaves while a destination is paused or disabled. Somebody whose account was deleted for good during that time could
keep an active account at the consumer. [FIX-01](https://github.com/andrewreid/kanidm/pull/60) corrects this. **The
pilot requires a build that contains it.**

**F2. Valid dates are refused.** [RFC 9110 §5.6.7](https://www.rfc-editor.org/rfc/rfc9110.html#section-5.6.7) requires a
recipient to accept all three date forms. Kanidm accepts one. A provider must not send the others, so this affects only
old servers and gateways. EVD-01 is planned to correct it.

### From the consumer's expectations

The [pilot page](https://github.com/andrewreid/vaultwarden/wiki/Kanidm-SCIM-Pilot) and the
[provisioning page](https://github.com/andrewreid/vaultwarden/wiki/SCIM-Provisioning) of the Vaultwarden fork state
these expectations.

| What the consumer states                                                      | What the exporter does                                                                                                                                                                                                                                                                                                                                               |
| ----------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1. 503 if a transition can't be committed                                    | Correct for a suspension. After a 503 to a create, that person is blocked, even if nothing was created                                                                                                                                                                                                                                                               |
| C2. At the limit for mass departures, stop further suspensions and new grants | The limit and the response are still open. With 403, each refused request stays held after the limit is lifted, until a **Retry** for that person and rule or a change of the request. A 200 that shows an active User doesn't confirm a suspension, so Kanidm sends it again. Once a read shows the User inactive, the suspension is settled                        |
| C3. After a lost create, a second POST gets a conflict                        | There is no second POST. Only the lookups settle it                                                                                                                                                                                                                                                                                                                  |
| C4. A POST after a DELETE with the same `externalId` creates a new User       | Kanidm never sends either. If a linked User is missing, the assignment is held and not replaced                                                                                                                                                                                                                                                                      |
| C5. `externalId` is a stable value                                            | It is, for the same destination, person and rule. A recreated rule gives a new one, and the login conflict then blocks it                                                                                                                                                                                                                                            |
| C6. A rename updates the managed data                                         | Kanidm sends a new `displayName`, never a new `userName`                                                                                                                                                                                                                                                                                                             |
| C7. `meta.version` matches the `ETag`                                         | Kanidm reads only the `ETag`. It would also accept a weak one, which this contract doesn't allow                                                                                                                                                                                                                                                                     |
| C8. Accurate discovery documents                                              | Kanidm doesn't read them                                                                                                                                                                                                                                                                                                                                             |
| C9. Optional emails in a create                                               | There are none in this profile. The consumer gets its address from `userName`                                                                                                                                                                                                                                                                                        |
| C10. An earlier request that is delayed leaves no stale grant                 | A delayed edit gets 412 if the suspension changed the version. A delayed create gives an active account. Kanidm suspends it after a later pass has verified it, as described in [Creates](#creates). While a create is uncertain, passes are scheduled after 30 seconds and then up to 10 minutes apart. That is a schedule for attempts, and no limit on the access |

## Points that need agreement

The consumer confirms:

1. The pinned values, and that its operator configures them as listed.
2. 403 for each refusal by policy, and only for the write that was refused.
3. The response to a create that it can't commit (C1). Recommended: 429 with `Retry-After` if it knows that nothing was
   created.
4. The limit for mass departures, the response when it is reached (C2), and who then uses **Retry**.
5. That its ingress sends one current `Date` as IMF-fixdate, adds no `Age`, and agrees with the clock for
   `meta.created`.
6. Strong entity tags that change with every visible change of the User, and ASCII logins in the pinned domain.
7. That it takes the address from `userName`, and binds without using a name or an address.
8. How its operator closes admission, and denies access for each departure during a pause, a quarantine or a time
   without a writer. A pause doesn't remove access.
9. The [obligations at sign-in](#obligations-of-the-consumer), including the check for a wrong issuer, in its own tests.
10. That a new account gives no access until it is confirmed, or that the risk in C10 is accepted.

The maintainer decides:

1. That the pilot requires a build that contains FIX-01. 1.14.0-rc.5 doesn't.
2. Whether **Retry** for one person at a time is enough after grants were stopped.
3. Whether a create that is blocked by an uncertain result is acceptable in the pilot, as no command clears it.
4. That `f964db29a23f7678a662f52ca1a0e47a66a629c9` is the build for the pilot. A later build needs the same cases again.
5. That the client isn't renamed, and the rule isn't recreated, during the pilot.
6. That somebody who returns before the suspension was sent keeps the account without a review, and that an edit which
   the consumer refused is then sent again without an operator.
7. Who keeps the list of departures, and compares it after a time without a writer or a restore.
8. Version 1 of this page, as part of the Baseline decision.
