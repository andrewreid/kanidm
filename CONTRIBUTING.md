# Contributing to the andrewreid/kanidm downstream fork

This fork accepts human-authored and AI-assisted contributions. A human contributor is accountable for every submission. Fork maintainers own technical decisions, reviews and releases. This policy applies to this fork and its spaces. Upstream requires human-authored code and documentation in its contributions. Before contacting upstream, a human maintainer checks its current policy and discloses AI assistance where required. [Upstream AI policy](https://github.com/kanidm/kanidm/blob/master/book/src/developers/ai_llm_policy.md)

## Submitting a change

1. Open a fork issue or PR that states the operator or user problem, the intended change and the affected upstream baseline. Discuss protocol, data model, migration, privilege, or deployment changes with maintainers before implementing them.
2. Keep the PR focused. List public behaviour changes, compatibility implications, tests and known gaps. Include upstream commits for imported fixes and identify downstream-only behaviour. Work through the supported entry points and retain tests for caller-visible behaviour.
3. For material AI assistance, name the tool, describe its role, and state what you independently checked. Material assistance includes generated or substantially revised code, tests, design, documentation or analysis that informs the submission. Routine formatting and spelling correction need no disclosure. Disclose relevant provenance without sharing raw prompts or confidential material.
4. Read and understand every submitted change, including generated tests and dependency updates. Verify claims against source or observed results. Remove unsupported content and check generated material for provenance and licence compatibility. Maintainers may request revisions, independent evidence or clearer provenance.
5. Use tools appropriate for the data they receive. Keep secrets, real tenant or user data, private code and embargoed findings out of services unless the project owner has specifically approved the environment and its handling controls for that data. Use synthetic fixtures and sanitised traces by default.

## Verification and review

All PRs require applicable CI and human maintainer review. Before opening a PR, run the relevant formatting, build and test commands and record results. Existing Cargo, testkit, JS, Python and docs checks are the starting point. For browser changes, verify keyboard and focus behaviour, empty and error states, and user-visible results on the actual route. Use the existing server and browser test harnesses where applicable.

Treat changes to authentication, authorisation, session and browser trust boundaries, credential or token handling, PKI, privileged administrative actions, synchronisation, schema, migrations, replication, or build and release trust as security-sensitive. Require approval from one human maintainer. A maintainer may approve their own change after a dedicated security review of the final diff, separate from writing it, with the result recorded in the PR. Seek an independent human review where one is available, particularly for authentication, OAuth2, cryptography and migrations. Automated checks and AI-assisted reviews support the maintainer's decision and do not replace it.

For security-sensitive PRs, document the actor, assets, trust boundary and invariants. Provide targeted tests that prove allowed and denied behaviour, including delegated and stale sessions where relevant. Verify transaction outcome, audit attribution and secret redaction. For operational changes, document compatibility, rollback or restore, and evidence from a representative rehearsal. Keep confidential details in the private record. Emergency security releases still require a maintainer's security review and a durable decision and follow-up record.

## Security reports and releases

Report suspected vulnerabilities privately through the fork's published security intake. Maintainers must publish a monitored private reporting route and name a primary and backup owner before releasing artifacts. Provide affected versions, observed impact and sanitised evidence. Maintainers coordinate disclosure with affected parties and upstream where relevant, following the receiving project's policy. Human maintainers verify and approve security reports and external submissions.

Release maintainers publish the upstream base, downstream commit, tested compatibility, source location, release notes and immutable artifact identifiers. Build and promotion jobs use separate privileges. Release notes document support windows and upgrade and restore paths.

## Licensing and attribution

Submit contributions under MPL 2.0 unless maintainers agree on compatible terms for separately licensed material. You confirm that you have sufficient rights to submit the material under the applicable terms. Preserve the inherited licence, copyright notices and attribution, and comply with third-party licences. Document the source and licence of imported code, dependencies and assets. Rework or omit material whose origin or distribution rights cannot be established.

When distributing binaries or container images, provide recipients with access to the corresponding MPL-covered source, including changes to covered files, and how to obtain it. Include the relevant notices and identify any separately licensed components and their terms. Use fork branding and identify Kanidm as the upstream project. The MPL's trademark limitations apply separately from its source licence. [Repository licence](https://github.com/andrewreid/kanidm/blob/master/LICENSE.md) · [MPL 2.0](https://www.mozilla.org/en-US/MPL/2.0/) · [Mozilla MPL FAQ](https://www.mozilla.org/en-US/MPL/2.0/FAQ/)
