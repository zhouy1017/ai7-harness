//! 第三阶段起的每张表各放几行自拟的内容。升级、备份、恢复和合并的用例共用。
//!
//! 每一处能放书稿文字的地方都放 `text`，好查它有没有漏到不该去的地方。

/// 一本书的书库。任务一正做到一半：发出去一次还没回，登记了一次还没发；任务二在等额度重置；
/// 任务三做完了。`n` 接在每个号后面，两本书的号不会一样。
pub fn book(n: usize, text: &str) -> String {
    let task = format!("任务{n}");
    // 版本和稿次的号，别处要读成标识。
    let [version, round] = [1, 2].map(|kind| format!("00000000-0000-4000-900{kind}-{n:012}"));
    let words = spaced(text);
    let step = |name: &str, place: u32| format!("{task}/check-1/{name}/{place}");
    let (first, second, third) = (step("read", 0), step("read", 1), step("read", 2));
    format!(
        r#"
INSERT INTO failure_counts (scope, what, times) VALUES ('{task}', 'overloaded', 2);
INSERT INTO tasks (id, kind, title, state, bundle, frozen) VALUES
    ('{task}', 'review', '全面审阅', 'running', '整包', '{{"request":"{text}"}}');
INSERT INTO tasks (id, kind, title, state, page, frozen) VALUES
    ('等额度{n}', 'review', '全面审阅', 'waiting', 'running', '{{}}'),
    ('做完{n}', 'review', '全面审阅', 'done', 'finished', '{{}}');
INSERT INTO task_events (id, task, kind, said) VALUES ('事{n}', '{task}', 'asked', '{text}');
INSERT INTO work_orders (task, key, place, kind, target, state, body) VALUES
    ('{task}', 'check-1', 0, 'close_check', '章{n}', 'running',
        json_object('asked', '{text}', 'target', json_object('on', 'chapter', 'chapter', '章{n}')));
INSERT INTO work_orders (task, key, place, kind, target, state, body, receipt) VALUES
    ('做完{n}', 'check-1', 0, 'close_check', '章{n}', 'done', '{{}}', '{{}}');
INSERT INTO artifacts (id, task, step, kind, result_key, version, model, tags, digest, body) VALUES
    ('材料{n}', '{task}', '{first}', 'finding_list', '结果键{n}', '版{n}', '模型', '[]', x'01', '{text}');
INSERT INTO run_steps (id, task, order_key, step, place, op, state, result) VALUES
    ('{first}', '{task}', 'check-1', 'read', 0, 'llm.map_windows', 'done', '材料{n}'),
    ('{second}', '{task}', 'check-1', 'read', 1, 'llm.map_windows', 'running', NULL),
    ('{third}', '{task}', 'check-1', 'read', 2, 'llm.map_windows', 'running', NULL);
INSERT INTO step_needs (step, needs) VALUES ('{third}', '{first}');
INSERT INTO checkpoints (id, task, kind, body) VALUES ('存盘{n}', '{task}', 'plan', '{text}');
INSERT INTO repeat_guard_keys (key, result_key, body) VALUES
    ('键收到{n}', '结果收到{n}', '{{}}'), ('键在途{n}', '结果在途{n}', '{{}}'),
    ('键登记{n}', '结果登记{n}', '{{}}'), ('键拒单{n}', '结果拒单{n}', '{{}}'),
    ('键不明{n}', '结果不明{n}', '{{}}');
INSERT INTO attempts (id, send_key, number, step, process, stage, outcome, why, route, sent, receipt) VALUES
    ('收到{n}', '键收到{n}', 1, '{first}', '进程', 'received', 'completed', NULL, '{{}}', '[]',
        '{{"kind":"completed","text":"{text}","model":null}}'),
    ('在途{n}', '键在途{n}', 1, '{second}', '进程', 'registered', NULL, NULL, '{{}}', '[]', NULL),
    ('登记{n}', '键登记{n}', 1, '{third}', '进程', 'registered', NULL, NULL, '{{}}', '[]', NULL),
    ('拒单{n}', '键拒单{n}', 1, '{second}', '进程', 'received', 'window_exhausted', NULL, '{{}}', '[]',
        '{{"kind":"refused","class":"window_exhausted","resets_at":1000}}'),
    ('不明{n}', '键不明{n}', 1, '{second}', '进程', 'received', 'unknown', '"no_ending"', '{{}}', '[]',
        '{{"kind":"refused","class":"unknown","reason":{{"kind":"total_timeout"}}}}');
UPDATE attempts SET stage = 'maybe_sent' WHERE id = '在途{n}';
INSERT INTO subscriptions (send_key, step, delivery) VALUES
    ('键收到{n}', '{first}', 'received'), ('键在途{n}', '{second}', 'waiting');
INSERT INTO recovery_plans (id, task, attempt, pool, window, resets_at, continue_at, grace_until, frozen)
    VALUES ('计划{n}', '等额度{n}', '拒单{n}', '池', 'weekly', 1000, 1060, 90000, '{{}}');
INSERT INTO usage_journal (id, kind, task, work) VALUES ('收到{n}', 'sent', '{task}', 'close_check');
INSERT INTO result_inputs (result, result_kind, input_kind, input, digest, weight) VALUES
    ('材料{n}', 'artifact', 'paragraph', '段{n}', x'02', 'decisive'),
    ('材料{n}', 'artifact', 'not_found', '查过的词{text}', NULL, 'decisive');
INSERT INTO checks (digest, seal, version, checker, report) VALUES
    (x'01', 'quote_verified', '版{n}', 1, '{text}');
INSERT INTO change_reports (id, version, body) VALUES ('增量{n}', '版{n}', '{{}}');
INSERT INTO standings (result, result_kind, version, fate) VALUES ('材料{n}', 'artifact', '版{n}', 'keep');
INSERT INTO coverage (stage, unit_kind, unit, chapter, state, content, task) VALUES
    ('close_check', 'paragraph', '段{n}', '章{n}', 'checked', x'02', '{task}');
INSERT INTO findings (id, task, step, work, category, version, chapter, paragraph, range_start,
    range_end, quote, reason, sureness, low, mechanical) VALUES
    ('发现{n}', '{task}', '{first}', 'close_check', 'typo', '版{n}', '章{n}', '段{n}', 0, 2, '{text}',
        '{text}', 'likely', 0, 0);
INSERT INTO finding_checks (id, finding, verdict, reason, step, model) VALUES
    ('复审{n}', '发现{n}', 'change', '{text}', '{first}', '模型');
INSERT INTO finding_fates (id, finding, fate, went) VALUES ('去向{n}', '发现{n}', 'landed', '标{n}');
INSERT INTO archive_entries (id, kind, chapter, version, read_version, model, skills, task, digest, body)
    VALUES ('条目{n}', 'chapter', '章{n}', '版{n}', '版{n}', '模型', '[]', '{task}', x'03', '{text}');
INSERT INTO claims (id, task, entry, key, place, quote, claim, ratings, need) VALUES
    ('说法{n}', '{task}', '条目{n}', '说法键{n}', '{{}}', '{text}', '{text}', '{{}}', 60);
INSERT INTO asides (id, kind, task, paragraph, range_start, range_end, quote, asked, answer, edited, edits) VALUES
    ('改写{n}', 'rewrite', '{task}', '段{n}', 0, 2, '{text}', '改短些', '{text}', '{text}', 1);
INSERT INTO archive_people (entry, number, person, names) VALUES ('条目{n}', 1, '人物{n}', '["{text}"]');
INSERT INTO facts (entry, number, person, subject, attribute, value, layer, age_basis) VALUES
    ('条目{n}', 1, '人物{n}', '{text}', 'age', '{text}', 'narration', 'unknown');
INSERT INTO events (entry, number, gist, who) VALUES ('条目{n}', 1, '{text}', '["人物{n}"]');
INSERT INTO threads (entry, number, gist) VALUES ('条目{n}', 1, '{text}');
INSERT INTO reveals (entry, number, secret, chapter) VALUES ('条目{n}', 1, '{text}', '章{n}');
INSERT INTO person_links (id, first, second, verdict, decided_by, basis) VALUES
    ('归并{n}', '人物{n}', '另一处{n}', 'same', 'editor', '{text}');
INSERT INTO person_links (id, first, second, verdict, revealed, decided_by, basis) VALUES
    ('揭示{n}', '人物{n}', '化名{n}', 'same_from',
        '{{"chapter":"章{n}","paragraph":"段{n}","start":0,"end":2,"fingerprint":"01"}}', 'model', '{text}');
INSERT INTO conflicts (key, rule, sides) VALUES ('冲突{n}', 'age', '{text}');
INSERT INTO conflict_verdicts (id, conflict, verdict, reason, step, model) VALUES
    ('核过{n}', '冲突{n}', 'consistent', '{text}', '{first}', '模型');
INSERT INTO archive_corrections (id, finding, conflict, reason) VALUES
    ('更正{n}', '发现{n}', '冲突{n}', '{text}');
INSERT INTO documents (id, kind, channel) VALUES ('文档{n}', 'editorial_report', 'internal');
INSERT INTO document_versions (id, document, made_by, title, version, task, model, digest, content) VALUES
    ('文版{n}', '文档{n}', 'ai7', '审稿报告', '版{n}', '{task}', '模型', x'04', '{text}');
INSERT INTO document_drafts (id, from_version, title, content) VALUES
    ('文档{n}', '文版{n}', '审稿报告', '{text}');
INSERT INTO scores (id, document, version, made_by, method, format, body) VALUES
    ('打分{n}', '文档{n}', '文版{n}', 'ai7', 'EVALUATION_PROFILE_V1', 1, '{text}');
INSERT INTO standards (id, layer, title) VALUES ('规范{n}', 'book', '{text}');
INSERT INTO standard_versions (id, standard, file_name) VALUES ('规范版{n}', '规范{n}', '{text}.docx');
INSERT INTO standard_clauses (version, place, number, heading, text, doubt) VALUES
    ('规范版{n}', 0, NULL, NULL, '{text}', NULL), ('规范版{n}', 1, '第三条', '{text}', '{text}', 'gap');
INSERT INTO materials (id, layer, use_state, title, kind, language, source, file_name) VALUES
    ('资料{n}', 'book', 'in_use', '{text}', 'word', 'en', '{{"from":"{text}"}}', '{text}.docx');
INSERT INTO material_chunks (id, material, place, heading, text, words, digest) VALUES
    ('块{n}', '资料{n}', 0, '{text}', '{text}', '{words}', x'05');
INSERT INTO material_translations (id, chunk, language, task, model, text, words) VALUES
    ('译{n}', '块{n}', 'zh', '{task}', '模型', '{text}', '{words}');
INSERT INTO document_shelves (id, document, shelf) VALUES ('收{n}', '文档{n}', 'archived');
INSERT INTO document_checks (id, document, version, entry, task, verdict, reason, places) VALUES
    ('核对{n}', '文档{n}', '文版{n}', '条', '{task}', 'differs', '{text}', '[{{"quote":"{text}"}}]');
INSERT INTO skill_uses (id, layer, skill, version, mode) VALUES
    ('book//技能{n}', 'book', '技能{n}', '技一', 'automatic');
INSERT INTO rule_suggestions (id, layer, subject, offer, words, rejected, accepted, evidence, origin, state)
    VALUES ('建议{n}', 'book', '{{"kind":"wording","wording":"{text}"}}', 'keep_wording', '{text}', 4, 0,
        '["经验"]', 'learning', 'waiting');
INSERT INTO claim_verdicts (id, key, verdict, why, body, volatility, checked_day, task) VALUES
    ('结论{n}', '说法键{n}', 'undecided', '"weak"', '{{"note":"{text}"}}', 'slow', 20000, '{task}');
INSERT INTO claim_evidence (id, verdict, url, title, publisher, tier, stance, excerpt, fetched_at) VALUES
    ('证据{n}', '结论{n}', 'https://example.com/', '{text}', '{text}', 'b', 'supports', '{text}', 1);
INSERT INTO claim_decisions (id, key, verdict, decision, reason) VALUES
    ('断处{n}', '说法键{n}', '结论{n}', 'recheck', '{text}');
INSERT INTO search_tries (id, key, task, round, query, attempt, found) VALUES
    ('检索{n}', '说法键{n}', '{task}', 1, '{text}', '收到{n}', 3);
INSERT INTO search_tries (id, key, task, round, query, blocked) VALUES
    ('拦下{n}', '说法键{n}', '{task}', 1, '{text}', 'copied');
INSERT INTO manuscripts (id, book) SELECT '稿件', '书' WHERE NOT EXISTS (SELECT 1 FROM manuscripts);
INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs)
    SELECT '{version}', id, 'final', '{text}', 0, 0 FROM manuscripts LIMIT 1;
INSERT INTO final_versions (id, version, scope, basis) VALUES ('发稿{n}', '{version}', '{text}', '{text}');
INSERT INTO rounds (id, manuscript, number, content) SELECT '{round}', id,
    1 + (SELECT coalesce(max(number), 0) FROM rounds), '{version}' FROM manuscripts LIMIT 1;
INSERT INTO returned_notes (id, round, kind, author, text, hint) VALUES
    ('返批{n}', '{round}', 'comment', '{text}', '{text}', 'replied');
INSERT INTO returned_note_fates (id, note, fate, mark) VALUES ('返处{n}', '返批{n}', 'assigned', '标{n}');
INSERT INTO round_changes (round, chapter, grade) VALUES ('{round}', '章{n}', 'rewritten');
INSERT INTO agreements (id, round, text, basis, state) VALUES
    ('约定{n}', '{round}', '{text}', '{{"note":"{text}"}}', 'kept');
INSERT INTO delivery_packages (id, final, version, note, reviewed, digest) VALUES
    ('交付{n}', '发稿{n}', '{version}', '{text}', 'partly', x'06');
INSERT INTO delivery_items (package, place, kind, ref, digest, included, reason, checks) VALUES
    ('交付{n}', 0, 'report', '文版{n}', x'06', 1, NULL, '["{text}"]'),
    ('交付{n}', 1, 'document', NULL, NULL, 0, 'missing', '[]');
INSERT INTO maintenance_records (id, matter, kind, from_final, body, state) VALUES
    ('维护{n}', '事{n}', 'erratum', '发稿{n}', '{{"was":"{text}"}}', 'active');
INSERT INTO conversations (id, title) VALUES ('对话{n}', '{text}');
INSERT INTO messages (id, conversation, role, body, task) VALUES
    ('话{n}', '对话{n}', 'editor', '{{"kind":"said","text":"{text}"}}', '{task}');
INSERT INTO conversation_steps (id, conversation, message, tool, task, order_key, body) VALUES
    ('做{n}', '对话{n}', '话{n}', 'dispatch', '{task}', 'check-1', '{{"kind":"step","text":"{text}"}}');
INSERT INTO scenes (id, conversation, upto, body) VALUES ('场{n}', '对话{n}', '话{n}', '{text}');
INSERT INTO work_files (id, conversation, path, content) VALUES
    ('对话{n}/草稿.md', '对话{n}', '草稿.md', '{text}');
INSERT INTO proposals (id, conversation, batch, place, quote, becomes, reason, finding) VALUES
    ('提议{n}', '对话{n}', '组{n}', '{{}}', '{text}', '{text}', '{text}', '发现{n}');
INSERT INTO proposal_fates (id, proposal, fate, mark) VALUES ('议定{n}', '提议{n}', 'agreed', '标{n}');
INSERT INTO asked_questions (id, conversation, question, digest, allowed, tainted) VALUES
    ('问过{n}', '对话{n}', '{text}', x'07', 1, 1);
"#
    )
}

