---
status: accepted
date: 2026-12-12
deciders: Owner
amends: ADR 0080 §2 and §7, ADR 0079 §4.2 and ADR 0094 §2 (the clauses named in §7 below)
decides: for every model and channel, which search and which page reading a web-permitted task uses, and what follows a failure
---

# 0110 · Use the model's own web search and page reading first

[Brief #1771](https://github.com/zhouy1017/ai7-harness/issues/1771) carries the Owner's five rules of 2026-12-12, recorded on [#1767](https://github.com/zhouy1017/ai7-harness/issues/1767). Until now the model received AI7's own `websearch` and `webfetch` tools. The provider's "native" search was a separate request AI7 made for the model's query, for three providers only, and AI7 read every page itself. A Gemini model, or any model reached through an OpenCode gateway, had no native search.

## 1. The task's permission comes first

These rules apply only to a task whose frozen plan already permits the web. Permission to search and permission to open pages are read apart. A model's ability, a saved key and a setting each add nothing to either. A task without permission uses no source at all, on any model.

## 2. Which source is used

Search and page reading are chosen apart.

| The model on this channel | Search | Page reading |
| --- | --- | --- |
| has both | its own | its own |
| only searches | its own | this computer |
| only reads pages | the saved search service | its own |
| has neither, or nothing establishes it | the saved search service | this computer |

- **The editor's choice wins.** With 始终使用所选后端 on (off by default), search goes to the selected service. If that service has no key, the task asks for setup and nothing replaces the service. Page reading is unaffected.
- **The saved search service** is the selected one, then any other with a key in the default order. A model without its own search uses it directly: no notice beforehand, no dialog, no confirmation. Usage and sources are recorded as for any search. With no key saved, the task says that setup is needed.
- **Opening a page on this computer is not an outside search service.** It remains AI7's `fetch-public-source` under ADR 0074 and ADR 0080 §7.2, with its existing permission, limits and snapshot.

## 3. Having no ability and failing are different cases

Having no native search is settled before the task sends anything, and §2 answers it. A failure happens to an ability the model does have:

1. Try the same ability once more.
2. If it fails again, finish the parts that need no web, mark the rest 「未能联网核实」, and offer the editor a switch: to the saved search service for a failed search, to this computer for a failed page reading.
3. Switch only after the editor presses it. A saved key, a setting or an earlier press for another task never stands in for that press. With no key saved, the offer is setup.

Failure includes an error the provider reports inside a successful response, which is how all four record a failed search or page. A search that finds nothing has not failed.

The frozen backup chain between two saved services (ADR 0094 §2) is unchanged. It never takes over from a native tool.

## 4. Original pages

Factual verification keeps the original text of every page it cites, read by this computer, whichever tool found the page. A provider's citation, snippet or summary locates a page and is never the retained original. Some providers return no page text, and DeepSeek's `cited_text` is the answer's own sentence. A page that cannot be read is stated as unread and counts as unverified.

## 5. What a channel has is declared

The provider documents under `config/providers/` declare native search and native page reading apart, for one route and exact model ids, with the vendor page and the day it was read. They also hold the tool object the request carries and whether the page allows it beside function tools, beside structured output, and beside the other native tool.

- **Availability belongs to the channel.** A model behind a gateway has what that gateway documents. The OpenCode Go and Zen pages document neither ability, so every model there counts as having neither until a page or a recorded live item says otherwise.
- **Undeclared means none**, for a model the page does not name and for an unknown model id alike.
- **Documented is not verified.** A documented tool is used and stays marked as untested. Only a recorded live item marks it verified.
- **A combination no page states is not tried.** The native tool then travels in a request of its own, as it does where the vendor refuses the combination. A refused combination is no reason to give up the native tool.

[Provider support](../development/provider-support.md#native-web-tools) lists the current declarations, generated from the documents. `src/service/provider/web-access.ts` makes the choices in §§1–3 and §5 and sends nothing.

## 6. What goes out, and activation

A native tool runs at the provider that already holds the request, under the request's own content scope and authorization. It opens no new connection from AI7. The provider composes the search words and may pass them to its search engine, and it fetches the addresses the model reads. The task's material categories and the ban on publishing manuscript text (ADR 0079 §4) apply to the request as before.

Native tools are a new tool in the sense of ADR 0095 §6, so a production policy successor must admit them before any Run uses them. Until that successor and the request support exist, current Runs keep today's path and this record changes no behaviour. A plan frozen earlier keeps the source it froze. A new plan freezes its choice, including the tool object.

## 7. Clauses amended

| Owner | Affected sentences |
| --- | --- |
| [ADR 0080 §2](0080-assign-a-provider-route-and-model-to-every-task-that-transmits.md#2--the-profile-capability-set-gains-toolcalling-and-websearchtool-and-a-binding-declares-its-context-size) | `webSearchTool` remains the catalogue's reading of whether a vendor documents a search tool. The declaration in §5 decides what a task uses, and it adds page reading. |
| [ADR 0080 §7](0080-assign-a-provider-route-and-model-to-every-task-that-transmits.md#7--ai7-platform-tools-websearch-and-webfetch) | §7.1's account of `websearch` and `webfetch` as the tools a web-permitted Run gives its model applies where the model has no such ability of its own, or the editor chose the service. §7.2's `tools-present` refusal also admits the declared native tools once the policy names them. The breakers, budget and result rules of §7.4 stay. |
| [ADR 0079 §4.2](0079-record-the-owner-s-decisions-of-2026-09-10-on-storage-policies-export-egress-providers-and-samplebooks.md#4--network-egress-in-the-product) | Search remains the model's decision. The provider's own search is the default supply, and §2 names the one that replaces it. |
| [ADR 0094 §2](0094-unified-multi-provider-runtime-global-learning-agent-and-word-track-changes-intake.md#2-research-engines-remain-evidence-producers) | The default-source setting and the backup chain govern saved search services, reached under §§2–3. |

ADR 0099 §1's processing scope is unchanged.
