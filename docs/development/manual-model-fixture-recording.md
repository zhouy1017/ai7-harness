# Converting development captures to model fixtures

The former per-recording attendance and permission procedure has been removed under [ADR 0089](../adr/0089-adopt-orca-dispatch-and-value-first-live-model-delivery.md). Git history retains the old text.

Necessary development validation follows the [development credential and evidence boundary](../adr/0067-authorize-the-opencode-go-development-credential-with-live-once-testing.md) and ADR 0089: record the new question, reuse existing evidence when it answers that question, and capture any necessary new result through the product's admitted path and protected Ledger/Result Cache. A developer-live launch names its question as `--validation-case <family>/<case>`, and names any substantive delta as `--validation-delta input:<rationale>` or `retry-unknown:<rationale>`. The ledger refuses, without sending, a call that existing evidence already answers ([source checkout](source-checkout.md), #808). [#387](https://github.com/zhouy1017/ai7-harness/issues/387) owns the first model-derived analysis fixture.

[ADR 0108](../adr/0108-authorize-four-test-credentials-for-080-recording-and-human-testing.md) limits the four-provider recording to its named 0.7.9 use after Owner review and Commander go-ahead. It grants no recording for new tasks. That launch uses `--validation-case four-provider-recording-<provider-id>/<case>`. For a recording-only Flash call point the case is its task kind. The two learning stages share `learning-curation`. The review cases use `plot-consistency` and `publication-risk`. Replay the inventory first and capture only missing or stale call points within the grant. The conversion and review procedure applies to Chat Completions, Responses, Messages and generateContent captures. Live evidence stays outside the Gate.

For [four-role coverage](model-routing.md), distinguish task kind, role, actual binding, stage, tool turns and contract versions. A shared case name cannot establish both learning stages. A provider count cannot establish role coverage. Compare the recorded request and outcome with the frozen binding. Mark absent or incompatible evidence as a gap. Use provider-free doubles at the send boundary for refusal, fallback and cancellation checks. Replay cannot establish current account availability, production routing, live page retrieval or editorial quality.

For `global-agent-scoped-dialogue`, choose the item from the `global-agent-scoped-dialogue` recording case. A tool continuation's ledger step ends in `/tool-turn-N`, where `N` counts the complete carried tool results. The converter keys the fixture by the scoped question and ordered tool exchange and remaps the import and retrieval identities. Its normal echo check includes carried tool results and arguments. To request the exact sample1 exemption, supply `--sample1-store` for the external read-only store and give the scoped dialogue ID to `--sample1-task`. The proof checks the original import revision, the developer-live dialogue binding and any carried tool result that could quote the manuscript.

Provider Processing v2 is immutable history. [ADR 0102](../adr/0102-retire-runtime-policy-locks-and-frozen-fixture-admission.md) retired runtime policy selection and frozen fixture inventories. Keep capture provenance, request matching and the separate Public SampleBook source checks below.

Review and sanitize fixture candidates with source/model/contract provenance before repository admission. Raw Provider payloads and secrets remain outside repositories, Issues, logs and hosted CI; admitted fixtures are development evidence, never fresh business answers or current-model quality proof.

Run the existing converter on the developer host, naming an admitted item or full request digest in the protected external cache:

```text
node tools/generate-model-fixture.mjs --from-cache <item-or-digest> --cache-root <external-cache-root> --identity <fixture-id> --description <safe-description> --out <external-staging-file>
```

All five arguments are required. Output under any `tests/fixtures/` directory is refused; a sanitized candidate enters the repository only through its separately scoped review. The tool prints the output path or a bounded refusal, never the request or response. This conversion needs no Provider call or credential.

For exact sample1's exemption under [ADR 0079 §5](../adr/0079-record-the-owner-s-decisions-of-2026-09-10-on-storage-policies-export-egress-providers-and-samplebooks.md), add the paired `--sample1-store <external-ai7.sqlite>` and `--sample1-task <captured-task-intent-id>` arguments. After normal bootstrap, the generator bundles the existing source extraction, manifest and message owners in memory. It verifies this checkout's exact admitted native carrier hash, reconstructs the entire captured manifest from its extracted blocks, checks the frozen task records' hashes and model/contract binding, then rebuilds the selected unit, reduction, sampling or reflection message from those records. A path, filename, asserted hash or validation label alone cannot grant the exemption. The external store opens read-only; a mismatch refuses `FIXTURE_GEN/sample1-source-unproved` without emitting content. Verified sample1 free text stays intact, including quoted blocks and invalid result shapes; citation identities still become mapped placeholders. Other sources retain the echo bound and receive no repository admission from conversion.

