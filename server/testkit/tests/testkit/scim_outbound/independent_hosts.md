# Independent-host rehearsal for outbound SCIM

Run this rehearsal on a maintainer-approved 1.14 release candidate with synthetic Users in an isolated environment.
Outbound SCIM is dormant at domain level 1.13. Record the separate schema review and mixed-level verification against
the exact candidate using the
[release gates](../../../../../book/src/developers/designs/scim_outbound_implementation.md#remaining-release-gates). The
[Linux guest rehearsal](../../../../../book/src/developers/designs/scim_outbound_implementation.md#linux-guest-and-recovery-checkpoint-on-26-december-2026)
documents earlier builds and their shared-hardware topology.

## Prepare the lab

1. Use two Kanidm writer-capable replicas, A and B, on independent host failure domains. Set up
   [mutual TLS replication](../../../../../book/src/repl/deployment.md), persistent service state and direct browser
   access to each replica. Put the disposable provider and the request observer outside both writer failure domains.
   Follow the [provider contract tests](README.md) to check the selected provider before the rehearsal.
2. Set up an external fence that survives host reboot and can block either host's access to the destination under test.
   Give the unrelated destination a separately fenceable endpoint. Use non-secret probes to verify each host's allow and
   deny paths and confirm B can still reach the unrelated destination while both writers are fenced. Restore baseline
   connectivity before configuring the destinations. The observer must distinguish A from B and the two destinations,
   delay an accepted request, record when it reaches the provider and read back complete inventory independently.
   Collect the daemon's `Reconciled outbound SCIM` and `Sending an outbound SCIM request` events to identify completed
   passes and local write attempts. Record provider requests separately. Use UTC timestamps or a shared event order.
3. Use the **Provisioning** pages and the
   [writer activation procedure](../../../../../book/src/developers/designs/scim_outbound.md#writer-activation) to give
   A the destination under test and B an unrelated destination. Record direct replica status, destination IDs,
   revisions, generations and provider IDs. Make a baseline change on each destination and verify the provider
   read-back.

## Stop conditions

Stop the case immediately if any of the following occurs. Fence both writers for the affected destination, preserve the
evidence and record the case as failed. Keep the unrelated destination reachable.

- A second create for the same assignment or a duplicate User.
- A different provider ID for the original User.
- A new write from A after fencing or draining it.
- Acceptance of a stale review, an unauthorised operator's request or an expired session's request.

Keep the affected writer fenced and leave recovery pending if isolation cannot be demonstrated, accepted work is still
in flight or unaccounted for, inventory is incomplete, or the offline mark or inactivity check fails. Record a gap when
you cannot observe the replica state required by a matrix row. Observe local write attempts even when the provider sees
zero requests behind the fence. Keep credentials and raw logs in the isolated lab.

## Run the rehearsal

1. **Planned handover.** Use **Drain writer for handover** on A and allow the drain state to replicate. Follow the
   [manual failover procedure](../../../../../book/src/developers/designs/scim_outbound.md#manual-failover) to transfer
   the destination to a fresh generation on B. Confirm A cannot reactivate the drained generation and that only B sends
   new writes for the destination. Use a fresh assignment and re-establish the initial designations before each crash
   case.
2. **Interrupted create.** Run the four combinations in the
   [handover matrix](../../../../../book/src/developers/designs/scim_outbound_implementation.md#replicated-recovery-and-host-restore).
   Hold A's `POST /Users` after the observer accepts it and before it reaches the provider. Control replication until B
   has the intended intent/link state. In the loss cases, commit removal of the last qualifying path before promoting B.
   Externally fence A and stop it without draining, then activate a fresh generation on B. Confirm B's first lookup for
   the assignment finishes while the request is still held and yields no matching User. The hold must prevent a second
   create. Commit a change for B's unrelated destination while recovery is pending and verify the change at its provider
   endpoint.
3. **Account for the request and review recovery.** In one case where the delayed create is expected to commit, use
   **Review writer recovery** on B with an elevated, authorised session before releasing the held POST. Then release the
   POST, record its terminal outcome and independently read the provider inventory. If the review was available and the
   create changed inventory, verify that **Accept writer recovery** rejects the stale review and leaves the hold in
   place. Record the stale-review check as unverified if the review was unavailable or the inventory stayed unchanged.
   Confirm there is one matching User with the original `externalId` and provider ID when the create succeeded. In the
   loss cases, verify suspension on that ID when ownership is proven, or verify the unresolved User stays unchanged.
   Verify that acceptance by an unauthorised operator or an expired session is rejected and the destination stays held.
   Accept a fresh review only after verifying the fence and accounting for A's in-flight work. Confirm a fresh eligible
   assignment creates once and a User with unverified ownership remains held until evidence justifies ordinary
   reconciliation. Keep A fenced through reconnection until its activation is cleared and B's designation has arrived.
   Then verify A stays inactive and only B issues new writes for the transferred destination.
4. **Full host copy and boot.** Follow the
   [full host copy procedure](../../../../../book/src/developers/designs/scim_outbound.md#full-host-copy-rehearsal) with
   an isolated copy containing the database and adjacent activation record. Seed a pending suspension before making the
   cold copy. Keep the original isolated. With the copy's service stopped and provider access fenced outside the image,
   use the database owner account to mark the copy.

   ```sh
   kanidmd --config-path /path/to/server.toml database mark-scim-restored
   ```

   Boot the marked copy and record the boot and service identities, inactive writer status, retained links and pending
   suspensions. Observe a reconciliation pass while isolated and verify zero local write attempts and zero provider
   requests. Follow the same procedure for controlled reactivation with a fresh generation and read back the verified
   suspension on the original ID.

## Evidence record

Copy this record and add one row per case. Use synthetic IDs or redacted references and link the sanitised observations.

- Candidate commit, daemon and browser artifact hashes, running domain levels, schema review and mixed-level test
  results.
- Provider version and configuration, writer and provider failure domains, replica and boot IDs, and fence location.
- Baseline inventory, local dispatch and provider request sources, and fence probe results for each path.

| Case                                                | Inputs and observed replica state                      | Ordered observations                                                                                    | Result and evidence |
| --------------------------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------------------------------------- | ------------------- |
| Planned transfer                                    | Destination, writer generations and drain state        | Drain, replication, activation, new write                                                               |                     |
| Interrupted create (one row per matrix combination) | Eligibility and source of intent/link evidence on B    | A POST held, A fenced, B lookup, unrelated B write, provider outcome, recovery decision, A reconnection |                     |
| Marked host copy                                    | Original and copy identities, restore mark exit status | Fence before boot, inactive pass, controlled reactivation, pending suspension read-back                 |                     |

For each affected User, record the matching inventory count, `externalId`, provider ID and `active` state before and
after. For each phase, record the local dispatch and provider write counts by host and destination. Mark each case as
passed, failed or unverified. Record whether the pre-commit review was available and the result of any stale acceptance
attempt. Include any observation gap, retained hold and cleanup result.

Keep Stalwart address-based grants disabled where reservation enforcement remains unproven. In the
[tested configuration](../../../../../book/src/developers/designs/scim_outbound_implementation.md#disposable-provider-evidence-on-26-december-2026),
an administrator rename allowed reuse of a former primary address. Actual mail-client acceptance has its own
[pilot checks](../../../../../book/src/developers/designs/scim_outbound_implementation.md#client-access-and-directory-work).
