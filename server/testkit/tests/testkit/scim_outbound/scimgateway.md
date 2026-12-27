# Non-mail Users on SCIM Gateway

On 26 December 2026 the generic directory writer, exporter HTTP transport and
[independent contract tests](README.md) ran against
[SCIM Gateway 6.3.2](https://www.npmjs.com/package/scimgateway/v/6.3.2) (MIT).
The published `plugin-loki` served SCIM 2.0 with its in-memory store and two synthetic seed Users.
The provider ran unchanged on loopback with direct TLS.

## Generic directory writer

`live_generic_writer` passed with real query transactions and the test-only schema. The writer
created a Staff User with a plain login. An independent client added a work email. After the
test granted Consulting access and changed the person's display name, the writer created a
distinct Consulting User with that email as its login and updated Staff's display name.
Removing the final Staff membership suspended Staff on the original ID. Independent reads
showed that both changes preserved the contact and that Consulting remained active and unchanged
after the suspension.

The proxy forwarded exactly two creates. Staff's stored attempts were `Create`, `UpdateDisplayName`
and `Suspend`, all confirmed for the same ID. The contact never appeared as an alias in those
outcomes and the writer recorded no managed alias. Directory verification passed. The run logged
missing draft attributes during replication lookups. It did not test replication, a persistent
restart, administrative holds, mail aliases or enforcement of stale ETags.

## Transport and provider contract

These logins ended in `-staff` or `-consulting`. All nine selected tests passed. Two report
capabilities, so check the output even on a pass.

- The exporter sent one create. After the proxy lost the response the two filtered lookups identified
  the original provider ID. Independent inventory counted one matching User. The exporter read
  `active: true`, suspended that ID by PATCH and read back `active: false`.
- The independent client reproduced all five [failure decisions](README.md#decision-table).
  Suspending Staff retained its ID, login and external ID and left Consulting unchanged.
- The provider returned a User, Location, ETag, creation time and HTTP Date. Immediate lookup worked.
  The probe read five inventory pages. A separate inventory included the preloaded `john.smith`
  without an external ID.
- **Duplicate external IDs were accepted.** The equality filter matched a change of case but rejected
  a shortened prefix. Duplicate logins returned 409 `uniqueness`. Check the exact returned identifiers
  and hold ambiguous matches. The probe's `userName co "sam"` returned 200, so it did not establish
  how the provider handles an unsupported filter.

A second run of the exporter test added an unrelated work email to the new User before recovery.
A different User could use that address as its login. A separate SCIM client changed the first
User's display name. The contact survived both that edit and the exporter's suspension. The
second User remained active with the same login.

## Reproduce

Run both blocks in one fresh Bash shell from the repository root with Node.js 24.15.0, npm, OpenSSL and
curl. Use free loopback ports 19884 and 19885. The lab directory holds its own certificate authority,
token and synthetic records. Exiting the shell stops the servers and removes the directory.

```bash
set -eu
umask 077
lab=$(mktemp -d)
provider= relay=
trap 'if [ -n "$relay" ]; then kill "$relay" || true; fi
      if [ -n "$provider" ]; then kill "$provider" || true; fi
      rm -r "$lab"' EXIT

pushd "$lab"
npm install --registry=https://registry.npmjs.org --ignore-scripts --no-audit --no-fund --prefix . scimgateway@6.3.2
openssl rand -hex 24 > token
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj /CN=lab-ca \
  -keyout ca.key -out ca.pem -addext basicConstraints=critical,CA:TRUE
openssl req -newkey rsa:2048 -nodes -subj /CN=localhost -keyout server.key -out server.csr
printf '%s\n' 'subjectAltName=IP:127.0.0.1' 'extendedKeyUsage=serverAuth' > extensions
openssl x509 -req -in server.csr -days 1 -CA ca.pem -CAkey ca.key -CAcreateserial -extfile extensions -out server.pem
mkdir config lib
cp node_modules/scimgateway/lib/plugin-loki.ts lib/
node <<'JS'
const fs = require('node:fs')
const config = require('./node_modules/scimgateway/config/plugin-loki.json')
const gateway = config.scimgateway
gateway.port = 19884
gateway.localhostonly = true
gateway.auth.basic = []
gateway.auth.bearerToken[0].token = fs.readFileSync('token', 'utf8').trim()
gateway.certificate.key = process.cwd() + '/server.key'
gateway.certificate.cert = process.cwd() + '/server.pem'
gateway.log.loglevel.file = 'off'
fs.writeFileSync('config/plugin-loki.json', JSON.stringify(config))
JS
SEED="$(openssl rand -hex 24)" node --dns-result-order=ipv4first --import=tsx lib/plugin-loki.ts &
provider=$!
popd
export SCIM_LIVE_PROVIDER='SCIM Gateway 6.3.2 plugin-loki (in-memory)'
export SCIM_LIVE_ENDPOINT=https://127.0.0.1:19884
export SCIM_LIVE_CA_FILE="$lab/ca.pem" SCIM_LIVE_TOKEN_FILE="$lab/token"
export SCIM_LIVE_LOCAL_LOGIN=john.smith SCIM_LIVE_HOLD_FILE="$lab/hold.json"
export SCIM_LIVE_STAFF_SUFFIX=-staff SCIM_LIVE_CONSULTING_SUFFIX=-consulting
curl --noproxy '*' --retry 5 --retry-connrefused --cacert "$lab/ca.pem" -fsS "$SCIM_LIVE_ENDPOINT/ping"
cargo test --locked -p kanidmd_testkit --test integration_test -- \
  scim_outbound::live:: live_transport_lost_response_and_suspend --ignored --nocapture --test-threads=1 \
  --skip live_independent_hold --skip live_alias --skip live_suspended_primary --skip live_former_primary

# The writer needs only the endpoint, token file and CA. It creates its own synthetic logins.
RUST_LOG=info cargo test --locked -p kanidmd_lib live_generic_writer -- --ignored --nocapture
```

For the contact check, put a second loopback listener between the test's fault proxy and SCIM
Gateway. It forwards the original SCIM bodies and makes separate requests before releasing the
201 response to the fault proxy. The test still drops that response. Require both a passing test
and the listener's `Contact and second login preserved` message.

```bash
pushd "$lab"
cat > contact.mjs <<'JS'
import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import https from 'node:https'

const upstream = 'https://127.0.0.1:19884'
const auth = 'Bearer ' + readFileSync('token', 'utf8').trim()
const headers = {authorization: auth, 'content-type': 'application/scim+json'}
async function scim(path, method = 'GET', body) {
  const reply = await fetch(upstream + path, {headers, method, body: JSON.stringify(body), redirect: 'error'})
  assert.equal(reply.status, method === 'POST' ? 201 : 200)
  return reply.json()
}
const patch = (path, op, field, value) => scim(path, 'PATCH', {
  schemas: ['urn:ietf:params:scim:api:messages:2.0:PatchOp'],
  Operations: [{op, path: field, value}]
})

let item, peer
const tls = {key: readFileSync('server.key'), cert: readFileSync('server.pem')}
https.createServer(tls, async (req, res) => {
  const {method, url} = req
  assert(req.headers.authorization === auth && url.startsWith('/Users'))
  const chunks = []
  for await (const chunk of req) chunks.push(chunk)
  const body = chunks.length ? Buffer.concat(chunks) : undefined
  const reply = await fetch(upstream + url, {method, headers, body, redirect: 'error'})
  const bytes = Buffer.from(await reply.arrayBuffer())
  if (method === 'POST') {
    assert.equal(reply.status, 201)
    const {id, userName, externalId, emails} = JSON.parse(bytes)
    assert(!userName.includes('@') && !emails)
    const address = externalId + '@example.org'
    const path = '/Users/' + encodeURIComponent(id)
    await patch(path, 'add', 'emails', [{type: 'work', value: address}])
    peer = await scim('/Users', 'POST', {
      schemas: ['urn:ietf:params:scim:schemas:core:2.0:User'],
      userName: address, externalId: crypto.randomUUID(), active: true
    })
    assert(peer.id !== id && peer.userName === address && peer.active)
    await patch(path, 'replace', 'displayName', 'Sam L')
    item = await scim(path)
    assert(item.active && item.displayName === 'Sam L' && item.emails[0].value === address)
    assert(item.id === id && item.userName === userName && item.externalId === externalId)
  }
  if (method === 'PATCH') {
    assert.equal(url, '/Users/' + encodeURIComponent(item.id))
    const suspended = await scim(url)
    assert.equal(suspended.active, false)
    for (const key of ['id', 'userName', 'externalId', 'emails', 'displayName']) {
      assert.deepEqual(suspended[key], item[key])
    }
    const other = await scim('/Users/' + encodeURIComponent(peer.id))
    assert(other.active && other.userName === peer.userName && other.id === peer.id)
    console.log('Contact and second login preserved')
  }
  const outgoing = Object.fromEntries(reply.headers)
  delete outgoing['transfer-encoding']
  res.writeHead(reply.status, outgoing)
  res.end(bytes)
}).listen(19885, '127.0.0.1')
JS
NODE_EXTRA_CA_CERTS="$lab/ca.pem" node contact.mjs &
relay=$!
popd
sleep 1
SCIM_LIVE_ENDPOINT=https://127.0.0.1:19885 \
  cargo test --locked -p kanidmd_testkit --test integration_test -- \
  live_transport_lost_response_and_suspend --ignored --nocapture
```