Issue #387's admitted `sample1-recorded-v41-baseline` combines the reviewed candidates for `S40/first-baseline/9..20`, captured on 2026-10-12 through `opencode-go/deepseek-v4.1-flash`. Every free-text field and mapping was reviewed against exact sample1 before admission. It preserves eight units (unit 1's seven unresolved strings remain schema-invalid), one reduction, two sampling turns and one reflection: the original completed-with-gaps 7/8 outcome. Source-recorded usage is 38,287 input and 113,041 output tokens over twelve calls; conversion and regression replay incur zero new Provider transmissions. Earlier V4 items are not in this fixture. Replaying those records proves failure handling and durable business behavior, not a new model call or editorial-quality validation.

Issue #826's admitted `sample1-recorded-v41-range` holds six reviewed real captures of the range recomputation of units 1 and 2 under baseline prompt contract /2 (`89776b1b…`), captured on 2026-10-13 through the same route and model:

- units 1 and 2 and the cross-unit reduction, `S40/reanalyze-range/2..4`, proved against their first-repair Task;
- the three sampling turns under sampling contract /2 (`1bfd29ec…`), `S40/reanalyze-range/12..14`, proved against the second validation Task.

Its source-recorded usage is that of those six calls. It has no reflection: the real reflection was asked with an accounting in which the replayed units and reduction incurred no usage, which this fixture replay does not reproduce. J-04 explicitly asserts the resulting reflection fixture-mismatch gap. The recorded /1 entries of `sample1-recorded-v41-baseline` are never re-keyed or relabeled as /2.

The exact-sample1 proof accepts the task contract the captured Task actually bound — the current /2, or the retained /1 of the original Run — and rebuilds a sampling message under that selection's sampling contract. A sampling capture's stage contract is read from its exact /1 or /2 instruction; missing, altered or unknown instructions are refused. The capture's recorded stage contract must agree. Only that validated public instruction segment is excluded from manuscript-echo scanning; source blocks, findings and other carried turns remain checked.

Conversion recognizes the existing unit, reduction, sampling, reflection, factual/review/evaluation/writing and dialogue contracts already consumed by the deterministic adapter. Recognition does not admit a live Task or establish model capability. Each entry keeps structured `capture` provenance: original and selected item, actual model, actual stage `promptContractDigest` and enclosing `taskPromptContractDigest`, capture time, exact request/response hashes, namespace and generation, validation purpose, explicit block/finding placeholder mappings and the sanitized response hash. The adapter refuses a namespaced converted entry from a different enclosing task contract. Recorded usage remains the original capture's usage; fixture replay incurs no Provider transmission.

Namespaced entries must agree with their ledger's route, endpoint, request shape, model, full request digest, source item, stage and task contracts, generation, pre-send evidence position and recorded usage; a capture a later capture of the same exact request moved aside is read from its `superseded` file. An item invalidation retires its capture. A validation-case invalidation retires every capture whose call observed the ledger at or before it, including one still in flight when it was recorded. Either retires the original capture even when conversion names a replay. Unknown, refused, unproved, damaged, ambiguous or retired captures produce no candidate. Historical unnamespaced captures remain labeled `legacy-unnamespaced` with null namespace/generation facts; conversion never invents their route or endpoint. A replay written before #808 resolves to the latest earlier legacy capture of the same model and request digest. Those lines recorded only the enclosing task's contract for every call, so a legacy reduction, sampling or reflection capture is refused rather than relabeled with a stage contract it never recorded. A legacy response hash is explicitly `computed-legacy`, calculated during conversion rather than historically recorded; it cannot establish original response integrity or a new model's quality. Converted dialogue chunk boundaries are deterministic segmentation, not original streaming evidence.

The converter remaps cited blocks and sampling findings to the adapter's placeholders and refuses unknown block identities or placeholder-shaped text the model wrote itself. Sampling reasons may cite their own or overlap blocks through `{{sample-block:N}}`, indexed by the carried block lines in order; `{{ref:N}}` still maps only finding references, preserving digits in reasons. Everything the request carried except its frozen system prompt — blocks, earlier model and tool turns, other user text — is checked for echoes unless exact sample1 is proved as above. A reviewer still reads every free-text field and verifies rights, source identity, mappings and the intended contract before admission. Synthetic provider-free converter/loader tests establish regression behavior only; they do not establish real editorial quality or current remote-model performance.

