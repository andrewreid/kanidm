# Outbound SCIM extraction provenance

This downstream-only final-tree extraction started from `andrewreid/kanidm` master `01b24a46f81e859ec6159d3dd06e27367634be83` (1.13.0-dev).
The current target baseline is master `7d1d679c6f0be816915fbf0aed20a366ac7e2489`, including transaction publication from PR #17 and service-account administration from PR #16.
The authoritative source is the local integration commit `60a8f5af773c21c74870a78dae4627ce6ebd3f3f` on `scim/stage3-integration`, descended from `88e50153753e97b9867694170b1d84ebde3660ac`.
No upstream commits are imported or rebased by this change. Current downstream master was merged with its history intact; MPL 2.0 licence and notices remain intact.
The source branch and original commits remain available locally; this manifest records their exact identities without claiming new authorship.

The dedicated SCIM protocol, evaluator, durable storage, ACPs, provider client, writer, API, browser, testkit and restore files are copied from the source final tree.
Shared files retain only SCIM registration, caller authorisation, transaction wakes/invalidation, raw mutation protection, manifest string fields, secret diagnostic redaction, persistent daemon locks and replication fixes.
The current master people, groups and OAuth client routes are preserved and composed with the SCIM routes.
The draft 1.14 migration installs SCIM schema and ACPs only; private-profile definitions remain a separate follow-up before activation.
DCR, relay, profile admission and coordination runtime, configuration and tests are excluded. The source design records their independent programs and historical evidence; links to omitted designs reference the exact source tree.
No release target or replication limit is raised, and no provider, cluster or production action is performed.

The source had 219 changed paths and 75,344 insertions against its merge base. This extraction is independently validated; historical combined-tree passes and disposable host/provider/browser rehearsals are not current extraction evidence.
AI tools (OpenAI Codex and Claude) materially assisted source implementation, extraction, tests and review. Human maintainer security/schema review, merge, release and activation remain required.

## Reviewed fix wave and baseline merge

The five reviewed fix lanes were integrated as original commits in the order below, with `git cherry-pick -x` recording each origin. Local dependency copies were excluded. Each final owner range and follow-up delta received an exact Claude Opus 5.6 review at high effort in the maintainer's local review record; this supports the required human review and does not replace it.

The fix wave retains durable confirmed-removal evidence for uncertain creates and alias updates, repairs absent selectors without granting access to hidden live sources, reapproves current mapping authority without changing assignment identities, and exposes an explicit effective enable/recovery capability. Worker fixes preserve read backoff, independent-destination progress, coherent time and validity scheduling, final caller revalidation and shutdown errors. Browser fixes preserve mutation errors and announcements, permission gates and confirmation evidence. Restore preflights unavailable input before invalidation and returns failures through the real CLI, while persistent-lock compatibility remains intact.

After the 19 fix commits, then-current master `2610d7c38a20f4a099c23da12a737f49da424a11` was merged as `dbec2638251bc21b520f907b1aff7ea69397935f`. Two conflicts were resolved: the library manifest keeps the union of SCIM test dependencies with one `tempfile` entry; the query transaction retains PR #17's prepared owner, durable/backend and outer-cache publication, then releases both transaction tickets before notifying the SCIM worker. No DCR, relay or private-profile code was imported. The generic transaction fix is inherited baseline behavior, not a second implementation in this SCIM change.

| Lane | Reviewed original | Integrated commit |
| --- | --- | --- |
| shared | `6a6dc47479d93bd8cdcd5ecc642e38e3da445661` | `cd7bd0af406c7912d1926ec4fa1417c58f04349e` |
| shared | `810b4ed62477ddb57c6de206d96d44bf9433f6b3` | `72cc156094220f33a9cf8d0cf5cecc0fc5068911` |
| shared | `447c8f4c4b26c46b54a14a82a2526358055ddc01` | `a008f4a717d8fbcb06d02ab48b36d0f072d202b7` |
| intent | `1b764890aa119479362d597e8a85a466aa799327` | `2cf38be31f2362ca7e4df272c89e1db7efc86078` |
| dependencies | `259a1ebee6cb96bb22d90c6ab200abbae8eca716` | `67945f2fa203c9701eb028a665fe503944ea8576` |
| dependencies | `bd234cd2e682f8ef6ec4e6824928a066a40b410d` | `94d3119d4321fc5a72249f87d6833482e4794cc5` |
| worker | `66bf594e2e8a3a3c9e3605a2f3556675e7429b8b` | `10cd114fc79a80ed416daf651886402eaf6ff97e` |
| worker | `e5594fd47dc287455d165e1ba2715ce1d7fb2bfa` | `5042b9e87cf6ed8dd15ade7a37fc7ef53b9d8592` |
| worker | `4235c4f744c73f06126b9cb903297dcd150a0ce7` | `f4ae9d22ff75e22d018f2b5b0f535b9f4b1f2f58` |
| worker | `0de37220a646302d776fbc1adc86f25327d60ab5` | `1446989291bba98ee6e5fb1a407398be7b01580a` |
| admin | `180a871ce06f91f108552500f12ef88253a42f54` | `50a25b64534886f34aa03761e8d77f88f70cfc95` |
| admin | `0b722b0225e672ec0ca27498474621d715b3ec6d` | `6121e1c6d1de95892131a79f0d156aa4144bcd6e` |
| admin | `3148db1d228409593dc55cb9f68ca8aafa189a87` | `324af735137dba67f85c6d74244c59cbf7feb1d3` |
| admin | `3d166271881b999bbc9d9fc8e0cb526f14120635` | `20161ac4e801151a2f2ec3b8ea8d1a4f2c15493a` |
| admin | `82cce4c6d36549294b5d52e5db9a58acb74d792b` | `ea8095462462d879ed290d7725aea47ef0e8432e` |
| ui | `7c19884d418decf9e6800131ee0c96de355a31e0` | `c2b83fa056b1c2ee86e06e68ef32d541921a603e` |
| ui | `7b53a29b74c581fb5fb7a0cad160684c179c1073` | `b9ba0cf37992f2c9f3f107228f0a4fe36866e8ce` |
| ui | `46052fd479c39911cdac85cfaf74955d720c8430` | `6af7e1b904688591b46e02d1af6d2ffefbc31947` |
| ui | `dc46fe74ee5b54f7359f042acd91f664454ecb06` | `726196183341453cd3e697b74d5244cd9ffe5d08` |

## Final validation and service-account merge follow-up

The final feature review found one Low mismatch between stored endpoint/token settings and the runtime client's binding restrictions. Reviewed original `c07af544f14fb856cb4d58ad8b35a3454ef7b3e1`, integrated as `9b3608d8014a0f7974d23e3486e7bd22c7a2be29`, rejects unbindable values before saving them and adds unchanged-state rejection tests. Reviewed original `4f5ccfe6abf439e4e900b8641efe7932a965ed5f`, integrated as `e938165f2710082e4882b078e0b36626d45d350e`, adds the explicit reapproval action label required by the core actor's exhaustive audit match. Separate reviewed cleanup `248c7a65ffd286c5acf263839120d4217484462d` removes two unused daemon test dependencies and only their corresponding lockfile dependency rows, without changing package versions.

