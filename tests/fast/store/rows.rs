//! 第三阶段的每张表各放几行自拟的内容。升级、备份、恢复和合并的用例共用。
//!
//! 每一处能放书稿文字的地方都放 `text`，好查它有没有漏到不该去的地方。

/// 一本书的书库。任务一正做到一半：发出去一次还没回，登记了一次还没发；任务二在等额度重置；
/// 任务三做完了。`n` 接在每个号后面，两本书的号不会一样。
pub fn book(n: usize, text: &str) -> String {
    let task = format!("任务{n}");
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
INSERT INTO documents (id, kind, channel) VALUES ('文档{n}', 'editorial_report', 'internal');
INSERT INTO document_versions (id, document, made_by, title, version, task, model, digest, content) VALUES
    ('文版{n}', '文档{n}', 'ai7', '审稿报告', '版{n}', '{task}', '模型', x'04', '{text}');
INSERT INTO document_drafts (id, from_version, title, content) VALUES
    ('文档{n}', '文版{n}', '审稿报告', '{text}');
INSERT INTO scores (id, document, version, made_by, method, format, body) VALUES
    ('打分{n}', '文档{n}', '文版{n}', 'ai7', 'EVALUATION_PROFILE_V1', 1, '{text}');
"#
    )
}

/// 本社库里几本书共用的，单书包不许带的，每一处都有 `shared`。书库里的 `整包` 指的是这里的那一个。
pub fn library(shared: &str) -> String {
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
"#
    )
}

/// 本社库里属于一本书的：任务页的两行，和一次撤回要修它。`id` 是书号。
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
         INSERT INTO repair_queue (revocation, book) VALUES ('撤回{n}', '{id}');"
    )
}
