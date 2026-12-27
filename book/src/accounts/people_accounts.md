# People Accounts

A person represents a human's account in Kanidm. The majority of your users will be a person who will use this account
in their daily activities. These entries may contain personally identifying information that _is_ considered by Kanidm
to be sensitive. Because of this, there are default limits to who may access these data.

## Creating Person Accounts

Members of the `idm_people_admins` group have the privileges to create new persons in the system. By default `idm_admin`
has this permission.

```bash
kanidm login --name idm_admin
kanidm person create demo_user "Demonstration User" --name idm_admin
kanidm person get demo_user --name idm_admin
```

Kanidm allows person accounts to include personally identifying attributes, such as their legal name and email address.

Initially, a person does not have these attributes. If desired, a person may be modified to have these attributes.

```bash
# Note, both the --legalname and --mail flags may be omitted
kanidm person update demo_user --legalname "initial name" --mail "initial@email.address"
```

> [!NOTE]
>
> Specify the mail attribute multiple times to associate multiple addresses (read: email aliases) with a person account.
> The first mail attribute set will be the primary mail address and all subsequent addresses will be aliases.

You can also use anonymous to view accounts - note that you won't see certain fields due to the limits of the anonymous
access control profile.

```bash
kanidm login --name anonymous
kanidm person get demo_user --name anonymous
```

> [!NOTE]
>
> Only members of `idm_people_pii_read` and `idm_people_admins` may read personal information by default.

Also

> [!WARNING]
>
> Persons may change their own displayname, name and legal name at any time. You MUST NOT use these values as primary
> keys in external systems. You MUST use the `uuid` attribute present on all entries as an external primary key.

## Operator-defined person fields in the downstream fork

Install the fork build and confirm domain level 1.13 on every replica. On every node set the same
top-level `schema_manifest_publisher` in `server.toml`. Use the exact `[replication].origin` of the designated
publisher. Give each replica a unique replication origin, even when they share the public HTTPS URL.
A standalone server can use its HTTPS origin. Restart the daemons to apply the setting.

```toml
schema_manifest_publisher = "repl://idm-primary.example.com:8444"
```

Revision 1 pins the configured publisher identity in the manifest. Keep that identity on every replica
when adding replication to a standalone server or changing the publisher's replication hostname or port.
On the sole publisher, set `schema_manifest_local_origin` to that original identity before starting with
the new network origin. For example, a server that originally published using its standalone HTTPS origin
keeps these settings when it adds `[replication]` with its actual `repl://` address:

```toml
schema_manifest_publisher = "https://idm-primary.example.com/"
schema_manifest_local_origin = "https://idm-primary.example.com/"
```

Set only `schema_manifest_publisher` on the other replicas. Keep the previous publisher offline if replacing
the host. The local setting binds that publisher to the original identity and must appear on only one node.