Current master `7d1d679c6f0be816915fbf0aed20a366ac7e2489` was fetched and merged as `fd76d5df6c9b680ff19b8d7220a1d02a4870c32d`. The only conflict was the router: both outbound SCIM lazy routes and service-account list/detail routes are retained and registered, together with the existing people, group and OAuth client routes. Navigation, shared messages, HTTP/API behavior, tests and service-account controls were preserved from master. No DCR/profile program was imported and no activation gate was raised. Exact merged-tree validation and targeted merge-delta review are recorded in the PR.

## Source commit record

The following exact source commits touched retained paths. Shared-file commits can also contain excluded DCR/profile hunks; inclusion here records provenance, not a claim that every hunk was imported.
The final-tree source commit above is authoritative when intermediate commits differ. Subjects are preserved for traceability.

| Commit | Original author | Subject |
| --- | --- | --- |
| `87bbe2764ce45a3b84231b7806bda931d0c0a0d0` | Andrew Reid <andrew@reid.ee> | Document outbound SCIM, OAuth2 dynamic registration and the Stalwart implementation plan |
| `66c53e5b44ff21df66aa3681fa90c0b20d8361eb` | Andrew Reid <andrew@reid.ee> | Plan parallel Claude and Codex delivery for outbound SCIM |
| `8c74a5098914bb3124b37b2acbb4b83a4b39f8a5` | Andrew Reid <andrew@reid.ee> | K1: evaluate outbound SCIM assignments without side effects |
| `150098e751b4be1e8f9d9cccd753f13f84265e63` | Andrew Reid <andrew@reid.ee> | Add outbound SCIM provider contract tests |
| `20d7a5fa66bd5af005aba7dfa45ece2a1c41529f` | Andrew Reid <andrew@reid.ee> | Keep SCIM suspension independent of login drift and count retained mailboxes |
| `aa88adb82628f06ae775a0d9cfe1de00023c248f` | Andrew Reid <andrew@reid.ee> | Integrate C1 and K1 and verify Sam's assignment UUIDs over HTTPS |
| `29cfd1cf727c7ec68506d85a0f48fa5162b99b8a` | Andrew Reid <andrew@reid.ee> | Count linked SCIM mailboxes even when current validation rejects the login |
| `a83db7c8b0e878cbda21ddf1796bf43ee9ab2825` | Andrew Reid <andrew@reid.ee> | Include final K1 domain retention fix in wave 1 |
| `48e1caa5d4337ba041acf287b1d9c50651c38f2a` | Andrew Reid <andrew@reid.ee> | Fix evidence checks in the outbound SCIM contract tests |
| `2d3e433ee50de7ab1bf3b39b828f00556df38a1d` | Andrew Reid <andrew@reid.ee> | Merge remote-tracking branch 'origin/master' |
| `ae6fc68a0a97580226c1f08757d6195e123718f0` | Andrew Reid <andrew@reid.ee> | Make the outbound SCIM contract independent of the provider |
| `e9f11bb778e0bc12ae70f168f8efdbdad056f5d2` | Andrew Reid <andrew@reid.ee> | Merge remote-tracking branch 'origin/master' |
| `b8362fae682a921011a18721631c0d9a9f5d0573` | Andrew Reid <andrew@reid.ee> | Strengthen ownership and capability checks in the outbound SCIM contract |
| `d32aecf759a64f269ffb89b18c7d64bd58d5b0d9` | Andrew Reid <andrew@reid.ee> | Close remaining ownership gaps in the outbound SCIM contract |
| `1a228b8a5aea7af914c0b64e699b2738e0a21429` | Andrew Reid <andrew@reid.ee> | Merge commit 'a83db7c8b0e878cbda21ddf1796bf43ee9ab2825' into scim/w1-reviewed |
| `290977692c6adfd6df057d3b219399648d53e68b` | Andrew Reid <andrew@reid.ee> | Merge commit 'd32aecf759a64f269ffb89b18c7d64bd58d5b0d9' into scim/w1-reviewed |
| `6852f9bc1a7b33e89a5aa79b1f9b46d256ce820c` | Andrew Reid <andrew@reid.ee> | Redact secret value sets in directory and replication diagnostics |
| `9c51cfe262201b39f54da3d4852f9901cd2cd3ca` | Andrew Reid <andrew@reid.ee> | Draft inert outbound SCIM storage and transactional recovery evidence |
| `85f470a11e509cf6592e005835a824faf04299f2` | Andrew Reid <andrew@reid.ee> | Add the outbound SCIM HTTP client |
| `ed2d75b3534270af31e958c87e949cec6e6bacb1` | Andrew Reid <andrew@reid.ee> | Merge commit '85f470a11e509cf6592e005835a824faf04299f2' into scim/wave2-integration |
| `0163f1bb274bbf9c1fdbb22a94ab7cf18d870eec` | Andrew Reid <andrew@reid.ee> | Gate outbound SCIM administration and confirm exact assignment losses |
| `978428c131e39a2d9aac954879e442a7219109f5` | Andrew Reid <andrew@reid.ee> | Add the outbound SCIM writer |
| `62c32f4e90da2931971149a2335d38888051bc74` | Andrew Reid <andrew@reid.ee> | Verify lost response recovery and suspension with the exporter transport on a disposable provider |
| `5e4e3fe30da5051bdf2df978201a874d2197db60` | Andrew Reid <andrew@reid.ee> | Merge commit '978428c131e39a2d9aac954879e442a7219109f5' into scim/wave3-integration |
| `6837df7040dedf84163a08cc41fef7b4be9819d1` | Andrew Reid <andrew@reid.ee> | Merge commit '0163f1bb274bbf9c1fdbb22a94ab7cf18d870eec' into scim/wave3-integration |
| `8fd62d06eb91723f8d009cd1ae5b90059b29f1e8` | Andrew Reid <andrew@reid.ee> | Exercise the writer on an opt-in disposable provider and record Stalwart recovery evidence |
| `da2985137426f0e77e4ecd334bd13826423266d1` | Andrew Reid <andrew@reid.ee> | Assert the login preflight was sent before injecting a create fault |
| `f1ea5427f96752ac85c76dfd2356f6c26b896fe8` | Andrew Reid <andrew@reid.ee> | Recover uncertain SCIM suspensions from fresh linked reads |
| `3ebec7371a23279777d7a1d267a187dd5f0342b4` | Andrew Reid <andrew@reid.ee> | Merge commit 'f1ea5427f96752ac85c76dfd2356f6c26b896fe8' into scim/wave3-integration |
| `88cc95781b3b7f39ce9a1af18de2a57e97366c4a` | Andrew Reid <andrew@reid.ee> | Draft gated 1.14 outbound SCIM schema and verify upgrade and replication boundaries |
| `f3b81eaab7b9b156e95ea0b6b0277304ba58a874` | Andrew Reid <andrew@reid.ee> | Merge commit '88cc9578' into scim/wave3-integration |
| `01ec3949377f06bf8b1135a62b7bf9067a90b532` | Andrew Reid <andrew@reid.ee> | Merge draft 1.14 schema for SCIM handover tests |
| `00248142f992275bfb765d3fba910446aa1d01a5` | Andrew Reid <andrew@reid.ee> | Evaluate approved SCIM mappings and reconcile individually owned aliases |
| `c61e66b9f85ddd444dc9ef32153f197ef6c97ea5` | Andrew Reid <andrew@reid.ee> | Scope draft outbound SCIM control to system administrators with independent source visibility |
| `d7a77f50d16de6b40c51ec40b3032c84388d651d` | Andrew Reid <andrew@reid.ee> | Merge commit 'c61e66b9' into scim/wave3-integration |
| `c678ae5fe4e147150f32b56c5cd122522d847810` | Andrew Reid <andrew@reid.ee> | Revalidate outbound source and mapping approvers against committed ACPs before dispatch |
| `9dd66c6ec030585c4f7f1a38e9c549d1e3df5b4d` | Andrew Reid <andrew@reid.ee> | Exercise the authorised rule path in shared outbound writer tests |
| `3a92f42d6b37295e8f9ffb799682678b52c5b18f` | Andrew Reid <andrew@reid.ee> | Add experimental outbound SCIM operator screens and exact impact review |
| `f8ea0af7ad8809b4ea56ef840b73c7e3e999c8ee` | Andrew Reid <andrew@reid.ee> | Merge commit '3a92f42d' into scim/wave4-integration |
| `4df0f8e819618b6ad10a001a9f1ced58c353fa4f` | Andrew Reid <andrew@reid.ee> | Bind alias, routing and display inputs to current source approvals in writer snapshots |
| `c22d867b8da9f8382b529806ce7614091bbc8da4` | Andrew Reid <andrew@reid.ee> | Retire obsolete alias attribution even after remote removal |
| `9b1604392b55685b1eb1a6d3bad5bf1242dee1cd` | Andrew Reid <andrew@reid.ee> | Merge commit 'c22d867b' into scim/scim-policy |
| `e85863b7304e5fc5a0dd8728ed272756fd22e863` | Andrew Reid <andrew@reid.ee> | Record provider routing and reservation evidence and update the implementation baseline |
| `6515acb59e7d2e05ae48f06bd0382bb53fda3ccb` | Andrew Reid <andrew@reid.ee> | Exercise person profiles and staged group approvals in isolated directory transactions |
| `4e737f92e7643f7b74b75329b8d5818363fc7ee1` | Andrew Reid <andrew@reid.ee> | Exercise outbound SCIM handover through 1.14 backend pairs and local HTTPS |
| `c0b3f23ffe66c3b6f2b2dedd4ef079ca54ad06b7` | Andrew Reid <andrew@reid.ee> | Merge commit '4df0f8e8' into scim/wave4-integration |
| `ac9f5b506451d29e0b80a43f269830ef7eebff66` | Andrew Reid <andrew@reid.ee> | Review outbound alias selectors and display ownership in the rule editor |
| `0209624663287da88939e100f09c144970faaf65` | Andrew Reid <andrew@reid.ee> | Gate outbound SCIM writer operations through destination administration |
| `70d34f9069d59e8ca50ba868233d72f91cc641a1` | Andrew Reid <andrew@reid.ee> | Merge commit '9b160439' into scim/wave4-integration |
| `64f81f93e5e441984e5ea29470e55ef285f072b1` | Andrew Reid <andrew@reid.ee> | Report the recovery decision and provider response status on live link failure |
| `bdf3e6fd89ef6e389c9aa12d155b0d6aee454043` | Andrew Reid <andrew@reid.ee> | Merge commit 'ac9f5b50' into scim/wave4-integration |
| `fc9dbc53e35eb2f865ea9eaa6d5bb691e9607ae5` | Andrew Reid <andrew@reid.ee> | Supply mapping defaults in the merged suspension regression |
| `6b84f0e43b26d66952ca81528720c6f341e56cca` | Andrew Reid <andrew@reid.ee> | Check the owner of a linked outbound SCIM User and leave unconfigured hosts unmarked |
| `4b0eb7a24d444be5ba181be2411c697650b8c9ad` | Andrew Reid <andrew@reid.ee> | Confirm unresolved outbound SCIM work against fresh linked reads |
| `1b5242c79cc3055f93233ee6bd54b38c0b0b4f77` | Andrew Reid <andrew@reid.ee> | Bind SCIM writer controls to current destination authority and designation |
| `902ff86918062c6586879d96e08b315568cfb500` | Andrew Reid <andrew@reid.ee> | Integrate authorised operator commands with the schema-gated server worker |
| `00a6f5af3222809d57dbac97fd18b2b5b68eac10` | Andrew Reid <andrew@reid.ee> | Merge commit '1b5242c7' into scim/wave4-integration |
| `31f0cffecc93a36d831666d37228ece202615987` | Andrew Reid <andrew@reid.ee> | Verify only the new writer applies replicated edits after SCIM handover |
| `2812ed216511f2184a606cb6409b0fe342dac414` | Andrew Reid <andrew@reid.ee> | Merge commit '6b84f0e4' into scim/wave4-integration |
| `b562997c6793c50e80bf9e8fdf2fde6979476737` | Andrew Reid <andrew@reid.ee> | Persist linked SCIM removals before provider reads |
| `735ef6605a520aefa5fd83b290215213c248c9de` | Andrew Reid <andrew@reid.ee> | Merge commit 'b562997c' into scim/wave4-integration |
| `d883fa0fcdf67e093d11a3920a251295cd083878` | Andrew Reid <andrew@reid.ee> | Report unmatched outbound SCIM assignment IDs without inferring ownership |
| `6d37027d6deee83ec0deb4c86017e93f85bd9eca` | Andrew Reid <andrew@reid.ee> | Merge commit '31f0cffe' into scim/wave4-integration |
| `41535256c0cf4dea3d925057af78f645af79dcb7` | Andrew Reid <andrew@reid.ee> | Merge commit 'd883fa0f' into scim/wave4-integration |
| `8cccf5d18e782f5f425d7832a4199492a48781b8` | Andrew Reid <andrew@reid.ee> | Check empty assignment inventories and verify live cross-domain alias ownership |
| `7005d815933e111856751727b20b477421968d68` | Andrew Reid <andrew@reid.ee> | Merge commit '36bc60be' into scim/wave5-integration |
| `96e8045dd39d0f984086ae751eb46852cc6de88a` | Andrew Reid <andrew@reid.ee> | Exercise profile activation with expanded mappings and record alias evidence |
| `3a824cc10f4e53442b227da31baf36a56d289f4a` | Andrew Reid <andrew@reid.ee> | Resolve outbound SCIM access and actor Clippy errors |
| `7fbabd48d1c2257dba07fe7aac81eee4c227774b` | Andrew Reid <andrew@reid.ee> | Authorize published person fields in outbound SCIM templates |
| `b21eb9bc60417b6647b3767935af2c4e5ff3d2fb` | Andrew Reid <andrew@reid.ee> | Merge commit '3a824cc1' into scim/wave5-integration |
| `0a47813a38058fa3dfe7d7f6ff2ad7662e1b6524` | Andrew Reid <andrew@reid.ee> | Merge commit '7fbabd48' into scim/wave5-integration |
| `76e5899bd327176a8d90240007f80d3baa3b3c4f` | Andrew Reid <andrew@reid.ee> | Show recorded outbound writer health and recovery evidence |
| `813afd9b8356ac72fed8c1612f1037d346566220` | Andrew Reid <andrew@reid.ee> | Borrow extension permissions consistently across administrative checks |
| `88a1532bc8117d06f450ef59c4b9a3dc700ee6f3` | Andrew Reid <andrew@reid.ee> | Merge commit '76e5899b' into scim/wave5-integration |
| `1f8efe75eb97e25432f9ba1a10a3accd1362a83a` | Andrew Reid <andrew@reid.ee> | Share the login card, and verify credentials without unlocking |
| `01530b3e778430b244be78446aaef7c83c493024` | Andrew Reid <andrew@reid.ee> | Add the pages for signing in to an application to the web client |
| `5de6dc35766d6787d8bd075e6e71ed3d376e8540` | Andrew Reid <andrew@reid.ee> | Integrate downstream login and editing API with SCIM operator screens |
| `b1bfbee7cb30882f945225c36cd7692fc0152a5b` | Andrew Reid <andrew@reid.ee> | Test returning to a SCIM destination after sign-in and unlocking editing |
| `d721967d4a23885c799cd214b8c4880f159ee618` | Andrew Reid <andrew@reid.ee> | Rehearse a fenced SCIM host copy with a pending suspension |
| `991773b41094cb12f986a1cc375bfe53f3546cc6` | Andrew Reid <andrew@reid.ee> | Merge commit 'd721967d' into scim/wave5-integration |
| `34f99db2115d4331c60315b82fd519140122735a` | Andrew Reid <andrew@reid.ee> | Quarantine failing outbound SCIM destinations and hold creates after a handover |
| `e0969a8c7d7c90480f53c6ef056a0d5f6bdf0c4e` | Andrew Reid <andrew@reid.ee> | Add OAuth2 sign-in and consent for browsers to the HTTP API |
| `6c365d2cbee89f7c0ef5b1804d4cf74854513dbe` | Andrew Reid <andrew@reid.ee> | Test OAuth2 sign-in and consent through the HTTP API |
| `98cab372613cb35970f3049bb96385d4574bcb76` | Andrew Reid <andrew@reid.ee> | Integrate lifecycle and operator checks with committed policy and link evidence |
| `a7baa1ab03fd859abe73130510d22fb025705a06` | Andrew Reid <andrew@reid.ee> | Document verified recovery boundaries and the shared browser transaction dependency |
| `b95bf9c3c1fedc4a34db39bca641af2ccc8c888e` | Andrew Reid <andrew@reid.ee> | Merge branch 'refs/heads/stage3-oauth2-client-5e15b0' into stage3-oauth2 |
| `d2578dab07ddd100a8b19d0fc59116fca7e862dc` | Andrew Reid <andrew@reid.ee> | Quarantine rejected manual retries and scope health reports to the observed revision |
| `abfe82698b474640595d244100403695b71e9f74` | Andrew Reid <andrew@reid.ee> | Drain the active outbound SCIM generation for planned handover |
| `1b5df2d212218fc94e612dac328af10ce9e8b94c` | Andrew Reid <andrew@reid.ee> | Add OAuth2 dynamic client registration behind a draft schema |
| `354d67ac280d8dcb1a1dd3b43e1ea34ff186e276` | Andrew Reid <andrew@reid.ee> | Integrate generic dynamic client registration with the existing browser and profile modules |
| `1ee1ef98d9f621061baab66d460f8a4cd19602a4` | Andrew Reid <andrew@reid.ee> | Bind dynamic consent to the Stage 3 browser authorisation transaction |
| `728f6c142af6475c3b8814338ef0579b00e03604` | Andrew Reid <andrew@reid.ee> | Request explicit consent for dynamically registered apps in the browser client |
| `ea2b38972f56a2e0e2a360b736ac0b19ba702c55` | Andrew Reid <andrew@reid.ee> | Record the two tested API baselines and outstanding release checks |
| `533683c53b92fcee5636a43ced10675ad7c9ce69` | Andrew Reid <andrew@reid.ee> | Merge branch 'scim/wave5-integration' into scim/stage3-integration |
| `9def3486f6e506de4ad645269d6a8cd708f233d2` | Andrew Reid <andrew@reid.ee> | Bind a consent decision to the application as it is now |
| `e0896a9e6268966eee84c44bb840c5f08935cceb` | Andrew Reid <andrew@reid.ee> | Exercise first and last names as a fixed SCIM login through the manifest and approval path |
| `eaa89e82115a6dbef6fd157d5153b4f80a47f2fa` | Andrew Reid <andrew@reid.ee> | Test suspended mailbox ownership in the SCIM provider contract |
| `58887e129a23eb85fadc656399a2f5898a08301d` | Andrew Reid <andrew@reid.ee> | Keep generic SCIM contact emails out of login claims and stored aliases |
| `e94f04d8b43fc543c1ac0afd069dacff9e752cd5` | Andrew Reid <andrew@reid.ee> | Verify the group login template in the browser and hold a conflicting suspended login |
| `27dba4bcf21bbe9cc080b5bcfaa96657483254df` | Andrew Reid <andrew@reid.ee> | Separate the four release tracks and document the single-account Stalwart pilot and naming rule |
| `c6b0c5bf1dba5ab53ad90576caad2d48e70d9438` | Andrew Reid <andrew@reid.ee> | Merge Stage 3 browser authorisation through 5b530ec7 and bind dynamic consent to the account UUID |
| `94c37e12dfd0530ab68c90e824f8082ab9aa60d2` | Andrew Reid <andrew@reid.ee> | Load private profile records during guarded 1.14 schema refresh |
| `a0e86dfdcf1f29d77b21fdb6221df71708b0cf48` | Andrew Reid <andrew@reid.ee> | Document the Stalwart pilot decision and checks for login reuse |
| `2f0041d2e5d5706b113846276292cad95c8ceb86` | Andrew Reid <andrew@reid.ee> | Confirm outbound SCIM enablement against the saved revision and writer generation |
| `b3ff62ee042828acf1aa8444130eb56f922c5142` | Andrew Reid <andrew@reid.ee> | Record non-mail User recovery against SCIM Gateway and reproduce contact checks |
| `95cfb3169b96762e9a72543d2dac7ac174d2b440` | Andrew Reid <andrew@reid.ee> | Require explicit revision-bound enablement on the activated outbound SCIM writer |
| `c8edb166c4d193a9da97f33c382ef500753d1600` | Andrew Reid <andrew@reid.ee> | Show the responding writer UUID to authorised operators before designation |
| `9bd43a7b2559ef7b04c39861c2d41fda3c11f60b` | Andrew Reid <andrew@reid.ee> | Rehearse local outbound writer enablement and denied edits through Chromium |
| `52d61310411898980a541e3ccf1f543c3b816c13` | Andrew Reid <andrew@reid.ee> | Record browser enablement, profile refresh, replica lag and provider acceptance evidence |
| `0483cac27a95a9134922d733701196b0389a1ecb` | Andrew Reid <andrew@reid.ee> | Exercise generic SCIM directory writes against a disposable non-mail provider |
| `f4d80e9d3e5b07a45f30bc187cfbef0ce05ad65b` | Andrew Reid <andrew@reid.ee> | Recover outbound SCIM enablement after a confirmed direct assignment is purged |
| `36639ad54c7e466e6c93372fe514f7996f0ed678` | Andrew Reid <andrew@reid.ee> | Hide outbound SCIM explanations when live sources are unavailable |
| `8bb7731eca45f4bbe3aad7f23a720bbfd8cba8b6` | Andrew Reid <andrew@reid.ee> | Record credential recovery, planned handover and independent SCIM writer evidence |
| `c60f149d62c94cebea4619f652a95cc8aadb9fca` | Andrew Reid <andrew@reid.ee> | Record isolated DCR consent and revocation, final checks and release choices |
| `56baf362ce364d21a5534f37c9d6d1ae44ee28ff` | Andrew Reid <andrew@reid.ee> | Keep refused incremental replication distinct from a successful exchange |
| `3face32a4c3392f21a0baa8ce1fb1708e523beee` | Andrew Reid <andrew@reid.ee> | Exercise 1.13 and 1.14 replication rejection in both directions |
| `50677d70e599c1bc0beaf74d74af69f373edd6e9` | Andrew Reid <andrew@reid.ee> | Test outbound SCIM continuity across a two-destination crash handover |
| `54f643700ce76ae2598af397c19c5c75c14559b0` | Andrew Reid <andrew@reid.ee> | Bind draft DCR token issuance to the replica that approved each grant |
| `d4cc8f7037260760f08f3df491aa6d7c1cfbaf31` | Andrew Reid <andrew@reid.ee> | Check SCIM login reuse after an administrator renames a suspended User |
| `9279f893c0272f62388db8256bb587593da25f92` | Andrew Reid <andrew@reid.ee> | Rehearse terminal profile request cancellation after replica replacement |
| `08483da1fea771239710c78232342e083cbc5d1d` | Andrew Reid <andrew@reid.ee> | Target 1.14 for SCIM and profile storage and require multi-master support from first release |
| `bd46bc0599e83f01a9abd4ec4e5199d4a0ba51c4` | Andrew Reid <andrew@reid.ee> | Record both failed former-address reservation checks on Stalwart Enterprise 1.3.2 |
| `7302a06ae68491f5a482181776a97d3bbc23d4ef` | Andrew Reid <andrew@reid.ee> | Record the paired admission rehearsal and limits of the multi-master evidence |
| `f38ea29326cffed1e63e0be4837a7dea5e166d18` | Andrew Reid <andrew@reid.ee> | Reject full refresh before it can discard private profile decisions |
| `a33cf5836eca2deb0e07029d4cb42a30b22834cb` | Andrew Reid <andrew@reid.ee> | Exercise outbound SCIM crash handover through separate loopback fences |
| `374226b4daa87025877bc78bf98454221a8084cc` | Andrew Reid <andrew@reid.ee> | Exercise SCIM writer ownership after mailbox address reuse |
| `6d537e7ad0991006e94338ee36839d5a127a4f72` | Andrew Reid <andrew@reid.ee> | Verify SCIM removal after reuse of an already suspended login |
| `01db5e2d1323a1da0886a55ab7be41d6ec660c5d` | Andrew Reid <andrew@reid.ee> | Hold the daemon database lock throughout offline work and server operation |
| `dca9cd7149c254a15195ffdc16c486d7ba2dadd6` | Andrew Reid <andrew@reid.ee> | Prepare a stopped host copy for outbound SCIM recovery before first boot |
| `db3022c5f845c98e00ed44dd44e41dc9367cc839` | Andrew Reid <andrew@reid.ee> | Require the database owner to create persistent lock and host-copy records |
| `fab459edeb639ae1517fa45ef5d19b0fb3b3b81a` | Andrew Reid <andrew@reid.ee> | Clarify database lock ownership and verify persistence across offline commands |
| `a670f015eb5e4f37222d2dd584dd98076960ff31` | Andrew Reid <andrew@reid.ee> | Record four-track coordination evidence and propose the all-writer outage contract |
| `0229936a84773a0d35d15db2f20d4a99f6854129` | Andrew Reid <andrew@reid.ee> | Verify mixed-level refusals preserve SCIM authority and permit incremental catch-up |
| `2a058979e68482b6f7ac5f9c193f1f314efad97e` | Andrew Reid <andrew@reid.ee> | Preserve multi-master DCR availability and separate profile admission from refresh |
| `a9b1e3fc0e12b9a0a483b45265bd14f008a9e307` | Andrew Reid <andrew@reid.ee> | Verify interrupted SCIM suspensions across purge and replica handover |
| `fe537cb3d660751e209a8269cfcc989173aaa262` | Andrew Reid <andrew@reid.ee> | Clarify the post-purge handover test's full refresh boundary |
| `502d1c8bc09b63d7897398d97b60126e731a40b3` | Andrew Reid <andrew@reid.ee> | Separate mail setup from proof-bound refresh in the Apple Mail and Outlook pilot |
| `729e4c1bf01cfebd9c50386e1ecfd72c1291fde8` | Andrew Reid <andrew@reid.ee> | Keep trimmed RUV batches out of incremental entry merges |
| `000fe5a53aace2419fc5062268ecd38a655a54f5` | Andrew Reid <andrew@reid.ee> | Verify incremental return after SCIM handover before rebuilding the former writer |
| `8be8160d776a657353705d09ea35f95021c11cc3` | Andrew Reid <andrew@reid.ee> | Specify RFC 9449 refresh binding and require New Outlook in the mail pilot |
| `ce1ad24667b8215307da28eb4e09cdceaba76cf4` | Andrew Reid <andrew@reid.ee> | Rehearse a delayed SCIM create across fenced writer handover |
| `cff020d4bb9c8d641c6af42e9ad9d24b779fb2df` | Andrew Reid <andrew@reid.ee> | Verify the delayed SCIM User was the only recovery review change |
| `59e19f462eb0a99e4d03a363c807b2a7bf24c1ff` | Andrew Reid <andrew@reid.ee> | Identify enabled OAuth2 issuers in authorisation responses |
| `4f43daa0b3b4105fcf06aa9bf7080a2c17496afa` | Andrew Reid <andrew@reid.ee> | Rehearse proof-bound DCR exchange and stable refresh on a replica |
| `d2e654ae634135417e8ab64a0b5c5995304ad06f` | Andrew Reid <andrew@reid.ee> | Record integrated OAuth2 proof and recovery evidence |
| `57c4eb36760e18020032f827ed76fd10ea5d010f` | Andrew Reid <andrew@reid.ee> | Preserve outbound SCIM retirement history across restores |
| `53544eb173cad6f80def97cfa927a68063356f50` | Andrew Reid <andrew@reid.ee> | Fence enrolled profile test databases before backend startup |
| `3a47769df484a056bbe7f4d4488d9bfe30259d5c` | Andrew Reid <andrew@reid.ee> | Merge downstream self-service and public account web client |
| `df617d3f7eb1e2e9458d47c3edfb0605cc925ada` | Andrew Reid <andrew@reid.ee> | Add reviewed outbound SCIM recovery management operations |
| `0dc5668761b0491537306e1f2c96a00294fc162c` | Andrew Reid <andrew@reid.ee> | Revalidate outbound operator auth inside owning transactions |
| `cdaf79f52a688c9fc3b7281c51095d0adce7cb6f` | Andrew Reid <andrew@reid.ee> | Add explicit writer recovery review to provisioning UI |
| `52538699a6792d88a8378ec600c0578708e2dafa` | Andrew Reid <andrew@reid.ee> | Preserve recovery keyboard focus during background refresh |
| `d80bcac392c70f94ca5c5a8e566d76f88e288228` | Andrew Reid <andrew@reid.ee> | Count every recovery request through refresh completion |
| `04c55521095e866a04834fc7113646f4f5cfd602` | Andrew Reid <andrew@reid.ee> | Describe pre-write recovery failure coverage accurately |
| `7eb5a1830c6ecbee0afc0c652d45f3a774fa27c7` | Andrew Reid <andrew@reid.ee> | Retain and forward dynamic grant eligibility losses |
| `e9b522695dd64663b4809f52e178c5c56b87dcd3` | Andrew Reid <andrew@reid.ee> | Record Linux guest recovery evidence and ownership boundaries |
| `5909cca2c0f6ba977f7d7640df6ca9074c75b74a` | Andrew Reid <andrew@reid.ee> | Clarify ownership evidence after writer recovery |
| `08200bde646bddc5ae58b601d87c82f22f60d028` | Andrew Reid <andrew@reid.ee> | Box the dynamic grant storage payload without changing its format |
| `2e5b8135f700d77cc9f039bf1edfc4c7b1a457fd` | Andrew Reid <andrew@reid.ee> | Compile optional dynamic proof bindings behind the existing DCR gate |
| `821bd3cbd5c87bb37b0f1a695e281914cb75ac2c` | Andrew Reid <andrew@reid.ee> | test(profiles): persist scoped mutation promises at backend commit |
| `7bcdc1cf01b44042959ec5446fe6f59ff96028fe` | Andrew Reid <andrew@reid.ee> | test(profiles): validate scoped promises against maintenance state |
| `982702ff0c214b4a8efd7fc784fbefa278e5763b` | Andrew Reid <andrew@reid.ee> | Update component checkpoints and resource parsing status |
| `a185fe294c852b2f5b1693d42b1f05e03d8a3702` | Andrew Reid <andrew@reid.ee> | Retain verified replication peer leaf and authorize entry reads by pin |
| `e9c0edffa8ac7e113cf66dc83b1687e65d92c414` | Andrew Reid <andrew@reid.ee> | Record verified HTTP proof wiring and enrollment safety constraints |
| `8fe08f6ec2316e71a4fa33c223ebe55845c8cb59` | Andrew Reid <andrew@reid.ee> | Add explicit profile coordination roster configuration |
| `709998690d5fca515b92810cd596136e4b6ecaf4` | Andrew Reid <andrew@reid.ee> | Persist local profile enrollment and invalidate lifecycle replacements |
| `1c338447a7b424d9e3b651e02d1067c2a75d38b0` | Andrew Reid <andrew@reid.ee> | Add offline profile coordination enrollment commands |
| `fa5e843bede970b8dd8e1c671c7afcff56edcf78` | Andrew Reid <andrew@reid.ee> | Expose observed database identity in offline profile status |
| `5fb5ab8be6f117fc629f00664f3ed7af3df0e655` | Andrew Reid <andrew@reid.ee> | docs: refresh profile and DCR implementation checkpoints |
| `283011b0e8678d4d6a6c0c120e3674eb84b98625` | Andrew Reid <andrew@reid.ee> | Add dormant OAuth relay library contract and isolated fixture capability |
| `5003f9e5012182888ee89578c17f7d3772708a83` | Andrew Reid <andrew@reid.ee> | Verify relay preparation isolation and receiver execution fencing |
| `4d5341f0fd1bf18bc354f3d222969db0e07efb65` | Andrew Reid <andrew@reid.ee> | Hold dormant DCR locally after full content replacement |
| `7d0ec4d93b742381582c48ed474200c64092111b` | Andrew Reid <andrew@reid.ee> | Install dormant persisted person profile capability ACPs |
| `30be1c33511c8b19ff1348422bcefbf890637173` | Andrew Reid <andrew@reid.ee> | Relay dormant public OAuth token requests over pinned replication TLS |
| `03f1b60eaad5930feaa423026da7a6639e42fe1f` | Andrew Reid <andrew@reid.ee> | Keep replication recovery test module after production items |
| `173f38cf60f1a3ea8cbc32e13e59eeafb5eb3b8f` | Andrew Reid <andrew@reid.ee> | Deny dynamic OAuth serving while local restore safety is held |
| `73c25d19ef823d85e7ee6ea5b46e84a08fc46439` | Andrew Reid <andrew@reid.ee> | Document dormant DCR relay and restore serving boundaries |
| `7f67ca273eec68c51fcf7b344d2888c207e99550` | Andrew Reid <andrew@reid.ee> | Clarify held replica refresh and pending workspace validation |
| `c77108bf611b5fbf8d416f1a9a2a80ab243095ad` | Andrew Reid <andrew@reid.ee> | Record completed integrated relay and restore validation |
| `893425c4b562aeba2d4d797e76af96ef32d7b717` | Andrew Reid <andrew@reid.ee> | Implement disabled scoped profile abort lifecycle and real sparse replay proof |
| `a6b92824982346d594ca5a5d0b77feca5b9e0628` | Andrew Reid <andrew@reid.ee> | Add offline DCR recovery singleton and public backend contract |
| `feba98f7a7cd8e918d217c7ef8a6e0ea3ae55461` | Andrew Reid <andrew@reid.ee> | Add offline DCR recovery CLI and operator procedure |
| `4780fcddda69197fd1613d8c15589ad64415ccc4` | Andrew Reid <andrew@reid.ee> | Clarify DCR preflight output and strengthen redaction check |
| `3c885197172dd1dd80c576090699cb5514c2d2cf` | Andrew Reid <andrew@reid.ee> | docs: reconcile implemented offline DCR recovery boundaries |
| `2875bee29b6f2daaedac19f7be005714769babcb` | Andrew Reid <andrew@reid.ee> | Wire explicit OAuth relay peers through replication supervisor |
| `0096023cacb163cb210d81f8eb94d0ab5dd7dd98` | Andrew Reid <andrew@reid.ee> | Close relay-root child gate and verify startup wiring |
| `d59eb28181603aad1e7d6c336135eb06ad0193ec` | Andrew Reid <andrew@reid.ee> | Document explicit OAuth relay topology and integrated checkpoint |
| `7c117a19de9d19af85063f2178c33489606fd7dc` | Andrew Reid <andrew@reid.ee> | Clarify ingress relay reachability and reciprocal permission |
| `60a8f5af773c21c74870a78dae4627ce6ebd3f3f` | Andrew Reid <andrew@reid.ee> | Select trusted profiles for dormant dynamic OAuth clients |