**Tool turns (#1598).** A unit whose model called the platform tools converts turn by turn, as one entry per request the model answered: the first answer, a `tool-calls` response under the unit's own request digest, and each continuation under the digest of the whole tool exchange its request carried (every call with its arguments, every result, in order) bound to that unit request digest. Turn position is the round count and is stored nowhere; the capture's `validation.step` (`…/tool-turn-K`) records which ledger line it came from and is what lets the loader admit `{{tool-id:K}}` placeholders: only a continuation can fill them. A placeholder-shaped text in a carried exchange refuses at conversion, and replay reads such an exchange as unreadable. Per-import identities in the exchange — the unit's own blocks, candidate identities and uuids — are renamed by first appearance before the hash (`{{block:N}}`, `{{tool-id:K}}`), and a result that is a scored candidate list is read with each run of equal scores in identity-free content order (retrieval breaks a score tie by candidate identity, which differs per import; no other reordering is done), and the answer's arguments and text carry the same placeholders, which replay fills from the request it answers, so a fresh import of the same manuscript matches and an identity no request named refuses `FIXTURE_GEN/identity-unmapped`. Tool results and call arguments take part in the echo scan and are never written. During replay the product runs its own tool between the turns, as live: the replay owner binds the store's own `retrievalIndexForRun` as the service entry does, since live retrieval ranks lexically and by the store's built-in vectors, and the replay's `retrieve` and `exact_fetch` are admitted by the rule's `localTools` (no case option is involved).

For exact sample1, the proof covers the unit message only. A continuation additionally carries tool results, so it keeps the exemption only when every string a result carries that could be a quotation (at the echo threshold or longer, an object key as much as a value, and not an identity, not one of the product's own refusal texts taken whole, not a field name of its retrieval results) is a passage of a proved block; any other result leaves the turn unproved and the echo rule decides. The echo scan reads each JSON result as its decoded strings as well as its raw text, so an escaped quotation mark or newline cannot split a quoted passage.

The key binds the exchange only, not the tool declarations the request offered. The consequence: a changed call, argument or result misses the key and the recording goes stale — the unit is then a recorded gap, never an answer to different input — while a changed declaration alone does not. A change to what a tool returns (for example `retrieve`) therefore stales exactly the entries whose exchange carries it; the older result-bytes-only key for authored scripts is unchanged.

## Offline preparation of the 0.7.9 recording

[#1829](https://github.com/zhouy1017/ai7-harness/issues/1829) prepares the ADR 0108 recording without a Provider. It grants no launch. `node tools/recording-plan.mjs` prints each named case with its provider, what the reviewed samples still answer, its product entry, its estimate and the reduced live test. `tests/unit/recording-plan.test.ts` compares each row with the product's own admission and runs the fixed Skill requests, and `tests/service/recording-boundary.test.ts` drives recording launches through the real store, plans, gate and protected ledger over a captured transport. They prove the request and its refusals, never an answer of a real model.

**The guard.** `recordingGuard` is the callback [`recording-send-observer.ts`](../../src/service/provider/recording-send-observer.ts) reads before a new send is claimed. It refuses an unplanned case, another provider's case, a case without a product entry, a case the samples still answer, a binding outside the provider's pair, an effort other than `high`, and a call past the case's limit (its estimate plus a quarter). Any outcome but an answer stops the launch. An exact replay never asks it. A driver that starts the service itself preloads it with `node --import ./tools/recording-guard.mjs <service entry> …`. The desktop main starts its service with fixed arguments and a fixed environment, so a recording started from the window has no guard. The entries below refuse without one; the rules a developer-live launch had before do not.

**Estimate.** Offline, from the usage recorded in `tests/fixtures/model/` and, where nothing comparable was recorded, from a stated assumption (`~`):

| Provider | Cases | Calls | Tokens | Share, of ten |
| --- | ---: | ---: | ---: | ---: |
| OpenAI | 9 | 151 | 1,131,271 | 4.05 |
| Anthropic Claude | 15 | 135 | 1,104,019 | 3.95 |
| Google Gemini | 6 | 33 | 275,957 | 0.99 |
| OpenCode Go | 12 | 51 | 281,141 | 1.01 |
| **To record** | **42** | **370** | **2,792,388** | |
| Ready | 40 | 367 | 2,749,888 | |
| Blocked | 2 | 3 | 42,500 | |

The earlier trial figure (49 cases, about 243 calls, 1.71 million tokens) had no inventory in the repository, so the two cannot be compared row by row. This count records a task whole when any of its turns no longer replays, because its stages stay with one provider, and it counts local tool turns. Retries and the separate search step are outside it.

**Samples replayed against the current contracts.** Model clarification, polish and conflict regeneration are current. Baseline analysis answers its eight units and reduction, and misses its four sampling turns and reflection. The three recorded review categories, initial evaluation, readers' report and writing draft ask the recorded contract and miss some later turns. Range recomputation, cross-deliverable review, evaluation rewrite, writing revision, the editorial dialogue and the material variants were recorded under earlier contracts. The other rows have no recording. `pnpm run evidence:replay` repeats the review, evaluation, report, writing draft and polish readings.

**Limits to check before a launch.**

- OpenAI's route returns at most 8,192 output tokens a call, Anthropic's 32,768, and the two Gemini routes and OpenCode Go state none. Recorded baseline units reached 18,802 and reductions 30,645, reasoning included, so no case with a longer recorded answer is planned for OpenAI. At `high` another model may reason longer; a cut answer is a finding about the route, not a sample.
- A launch that names no ceiling gets 30,000 tokens for each frozen unit, 240,000 for whole `sample1`. 文学性与表达改进 and 情节一致性 are estimated at 224,513. Name an explicit ceiling for these two.
- Claim extraction admits 200 assertions a unit, 1,600 over `sample1`, each with its own verification session and up to three searches. The plan assumes four claims. Without a narrower input only the Run ceiling, and the guard's call limit, end the cost.

**Preconditions the product sets.** Every analysis plan needs a recorded model connection row in the data root, though a recording never sends on it. Both learning examples must be typed into the Book in an ordinary-production session before the recording launch: an edit made under developer-live is held as `source-scope` and nothing is sent.

### Entries shared with ordinary production

[`recording-entries.ts`](../../src/service/recording-entries.ts) names each case, the kinds it opens and its own web abilities. `recipes` gives the rule to that case alone. Before a send the entry checks the launch's identity, the case, its one rule, the planned recipient with its Credential Reference and effort, and the installed guard. Anything missing refuses with nothing sent. No refusal falls back to the ordinary sender.

| Entry | Case | Fixed input |
| --- | --- | --- |
| Card follow-up | `review-finding-dialogue` | The two questions of `RECORDING_FOLLOW_UPS`, on a card the recording's own review made on a Public SampleBook. Each question has its own ledger step, so the second carries the first answer |
| Automatic learning, both stages | `automatic-learning` | The manual edit 样例乙 to 样例甲 alone, with no memory or supervision beside it. Any other event waits unsent |
| Skill writing and translation | `skill-writing` | `RECORDING_SKILL_INTENT` and `RECORDING_SKILL_TEXT` |
| A review with a Skill | `review-with-skills` | The same Skill, alone and without references |
| Native search | `native-search-openai`, `-claude`, `-gemini` | `sample1`. This computer opens the cited page |
| Native search and page reading | `native-read-claude`, `-gemini` | `sample1`, with the model's own page reader |
| Initial evaluation and writing | `evaluation`, `writing-draft`, `writing-revision`, `material-writing` | `sample1`, with the provider's own web tools, as in ordinary production. OpenCode Go has none and refuses |

A recording never uses a saved search service. A research kind without one of these cases refuses when its plan is formed, before the first extraction and before a key is read. Each claim, separate web step, continued turn and retry has its own ledger step.

**Still closed.**

- `factual-recheck`: [`background-analysis-enrollments.ts`](../../src/service/background-analysis-enrollments.ts) enrolls nothing under a recording launch, because `backgroundProcessingEnrollment` is projected for ordinary production only. Opening it widens background authority.
- `skill-label-translation`: the entry works over the trusted GitHub preview with a held stand-in repository, but no public repository holds the fixed Skill. The guard refuses the case until a real preview exists.

A recorded review with a Skill leaves the same send receipt as ordinary production: the unit, the request and the content digests, written when the guarded request enters the transport. Each of its requests is admitted again first. A replayed answer, a refusal, a cancellation or a withheld retry leaves none; its span states only which Skill text was used.

### The separate search step

ADR 0108 releases `search-openai` and `search-anthropic` for a final step apart from the business recording. It has no supported path. Both are unmeasured candidates, so the configured-service test refuses them as `SEARCH_BACKEND_NOT_SHIPPED`; the candidate test is refused outside ordinary production and would use the model channel's credential rather than these slots; and the development evaluation knows no OpenAI protocol, sends a DeepSeek model name to Anthropic and writes no Provider Test Ledger line. Two fixed public queries would be two requests, with no recorded basis for their tokens.

Do not reach it through an ordinary-production launch, another service or a new key. The Owner chooses between two ways: drop the step, since the native search cases above ask the same two vendors for the same tool through the product and the ledger; or approve a recording-only test of the two fixed queries on the released slots through the ledger. The first needs no new admission and is the recommendation.

### Reduced live test

ADR 0108 skips a provider and role cell the recording exercised. With the ready cases five cells remain, 13 calls and about 37,300 tokens on the same estimate: the editorial dialogue on OpenAI and Claude, learning curation on Gemini and OpenCode Go, and one underlying Flash task on Gemini.