/// 索引用的写法：一个字一个字用空格隔开。
pub fn spaced(text: &str) -> String {
    let letters: Vec<String> = text.chars().map(String::from).collect();
    letters.join(" ")
}

/// 本社库里几本书共用的，单书包不许带的，每一处都有 `shared`。书库里的 `整包` 指的是这里的那一个。
pub fn library(shared: &str) -> String {
    let words = spaced(shared);
    format!(
        r#"
INSERT INTO failure_counts (scope, what, times) VALUES ('{shared}断路器', 'overloaded', 4);
INSERT INTO skill_versions (skill, version, number, body, origin) VALUES ('技能', '技一', 1, x'05', '{shared}');
INSERT INTO recipe_versions (recipe, version, number, body, origin) VALUES
    ('配方', '配一', 1, '{shared}', '{{}}');
INSERT INTO experience_events (id, kind, body) VALUES ('经验', 'decided', '{shared}');
INSERT INTO experience_snapshots (id, purpose) VALUES ('快照', 'full_review');
INSERT INTO snapshot_members (snapshot, event) VALUES ('快照', '经验');
INSERT INTO bundle_versions (bundle, purpose, snapshot, body) VALUES ('整包', 'full_review', '快照', '{shared}');
INSERT INTO bundle_skills (bundle, skill, version) VALUES ('整包', '技能', '技一');
INSERT INTO bundle_recipes (bundle, recipe, version) VALUES ('整包', '配方', '配一');
INSERT INTO recipe_pointers (purpose, bundle) VALUES ('full_review', '整包');
INSERT INTO switch_events (id, purpose, to_bundle, epoch, reason) VALUES
    ('切换', 'full_review', '整包', 1, '{shared}');
INSERT INTO model_accounts (id, name, provider, pool, address) VALUES
    ('连接', '{shared}中转站', 'relay', '池', 'https://example.com/v1');
INSERT INTO quota_snapshots (account, bucket, body) VALUES ('连接', 'five_hour', '{shared}');
INSERT INTO search_services (id, name, provider) VALUES ('搜索', '{shared}搜索', 'relay');
INSERT INTO login_slots (id, client, own, name, folder, identity) VALUES
    ('本机', 'claude', 1, '本机已有的登录', NULL, '{LOGIN}'), ('专用', 'codex', 0, '{LOGIN}', '{LOGIN}', NULL);
INSERT INTO standards (id, layer, title) VALUES ('社规范', 'house', '{shared}');
INSERT INTO standard_versions (id, standard, file_name) VALUES ('社规范版', '社规范', '{shared}.pdf');
INSERT INTO standard_clauses (version, place, number, text, doubt) VALUES
    ('社规范版', 0, '第一条', '{shared}', 'repeated');
INSERT INTO materials (id, layer, use_state, title, kind) VALUES ('社资料', 'house', 'in_use', '{shared}', 'web');
INSERT INTO material_chunks (id, material, place, text, words, digest) VALUES
    ('社块', '社资料', 0, '{shared}', '{words}', x'05');
INSERT INTO material_translations (id, chunk, language, task, model, text, words) VALUES
    ('社译', '社块', 'zh', '本社任务', '模型', '{shared}', '{words}');
INSERT INTO exemplars (id, kind, title, content) VALUES ('范例', 'press', '{shared}', '{shared}');
INSERT INTO evaluation_versions (scheme, version, number, body, origin) VALUES
    ('方案', '案一', 1, '{shared}', '{{}}');
INSERT INTO skill_drafts (id, name, text, result) VALUES ('技稿', '{shared}', '{shared}', 'asks');
INSERT INTO skill_uses (id, layer, skill, version, mode) VALUES
    ('house//{shared}', 'house', '{shared}', '技一', 'on_request');
INSERT INTO rule_suggestions (id, layer, subject, offer, words, rejected, accepted, evidence, origin, state, rule,
    decided_at) VALUES ('社建议', 'house', '{{"kind":"wording","wording":"{shared}"}}', 'keep_wording',
        '{shared}', 4, 0, '["经验"]', 'learning', 'accepted', '规则', 1);
INSERT INTO habits (id, category, text, rejected, accepted, evidence, state) VALUES
    ('习惯', 'typo', '{shared}', 3, 1, '["经验"]', 'on');
INSERT INTO learning_switches (id, is_on) VALUES ('总开关', 1);
INSERT INTO comparisons (id, purpose, candidate, incumbent, book, tasks, tried, looks, body) VALUES
    ('对照', 'full_review', '整包', '整包', '哪本', '[]', 1, 1, '{shared}');
INSERT INTO release_cards (id, bundle, purpose, seen_epoch, comparison, body, expires_at) VALUES
    ('卡', '整包', 'full_review', 1, '对照', '{shared}', 9);
INSERT INTO release_decisions (id, card, decision, event) VALUES ('批', '卡', 'approved', '切换');
INSERT INTO series_links (id, series, first, second, verdict, decided_by, basis) VALUES
    ('卷归并', '书系', '甲人', '乙人', 'same', 'editor', '{shared}');
INSERT INTO series_conflicts (key, series, rule, sides) VALUES ('卷冲突', '书系', 'age', '{shared}');
INSERT INTO series_verdicts (id, conflict, verdict, settled, from_volume, reason) VALUES
    ('卷核', '卷冲突', 'consistent', 'intended', 2, '{shared}');
INSERT INTO series_corrections (id, series, book, was, becomes) VALUES
    ('旧卷更正', '书系', '哪本', '{shared}', '{shared}');
INSERT INTO series_exclusions (id, series, book, target, is_on) VALUES ('不参与', '书系', '哪本', NULL, 1);
INSERT INTO reuse_grants (id, series, from_book, to_book, what, is_on) VALUES
    ('授权', '书系', '哪本', '哪本', 'materials', 1);
"#
    )
}