## Source blobs

Unchanged dedicated source blobs and adapted shared source blobs are identified below. The PR diff records the adaptations.

| Path | Source blob |
| --- | --- |
| `Cargo.lock` | `caa5906455f9b4da9de3bddce9a4e4256a7e9025` |
| `book/src/SUMMARY.md` | `e452c53e93a2a91bd75733cefd124b2cd2154021` |
| `book/src/backup_and_restore.md` | `12da914f1809ee45c0b0a1d3bb01a347d52fa4c8` |
| `book/src/developers/designs/scim_outbound.md` | `35872624e73e4019972bf1501707483b2bb9130d` |
| `book/src/developers/designs/scim_outbound_implementation.md` | `dfc522ddf20a2d6df50cc303775dab883d86fd8b` |
| `proto/src/lib.rs` | `028010cda48fe7cda63d6c841a4c24722a10a9b6` |
| `proto/src/scim_outbound.rs` | `02710b390c493e88a63646517070e8ce187d113a` |
| `server/core/Cargo.toml` | `03d02e593977e443ca4b53329fc186694a3bf780` |
| `server/core/src/actors/mod.rs` | `88ae4a1c4ddaca3985459bf9c3829cd98f997788` |
| `server/core/src/actors/v1_scim_outbound.rs` | `48f026d06ea031a71e23e87f98c5ec49784db8fd` |
| `server/core/src/https/mod.rs` | `dd0c5dec05d67847e9738c4e3a3c6a18b30bab56` |
| `server/core/src/https/v1.rs` | `c37607be004cf36b739be5d12a50152ffc6ef420` |
| `server/core/src/https/v1_scim_outbound.rs` | `c13bcebc820f6766cd85b56ac1851a1534df514e` |
| `server/core/src/lib.rs` | `8481ea2416ff63b973d05e1266c0a70f86207632` |
| `server/core/src/repl/mod.rs` | `0abbedd2a33cfe37b742d832d05783b091739551` |
| `server/core/src/scim_outbound/activation.rs` | `ead85251486a6988a818afa2281bfc45f0a7cc26` |
| `server/core/src/scim_outbound/evidence.rs` | `debe80e0e8abffd718c3d6c485d05f21a7de3ba1` |
| `server/core/src/scim_outbound/mod.rs` | `eeb3538841c272706e4c4f21966eeaa913f456fd` |
| `server/core/src/scim_outbound/response.rs` | `b029f5f1bd095746a009d99948280faba6d61f76` |
| `server/core/src/scim_outbound/writer.rs` | `659370b0efe16454df1983afc70fb4cb1f8908af` |
| `server/core/src/scim_outbound/writer/handover.rs` | `90f01a656afeea30fe7b7f31902009d195ef7741` |
| `server/core/src/scim_outbound/writer/operations.rs` | `114be4b5dd18ab56c59d88627dd3fb4adc96d684` |
| `server/core/src/scim_outbound/writer/quarantine.rs` | `c51bcf98cbc3e038b4a30ca1383b55d748a0894f` |
| `server/core/src/scim_outbound/writer/worker.rs` | `87f2d45c4322b981329c3b16db2b22b4d3c00bbf` |
| `server/daemon/Cargo.toml` | `3230e3f51e9644fa1d1edeede0bbffe4495e1b32` |
| `server/daemon/src/main.rs` | `203726f4997ad13e30fdcf9f57b331a7aa13f785` |
| `server/daemon/src/opt.rs` | `657b919233e2fc9788da544c2d2b78149d189652` |
| `server/daemon/tests/common/mod.rs` | `f75dc26d57949b9b223d0257efc0c11aed34d222` |
| `server/daemon/tests/scim_restore.rs` | `29e907aa74e4dbbc1307ac64a250510ddf2bf7cc` |
| `server/lib/Cargo.toml` | `9aa2b3e2b08ad36b9e7fea197a5e355f8d4741fd` |
| `server/lib/src/be/dbvalue.rs` | `1679853722ada47c445e9dbfce8b411f614d1e88` |
| `server/lib/src/be/mod.rs` | `e769387f70537a4f82771a7f83c73428588da3cf` |
| `server/lib/src/idm/mod.rs` | `638a02b3f0846a1333e43cd75d8f32a3c4843fd5` |
| `server/lib/src/idm/scim_outbound/admin/approval.rs` | `ebf12897379d8c37908de7df66e3eed9735469dc` |
| `server/lib/src/idm/scim_outbound/admin/mod.rs` | `ce1d19a0e2612e348d8223fec90a55da0dd6ae63` |
| `server/lib/src/idm/scim_outbound/admin/review.rs` | `c14bdc855dc7ae233d21477d181b096fabe33bd1` |
| `server/lib/src/idm/scim_outbound/admin/view.rs` | `5e2244061689bed33e1f1408085731de6f6d9bd9` |
| `server/lib/src/idm/scim_outbound/aliases.rs` | `052ffb30820aee6f556d512afcddd3feedb084c8` |
| `server/lib/src/idm/scim_outbound/mapping.rs` | `1896c383fb696808f2fba2e9cee408bf1bdcaaa8` |
| `server/lib/src/idm/scim_outbound/mod.rs` | `9700bc256171a03143e1577a3eb8c6c4a4abe82e` |
| `server/lib/src/idm/scim_outbound/storage/health.rs` | `7d2b9601c101835391883ee564110d6a7be5ded1` |
| `server/lib/src/idm/scim_outbound/storage/intent.rs` | `682872f2dd6f7afb82dace6b55df0655aeadae38` |
| `server/lib/src/idm/scim_outbound/storage/mod.rs` | `8938e5951a22f4bdf49607c2a9e19228758fa3a7` |
| `server/lib/src/idm/scim_outbound/storage/tests.rs` | `ac8e7a0d24758f3173a8f0c4bce2654a1f33edf1` |
| `server/lib/src/idm/scim_outbound/tests.rs` | `602929e2535ad73c346b8ced542c60b68dc4cfa3` |
| `server/lib/src/lib.rs` | `5ff14ed1756fcbfd5824a2776515600b63601e76` |
| `server/lib/src/migration_data/mod.rs` | `b56e0702de2f248ec005463dc1a1b3acd132d678` |
| `server/lib/src/migration_data/scim_outbound.rs` | `a857baeb1314960029203b4edbcc55b67897c806` |
| `server/lib/src/migration_data/scim_outbound/access.rs` | `0867f525d35f4c6b44b053ce8a04d56a6f2f32d8` |
| `server/lib/src/repl/consumer.rs` | `0d5413f0b64f893e88a4952fdb9611446ce61f72` |
| `server/lib/src/repl/entry.rs` | `5f3e7100836d5f890fac933d3f82dd607321f3d2` |
| `server/lib/src/repl/proto.rs` | `8e07a5ffd4dc3bdf22554522bb4432044fbfb267` |
| `server/lib/src/repl/ruv.rs` | `01f381289a252476b0f4afe4ecad975331b6c785` |
| `server/lib/src/repl/tests.rs` | `c613c01bd390a2e19df74fd9b8a18f9c91133506` |
| `server/lib/src/schema/manifest.rs` | `f59f501b7120489efd19937ee2876eac0c24046a` |
| `server/lib/src/server/access/mod.rs` | `75b48f70155f45e2b0783e376609d395291fd5d7` |
| `server/lib/src/server/access/scim_outbound.rs` | `e2de0e3b0293132b828e727d60218ab2e77c08c1` |
| `server/lib/src/server/access/scim_outbound/extensions.rs` | `5486d12dc61643507de2674afe2642f84cdfeaca` |
| `server/lib/src/server/batch_modify.rs` | `3bc1aa515f0fae1c122fd12ce3cd8fe11ba313db` |
| `server/lib/src/server/create.rs` | `cdfc460f242813ef4ab421bec24f1ee800f6ba46` |
| `server/lib/src/server/delete.rs` | `50e9304dfb85b0484dfb89f439d14927b247c087` |
| `server/lib/src/server/migrations.rs` | `d65fb63e19da646155c1136b3225b5de09af7d28` |
| `server/lib/src/server/mod.rs` | `50290a3c8d0dcdf68dfa08bd4091c46b5a4e937b` |
| `server/lib/src/server/modify.rs` | `3fb5db4ad624f1f5f6e2c9cb66ed5aa52c34ad6a` |
| `server/lib/src/server/scim_outbound.rs` | `aac4878aa1a72ca5bd661facbcd8c51de1a61f6c` |
| `server/lib/src/server/scim_outbound/tests.rs` | `fc05e467a976f0dfa91a34674e9786186de40db8` |
| `server/lib/src/server/scim_outbound/tests/handover.rs` | `79ae06cf748fe84ab83bd37bd447bc92ffd1e114` |
| `server/lib/src/server/scim_outbound/tests/host_restore.rs` | `276f0d75df2a350595880e4ef90fbb0b7792bfaa` |
| `server/lib/src/server/scim_outbound/tests/live.rs` | `ca60aa190c80118fc15dbde93dbde976139c615d` |
| `server/lib/src/server/scim_outbound/tests/operations.rs` | `ee4e5cb841d5f4d5f6d59e2a6a69868d5945dba6` |
| `server/lib/src/server/scim_outbound/tests/operations/addresses.rs` | `8aa8641b2234bc2f37a20d1967e22be1ca2b5688` |
| `server/lib/src/server/scim_outbound/tests/operations/recovery.rs` | `b4c77fa7bb9435e1591222a44ddba1ee12298564` |
| `server/lib/src/server/scim_outbound/tests/process.rs` | `f07dd6b6b46c8ac2fd09f7c03a50b40163c1c55c` |
| `server/lib/src/server/scim_outbound/tests/worker.rs` | `de1b9751cb4874bb302cc4b795ab2d7d7230ce66` |
| `server/lib/src/valueset/mod.rs` | `fe6aa80cc053a42e5a1e1e2b196c37563d0808c1` |
| `server/lib/src/valueset/secret.rs` | `91463e6d16939c33b3e83a3c82e9b3ece7cf6910` |
| `server/testkit/Cargo.toml` | `1e62180b28390f7a9287c04a36961e8e86a5fff0` |
| `server/testkit/tests/testkit/mod.rs` | `ca28afbe0516fa2732cf6c8f198c590bb26c60dd` |
| `server/testkit/tests/testkit/scim_outbound/README.md` | `643964b6728c6b857522fa06291e8b5bce8de34e` |
| `server/testkit/tests/testkit/scim_outbound/ca.rs` | `2c7d5403c46951fe284e00eaa95ae438089436af` |
| `server/testkit/tests/testkit/scim_outbound/client.rs` | `050d9f8c641e28cc194f234bb8773e45e73f215c` |
| `server/testkit/tests/testkit/scim_outbound/decision.rs` | `a49ec44b5ffc14f20f3ccdb7e00efba918822a65` |
| `server/testkit/tests/testkit/scim_outbound/fixture.rs` | `eb7720253e39a38c8ecdd23f2f1f73d7d81dbe85` |
| `server/testkit/tests/testkit/scim_outbound/live.rs` | `996886f74413ed89b964e7f3363b7fc72386a7f6` |
| `server/testkit/tests/testkit/scim_outbound/mod.rs` | `5259a254fa6412535479c2419320169f88b6eb6c` |
| `server/testkit/tests/testkit/scim_outbound/proxy.rs` | `f9f7ae0846534b267392c1b15b28ed575959388c` |
| `server/testkit/tests/testkit/scim_outbound/scimgateway.md` | `4db2db667d8722fd9c9e404c5b19fcedce6df05f` |
| `server/testkit/tests/testkit/scim_outbound/suite.rs` | `29d7c9bed448cafa72cc344b9180b90c16b74407` |
| `server/testkit/tests/testkit/scim_outbound/tls.rs` | `f5b15e2462aed8acf0226b6def913ef1f16156c1` |
| `server/testkit/tests/testkit/scim_outbound/transport.rs` | `70f624b1bf7c2e2590636a8f382d278dfe2f951c` |
| `server/ui/README.md` | `5a7d22e2ffcb929fac2cc67079b330d0752746eb` |
| `server/ui/e2e/kanidmd/provisioning.spec.ts` | `87ce98a367076641e26f2bf1f00d6884225e73f7` |
| `server/ui/e2e/mock/api.ts` | `2c4b0cdee2a4b6e6362eac9fd63c8cab557da1c1` |
| `server/ui/e2e/mock/provisioning-recovery.spec.ts` | `7aff8972366d9483f612d11bc868a3e9cbfc33e4` |
| `server/ui/e2e/mock/provisioning.spec.ts` | `178d9096f6868f6a454ae393cf068c6a7ef1a919` |
| `server/ui/src/api/scimOutbound.test.ts` | `cca67c60fcf400a6838df3727c2e6b1f4bd7f738` |
| `server/ui/src/api/scimOutbound.ts` | `b1010e685bdf9f8f65fab59c68d3b5ee822bbb5a` |
| `server/ui/src/layout/Navigation.tsx` | `e30858bc60b3a284a4e2f0a269d5277b948df84b` |
| `server/ui/src/messages/en/common.json` | `deb2a31afa339b5bb11bf66da3e9e9876333f94b` |
| `server/ui/src/pages/ProvisioningPage.tsx` | `65846db55f940ec907a9f61a575696f91cef4569` |
| `server/ui/src/pages/provisioning/Explain.tsx` | `201d22d7f4370040596560db84a4687ff26d20b3` |
| `server/ui/src/pages/provisioning/Health.tsx` | `b660792ddc9c6a9bb71bd612b3aeaa6f41e90649` |
| `server/ui/src/pages/provisioning/Mappings.tsx` | `dd5a3d77c3910076002d496114ac59080848988e` |
| `server/ui/src/pages/provisioning/Recovery.tsx` | `a5e2b4ce407ea8f52955ae77f15189505fe0dfe1` |
| `server/ui/src/pages/provisioning/Rules.tsx` | `a7f442fcb10dfb3fa0a26701561ba582711d90b0` |
| `server/ui/src/pages/provisioning/Settings.tsx` | `983b6261b9e86d15433f80806241246953b371ba` |
| `server/ui/src/pages/provisioning/Writer.tsx` | `2c74d832dbae96c44377d597d199faaea0925176` |
| `server/ui/src/pages/provisioning/shared.tsx` | `7360882b829cf936d24fc4e6de1c88e35ca2504d` |
| `server/ui/src/router.tsx` | `4a0f133d7648d985dabe910b2d2f9497541daa5e` |