A member of `idm_schema_admins` can apply a
[person schema manifest](https://github.com/andrewreid/kanidm/blob/HEAD/examples/person-schema-manifest.json)
on the designated publisher. The manifest is stored in the domain database and extends the compiled schema.
A manifest permits up to 64 optional, single-valued text fields on persons. Choose names with an `ext_` prefix
and a suffix beginning with a letter, followed by letters, digits or underscores. Use ASCII and at most
64 characters per name. The publisher stores names in lowercase and assigns a stable UUID to each field.

```sh
kanidm system domain apply-schema-manifest examples/person-schema-manifest.json --name admin
kanidm system domain show-schema-manifest --name admin
```

Set `expectedHash` to `null` for revision 1. For an update, use the next revision number and the active
`hash` shown by `show-schema-manifest`. Include all previously published fields. An update can add
fields and change labels, and preserves the name, type and UUID of every published field. The publisher checks the expected hash
inside the schema write transaction, so an edit based on an older revision is rejected.

### Labels

A field can have a label, which people see in place of its name. Set `formatVersion` to 2 and add a `label` to
the field. It has 1 to 64 characters on one line. A field that you list without a label keeps the one that it has,
so a file from before there were labels still works.

```json
{ "name": "ext_dogsName", "label": "Name of your dog", "syntax": "string" }
```

**Upgrade every replica before you publish the first label.** The first label changes the format of the active
manifest from 1 to 2, and it stays at 2. A server that only knows format 1 refuses such a manifest: it reports an
error, stops applying changes from its suppliers, and catches up once it is upgraded. For the same reason, a
server can't go back to a version that only knows format 1 with the same database. Take a backup before you
publish the first label if you want to keep that option. Restore later backups only with a version that knows
format 2.

### Integrity

Replicas verify the SHA-256 hash of the canonical `document` before using it. Canonical JSON has no
formatting whitespace, uses the field order `formatVersion`, `revision`, `publisher`, `personAttributes`,
and sorts attributes by their lowercase names. Each attribute uses the field order `name`, `label`,
`syntax`, `uuid`, without `label` if it has none. Replicas load the schema and prepare its indexes before applying dependent values. A replica
that is behind can catch up through normal replication. If two replicas report the same revision with
different hashes, they report drift and stop applying that batch. The check also runs when a poll has
no entry changes.

### Access to fields

Users who are members of both `idm_schema_admins` and `idm_access_control_admins` can add a field and choose
who has access to it in one step with `POST /scim/v1/PersonField`, and change the label and access later. The
server keeps that access in access control profiles named `custom_field_read_<uuid>`,
`custom_field_change_<uuid>` and `custom_field_own_<uuid>`, with the UUID of the field. Create your own
profiles for anything else, because a later change of the access replaces these. Members of the chosen group
see the field of everybody, and change it for everybody without high privileges. To look up people, they also
need permission to see them, for example as members of `idm_people_admins`. Without it, they can still find
the values with a search. A group can't be deleted while it is the only one that a profile gives access to.

Publishing a manifest with the command line tool grants no access to field values. After the schema has reached all replicas, a member
of `idm_access_control_admins` can grant permissions by creating a scoped access-control profile. For example,
send this request body to `POST /v1/raw/create` to grant `idm_people_admins` access to `ext_eyecolour` on
the person account named `example-person`.

```json
{
  "entries": [{
    "attrs": {
      "class": ["access_control_profile", "access_control_search", "access_control_modify",
                "access_control_receiver_group", "access_control_target_scope"],
      "name": ["example_person_eye_colour"],
      "acp_receiver_group": ["idm_people_admins"],
      "acp_targetscope": ["{\"and\":[{\"eq\":[\"class\",\"person\"]},{\"eq\":[\"name\",\"example-person\"]}]}"],
      "acp_search_attr": ["ext_eyecolour"],
      "acp_modify_presentattr": ["ext_eyecolour"],
      "acp_modify_removedattr": ["ext_eyecolour"]
    }
  }]
}
```

To edit an authorised field, send a JSON array with one string to `PUT /v1/person/<id>/_attr/ext_eyecolour`.
An empty array clears the value. Field values are stored independently of the person's display name.

### Operating the publisher

Direct publication requests to the configured publisher, such as by selecting its HTTPS endpoint in
the client configuration. The other replicas continue using their installed schema while the publisher is down.

`kanidmd database restore` and an explicit backup refresh pause publication on the restored database. The
pause survives restarts and ordinary replication. To recover only the publisher, keep the other replicas and
their newer data. Check their active revision and hash with `show-schema-manifest`. Perform an ordinary
refresh of the restored publisher from a current replica to recover both the schema and the directory data.
Before resuming, verify that the publisher's active revision and hash match the current replicas. If replicas
disagree, resolve the drift before publishing.

Once you have verified the hash, run the local administration command against the running publisher with the
hash from the current replicas. The daemon checks it against the current database in its write transaction and
logs the decision.

```sh
kanidmd resume-schema-publication <verified-hash>
```

Use `none` only after verifying that the authoritative directory has no installed manifest.
Filesystem snapshots and direct database copies do not set the pause. Use the supported database restore or
backup refresh workflow when replacing the publisher's database.

Back up the domain before changing its schema. Ordinary same-domain refresh requires a supplier that has at least
the consumer's current revision and all of its active fields. A matching revision must also have the same
canonical hash. To recover the **entire directory** from an older
backup, stop writes and shut down every replica. Restore the backup on the authoritative supplier. Start that
supplier with outbound replication disabled and `allow-pull` entries for the consumers, then verify its restored
data. Start each consumer with one `pull` entry pointing to the authoritative supplier. Keep all other replication
links disabled until every replica has been recovered. Use daemon restarts to apply replication configuration
changes. Use `kanidmd show-replication-certificate` to verify that the restored supplier's current certificate
matches each consumer's `supplier_cert` and that each consumer's certificate matches the supplier's `consumer_cert`
for that consumer. Run the local daemon administration command on each existing same-domain consumer using the
supplier's exact configured replication URL:

```sh
kanidmd refresh-replication-consumer \
  --i-want-to-refresh-this-servers-database \
  --restore-schema-from repl://backup-supplier.example.com:8444
```

This replaces the entire consumer database, including any writes after the backup. If the command loses its
connection, inspect the daemon logs and verify the database before retrying. Verify the restored schema and data
on every replica before restoring the normal configuration and resuming writes. For whole-directory recovery or
restoring a standalone server, use the verified hash from the intended backup state to resume publication on
the running publisher. Keep the original `schema_manifest_publisher` setting on all nodes throughout recovery.

## Account Validity

Kanidm supports accounts that are only able to authenticate between a pair of dates and times; the "valid from" and
"expires" timestamps define these points in time. By default members of `idm_people_admins` and `idm_service_desk` may
change these values.

> NOTE: If the person is a member of `idm_high_privilege` then these changes are not allowed. This is to prevent
> `idm_service_desk` and similar roles from denial-of-service attack by resetting the credentials of higher privileged
> accounts. If a person who is a member of `idm_high_privilege` requires a validity change, this must be initiated by a
> member of `idm_people_admins`.

The account validity can be displayed with:

```bash
kanidm person validity show demo_user --name idm_admin
user: demo_user
valid after: any time
expire: never
```

```bash
kanidm person validity show demo_user --name idm_admin
valid after: 2020-09-25T21:22:04+10:00
expire: 2020-09-25T01:22:04+10:00
```

These datetimes are stored in the server as UTC, but presented according to your local system time to aid correct
understanding of when the events will occur.

You may set these time and date values in any timezone you wish (such as your local timezone), and the server will
transform these to UTC. These time values are in ISO8601 format, and you should specify this as:

```shell
YYYY-MM-DDThh:mm:ssZ+-hh:mm
Year-Month-Day T hour:minutes:seconds Z +- timezone offset
```

Set the earliest time the account can start authenticating:

```bash
kanidm person validity begin-from demo_user '2020-09-25T11:22:04+00:00' --name idm_admin
```

Set the expiry or end date of the account:

```bash
kanidm person validity expire-at demo_user '2020-09-25T11:22:04+00:00' --name idm_admin
```

To unset or remove these values the following can be used, where `any|clear` means you may use either `any` or `clear`.

```bash
kanidm person validity begin-from demo_user any|clear --name idm_admin
kanidm person validity expire-at demo_user clear|epoch|now --name idm_admin
```

To "lock" an account, you can set the `expire_at` value to `now` or `epoch`. Even in the situation where the "valid
from" is _after_ the `expire_at`, the `expire_at` will be respected.

These validity settings impact all authentication functions of the account (kanidm, ldap, radius).

### Allowing people accounts to change their mail attribute

By default, Kanidm allows an account to change some attributes, but not their mail address.

Adding the user to the `idm_people_self_mail_write` group, as shown below, allows the user to edit their own mail.

```bash
kanidm group add-members idm_people_self_mail_write demo_user --name idm_admin
```