/// 官方客户端登录的是谁、放在哪里。哪种包都不带。
pub const LOGIN: &str = "只在这台上登录的";

/// 本社库里属于一本书的：任务页的两行，一次撤回要修它，录过的实际结果，不让学的开关，和并进书系的那一份。
/// `id` 是书号。
pub fn listed(n: usize, id: &str, text: &str) -> String {
    format!(
        "INSERT INTO task_list (task, book, kind, title, state, page, started_at, changed_at) VALUES
             ('任务{n}', '{id}', 'review', '{text}', 'running', 'running', 1, 2),
             ('做完{n}', '{id}', 'review', '{text}', 'done', 'finished', 1, 2);
         INSERT INTO task_list (task, book, kind, title, state, page, continue_at, started_at, changed_at,
              detail) VALUES
             ('等额度{n}', '{id}', 'review', '{text}', 'waiting', 'running', 1060, 1, 2,
              json_object('plan', json_object('plan', '计划{n}', 'state', 'scheduled', 'window', 'weekly',
                  'resets_at', 1000, 'continue_at', 1060, 'rescheduled', 0)));
         INSERT INTO revocations (id, kind, target, reason) VALUES ('撤回{n}', 'recipe', '配{n}', '{text}');
         INSERT INTO repair_queue (revocation, book) VALUES ('撤回{n}', '{id}');
         INSERT INTO outcomes (id, book, kind, value, note) VALUES ('实际{n}', '{id}', 'price', '{text}', '{text}');
         INSERT INTO learning_switches (id, book, is_on) VALUES ('不学{n}', '{id}', 0);
         INSERT INTO series (id, name) VALUES ('{text}系', '{text}');
         UPDATE books SET series = '{text}系', volume = 1 WHERE id = '{id}';
         INSERT INTO series_volumes (series, book, entries, settled) VALUES ('{text}系', '{id}', '[]', 1);
         INSERT INTO series_facts (series, book, number, kind, subject, value, place)
             VALUES ('{text}系', '{id}', 1, 'fact', '{text}', '{text}', '{{}}');"
    )
}
