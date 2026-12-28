//! 很大的一本书、很大的本社库：10 万条事实、10 万块资料、5 万条发现、2 万次外发。后面的任务要用的查法都走索引，
//! 不把整张表翻一遍。

use ai7_store::migrate::{BOOK, LIBRARY};
use rusqlite::{Connection, StatementStatus, config::DbConfig};

use super::tables::open;

/// 300 章、每章 40 段；做完的步骤 2 万个，各发过一次。没做完的只有几件。
const BIG_BOOK: &str = "
CREATE TEMP TABLE n AS WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99999)
    SELECT i FROM n;
INSERT INTO tasks (id, kind, title, state, page, frozen)
    SELECT 'T' || i, 'review', '审', 'done', 'finished', '{}' FROM n WHERE i < 200;
INSERT INTO tasks (id, kind, title, state, frozen) VALUES ('在做', 'review', '审', 'running', '{}');
INSERT INTO work_orders (task, key, place, kind, target, state, body, receipt)
    SELECT 'T' || i, 'o', 0, 'close_check', 'C', 'done', '{}', '{}' FROM n WHERE i < 200;
INSERT INTO work_orders (task, key, place, kind, target, state, body) VALUES ('在做', 'o', 0, 'close_check', 'C1', 'running', '{}');
INSERT INTO artifacts (id, task, step, kind, result_key, version, tags, digest, body)
    SELECT 'A' || i, 'T' || (i % 200), 'T' || (i % 200) || '/o/s/' || i, 'finding_list',
        CASE WHEN i % 4 = 0 THEN 'R' || i END, 'V', '[]', x'01', '{}' FROM n WHERE i < 20000;
INSERT INTO run_steps (id, task, order_key, step, place, op, state, result)
    SELECT 'T' || (i % 200) || '/o/s/' || i, 'T' || (i % 200), 'o', 's', i, 'llm.map_windows', 'done', 'A' || i
    FROM n WHERE i < 20000;
INSERT INTO run_steps (id, task, order_key, step, place, op, state)
    SELECT '在做/o/s/' || i, '在做', 'o', 's', i, 'llm.map_windows', 'ready' FROM n WHERE i < 5;
INSERT INTO step_needs (step, needs)
    SELECT 'T' || (i % 200) || '/o/s/' || (i + 200), 'T' || (i % 200) || '/o/s/' || i FROM n WHERE i < 19800;
INSERT INTO repeat_guard_keys (key, result_key, body) SELECT 'K' || i, 'R' || i, '{}' FROM n WHERE i < 20000;
INSERT INTO attempts (id, send_key, number, step, process, stage, outcome, route, sent, receipt)
    SELECT 'S' || i, 'K' || i, 1, 'T' || (i % 200) || '/o/s/' || i, 'P', 'received', 'completed', '{}', '[]', '{}'
    FROM n WHERE i < 20000;
INSERT INTO subscriptions (send_key, step, delivery)
    SELECT 'K' || i, 'T' || (i % 200) || '/o/s/' || i, 'received' FROM n WHERE i < 20000;
INSERT INTO usage_journal (id, kind, task, work)
    SELECT 'S' || i, 'sent', 'T' || (i % 200), 'close_check' FROM n WHERE i < 20000;
INSERT INTO findings (id, task, step, work, category, version, chapter, reason, sureness, low, mechanical)
    SELECT 'F' || i, 'T' || (i % 200), 's', 'close_check', 'c' || (i % 9), 'V', 'C' || (i % 300), '因', 'likely', 0, 0
    FROM n WHERE i < 50000;
INSERT INTO finding_fates (id, finding, fate, went)
    SELECT 'Z' || i, 'F' || i, 'landed', 'M' || i FROM n WHERE i < 50000;
INSERT INTO finding_checks (id, finding, verdict, step, model)
    SELECT 'J' || i, 'F' || i, 'change', 's', 'm' FROM n WHERE i < 50000;
INSERT INTO result_inputs (result, result_kind, input_kind, input, digest, weight)
    SELECT 'F' || (i % 50000), 'finding', CASE WHEN i < 50000 THEN 'paragraph' ELSE 'rule' END,
        'P' || (i % 12000), x'01', 'decisive' FROM n;
INSERT INTO coverage (stage, unit_kind, unit, chapter, state, content, task)
    SELECT 'read', 'paragraph', 'P' || i, 'C' || (i / 40), 'checked', x'01', 'T1' FROM n WHERE i < 12000;
INSERT INTO standings (result, result_kind, version, fate)
    SELECT 'F' || i, 'finding', 'V', CASE WHEN i % 500 = 0 THEN 'redo' ELSE 'keep' END FROM n WHERE i < 50000;
INSERT INTO archive_entries (id, kind, chapter, version, read_version, model, skills, task, digest, body)
    SELECT 'E' || i, 'chapter', 'C' || (i % 300), 'V', 'V', 'm', '[]', 'T1', x'01', '{}' FROM n WHERE i < 900;
INSERT INTO archive_people (entry, number, person, names)
    SELECT 'E' || (i % 900), i / 900, 'H' || (i % 300) || '-' || (i / 900), '[]' FROM n WHERE i < 9000;
INSERT INTO facts (entry, number, person, subject, attribute, value, layer, age_basis)
    SELECT 'E' || (i % 900), i / 900, 'H' || (i % 300) || '-' || (i / 900 % 10), 'N' || (i % 977),
        'a' || (i % 13), '值', 'narration', 'unknown' FROM n;
INSERT INTO claims (id, task, entry, key, place, quote, claim, ratings, need)
    SELECT 'L' || i, 'T1', 'E' || (i % 900), 'Y' || (i % 7000), '{}', '引', '说', '{}', i % 101 FROM n WHERE i < 20000;
INSERT INTO person_links (id, first, second, verdict, decided_by, basis)
    SELECT 'D' || i, 'H' || (i % 300) || '-1', 'H' || (i % 299) || '-2', 'same', 'model', '' FROM n WHERE i < 5000;
INSERT INTO conflicts (key, rule, sides) SELECT 'X' || i, 'age', '{}' FROM n WHERE i < 5000;
INSERT INTO conflict_verdicts (id, conflict, verdict, reason, step, model)
    SELECT 'W' || i, 'X' || i, 'consistent', '', 's', 'm' FROM n WHERE i < 5000;
INSERT INTO documents (id, kind, channel) SELECT 'O' || i, 'press', 'external' FROM n WHERE i < 50;
INSERT INTO document_versions (id, document, made_by, title, digest, content)
    SELECT 'B' || i, 'O' || (i % 50), 'editor', '题', x'01', '{}' FROM n WHERE i < 2000;
INSERT INTO scores (id, document, version, made_by, method, format, body)
    SELECT 'G' || i, 'O' || (i % 50), 'B' || (i % 2000), 'ai7', 'x', 1, '{}' FROM n WHERE i < 4000;
INSERT INTO asides (id, kind, task, paragraph, range_start, range_end, quote, asked, answer)
    SELECT 'U' || i, 'rewrite', 'T1', 'P' || (i % 12000), 0, 1, '引', '改', '{}' FROM n WHERE i < 5000;
INSERT INTO standards (id, layer, series, title) SELECT 'SD' || i, 'book', NULL, '题' FROM n WHERE i < 1000;
INSERT INTO standard_versions (id, standard, original) SELECT 'SV' || i, 'SD' || (i % 1000), ai7_digest(i)
    FROM n WHERE i < 5000;
INSERT INTO standard_clauses (version, place, number, text)
    SELECT 'SV' || (i % 500), i / 500, '第' || (i / 500) || '条', '条文' FROM n;
INSERT INTO materials (id, layer, series, use_state, title, kind, original)
    SELECT 'MA' || i, 'book', NULL, 'in_use', '题', 'text', ai7_digest(i) FROM n WHERE i < 1000;
INSERT INTO material_chunks (id, material, place, text, words, digest)
    SELECT 'MC' || i, 'MA' || (i % 1000), i / 1000, '原文', CASE WHEN i % 5000 = 7 THEN '王 冕 画 荷' ELSE '别 的 ' || i END,
        x'01' FROM n;
INSERT INTO material_translations (id, chunk, language, task, model, text, words)
    SELECT 'MT' || i, 'MC' || (i % 50000), 'zh', 'T1', 'm', '译文', CASE WHEN i % 5000 = 7 THEN '王 冕 画 荷' ELSE '别 的 ' || i END
    FROM n;
INSERT INTO skill_uses (id, layer, series, skill, version, mode)
    SELECT 'book//K' || i, 'book', NULL, 'K' || i, 'V', 'automatic' FROM n WHERE i < 5000;
INSERT INTO rule_suggestions (id, layer, series, subject, offer, words, rejected, accepted, evidence, origin, state, decided_at)
    SELECT 'RS' || i, 'book', NULL, 'S' || i, 'keep_wording', '话', 3, 0, '[]', 'learning',
        CASE WHEN i % 1000 = 0 THEN 'waiting' ELSE 'excluded' END, CASE WHEN i % 1000 <> 0 THEN 1 END FROM n;
INSERT INTO document_shelves (id, document, shelf) SELECT 'DS' || i, 'O' || (i % 50), 'archived' FROM n WHERE i < 5000;
INSERT INTO document_checks (id, document, version, entry, task, verdict)
    SELECT 'DC' || i, 'O' || (i % 50), 'B' || (i % 2000), 'E' || (i / 2000), 'T1', 'agrees' FROM n;
INSERT INTO claim_verdicts (id, key, verdict, body, volatility, checked_day, task)
    SELECT 'CV' || i, 'Y' || (i % 7000), 'confirmed', '{}', 'slow', 1, 'T1' FROM n;
INSERT INTO claim_evidence (id, verdict, url, material, tier, stance, fetched_at)
    SELECT 'CE' || i, 'CV' || (i % 50000), 'https://example.com/', CASE WHEN i % 10 = 0 THEN 'MC' || i END, 'a', 'supports', 1 FROM n;
INSERT INTO claim_decisions (id, key, verdict, decision)
    SELECT 'CD' || i, 'Y' || (i % 7000), 'CV' || i, 'adopted' FROM n WHERE i < 20000;
INSERT INTO search_tries (id, key, task, round, query) SELECT 'ST' || i, 'Y' || (i % 7000), 'T1', 1, '词' FROM n;
INSERT INTO manuscripts (id, book) VALUES ('稿', '书');
INSERT INTO versions (id, manuscript, kind, name, characters, paragraphs) VALUES ('VV', '稿', 'final', '定', 0, 0);
INSERT INTO rounds (id, manuscript, number, content) SELECT 'RD' || i, '稿', i, 'VV' FROM n WHERE i < 20;
INSERT INTO returned_notes (id, round, kind, text, mark, how)
    SELECT 'RN' || i, 'RD' || (i % 20), 'comment', '批', CASE WHEN i % 1000 >= 20 THEN 'M' || i END,
        CASE WHEN i % 1000 >= 20 THEN 'number' END FROM n;
INSERT INTO returned_note_fates (id, note, fate) SELECT 'RF' || i, 'RN' || (i % 5000), 'seen' FROM n WHERE i < 20000;
INSERT INTO round_changes (round, chapter, grade) SELECT 'RD' || (i % 20), 'C' || (i / 20), 'same' FROM n WHERE i < 6000;
INSERT INTO agreements (id, text, state) SELECT 'AG' || i, '约', CASE WHEN i % 1000 = 0 THEN 'dropped' ELSE 'kept' END FROM n;
INSERT INTO final_versions (id, version) VALUES ('FV', 'VV');
INSERT INTO delivery_packages (id, final, version, reviewed, digest) SELECT 'DP' || i, 'FV', 'VV', 'done', x'01' FROM n WHERE i < 5000;
INSERT INTO delivery_items (package, place, kind, ref, digest, included, reason)
    SELECT 'DP' || (i % 5000), i / 5000, 'report', 'B' || (i % 2000), x'01', i % 2, CASE WHEN i % 2 = 0 THEN 'not_chosen' END FROM n;
INSERT INTO maintenance_records (id, matter, kind, from_final, body, state)
    SELECT 'MR' || i, 'EV' || (i % 5000), 'erratum', 'FV', '{}', 'active' FROM n WHERE i < 20000;
INSERT INTO conversations (id, title) SELECT 'CO' || i, '题' FROM n WHERE i < 5000;
INSERT INTO messages (id, conversation, role, body) SELECT 'ME' || i, 'CO' || (i % 1000), 'ai7', '{}' FROM n;
INSERT INTO conversation_steps (id, conversation, message, tool, body)
    SELECT 'SP' || i, 'CO' || (i % 1000), 'ME' || i, 'read', '{}' FROM n;
INSERT INTO scenes (id, conversation, upto, body) SELECT 'SC' || i, 'CO' || (i % 1000), 'ME' || i, '{}' FROM n WHERE i < 20000;
INSERT INTO work_files (id, conversation, path, content)
    SELECT 'CO' || (i % 1000) || '/' || i, 'CO' || (i % 1000), '' || i, '文' FROM n WHERE i < 20000;
INSERT INTO proposals (id, conversation, batch, place, quote, becomes)
    SELECT 'PR' || i, 'CO' || (i % 1000), 'BA' || (i % 9000), '{}', '甲', '乙' FROM n;
INSERT INTO proposal_fates (id, proposal, fate) SELECT 'PF' || i, 'PR' || (i % 50000), 'dropped' FROM n;
INSERT INTO asked_questions (id, conversation, question, digest, allowed)
    SELECT 'AQ' || i, 'CO' || (i % 1000), '问', ai7_digest(i / 1000), 1 FROM n;
INSERT INTO archive_corrections (id, mark, finding, conflict, reason, revokes)
    SELECT 'AC' || i, 'M' || (i % 18000),
        CASE WHEN i % 3 <> 1 THEN 'F' || (i % 18000) END,
        CASE WHEN i % 3 <> 0 THEN 'X' || (i % 18000 % 5000) END,
        '由',
        CASE WHEN i >= 18000 THEN 'AC' || (i - 18000) END
    FROM n WHERE i < 20000;
DROP TABLE n;
";

/// 100 个书系、2000 本书，第四阶段的各表多的 10 万行。
const BIG_LIBRARY: &str = "
CREATE TEMP TABLE n AS WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99999)
    SELECT i FROM n;
INSERT INTO series (id, name) SELECT 'S' || i, '系' FROM n WHERE i < 100;
INSERT INTO books (id, manuscript, title, series) SELECT 'B' || i, 'M' || i, '书' || i, 'S' || (i % 100) FROM n WHERE i < 2000;
INSERT INTO standards (id, layer, series, title) SELECT 'SD' || i, 'series', 'S' || (i % 100), '题' FROM n WHERE i < 1000;
INSERT INTO standard_versions (id, standard, original) SELECT 'SV' || i, 'SD' || (i % 1000), ai7_digest(i)
    FROM n WHERE i < 5000;
INSERT INTO standard_clauses (version, place, number, text)
    SELECT 'SV' || (i % 500), i / 500, '第' || (i / 500) || '条', '条文' FROM n;
INSERT INTO materials (id, layer, series, use_state, title, kind, original)
    SELECT 'MA' || i, 'series', 'S' || (i % 100), 'in_use', '题', 'text', ai7_digest(i) FROM n WHERE i < 1000;
INSERT INTO material_chunks (id, material, place, text, words, digest)
    SELECT 'MC' || i, 'MA' || (i % 1000), i / 1000, '原文', CASE WHEN i % 5000 = 7 THEN '王 冕 画 荷' ELSE '别 的 ' || i END,
        x'01' FROM n;
INSERT INTO material_translations (id, chunk, language, task, model, text, words)
    SELECT 'MT' || i, 'MC' || (i % 50000), 'zh', 'T1', 'm', '译文', CASE WHEN i % 5000 = 7 THEN '王 冕 画 荷' ELSE '别 的 ' || i END
    FROM n;
INSERT INTO skill_uses (id, layer, series, skill, version, mode)
    SELECT 'series/S' || (i % 100) || '/K' || i, 'series', 'S' || (i % 100), 'K' || i, 'V', 'automatic' FROM n WHERE i < 5000;
INSERT INTO rule_suggestions (id, layer, series, subject, offer, words, rejected, accepted, evidence, origin, state, decided_at)
    SELECT 'RS' || i, 'series', 'S' || (i % 100), 'S' || i, 'keep_wording', '话', 3, 0, '[]', 'learning',
        CASE WHEN i % 1000 = 0 THEN 'waiting' ELSE 'excluded' END, CASE WHEN i % 1000 <> 0 THEN 1 END FROM n;
INSERT INTO exemplars (id, kind, title, usable, content) SELECT 'EX' || i, 'k' || (i % 500), '题', i % 2, '文' FROM n;
INSERT INTO evaluation_versions (scheme, version, number, body, origin)
    SELECT 'P' || (i % 100), 'V' || i, 1 + i / 100, '{}', '{}' FROM n WHERE i < 5000;
INSERT INTO outcomes (id, book, kind, value) SELECT 'OU' || i, 'B' || (i % 2000), 'k' || (i % 7), '1' FROM n;
INSERT INTO skill_drafts (id, name, text, result) SELECT 'SK' || i, '名', '文', 'whole' FROM n WHERE i < 5000;
INSERT INTO habits (id, category, text, rejected, accepted, evidence, state)
    SELECT 'HA' || i, 'c' || (i % 90), '话', 3, 0, '[]', CASE WHEN i % 10 = 0 THEN 'on' ELSE 'off' END FROM n WHERE i < 20000;
INSERT INTO learning_switches (id, book, is_on)
    SELECT 'LS' || i, CASE WHEN i % 1000 <> 0 THEN 'B' || (i % 2000) END, i % 2 FROM n;
INSERT INTO bundle_versions (bundle, purpose, body) SELECT 'BU' || i, 'u' || (i % 9), '{}' FROM n WHERE i < 1000;
INSERT INTO comparisons (id, purpose, candidate, incumbent, book, tasks, tried, looks, body)
    SELECT 'CM' || i, 'u' || (i % 900), 'BU' || (i % 1000), 'BU0', 'B1', '[]', 1, 1, '{}' FROM n WHERE i < 20000;
INSERT INTO release_cards (id, bundle, purpose, seen_epoch, body, expires_at)
    SELECT 'RC' || i, 'BU' || (i % 1000), 'u' || (i % 9), 1, '{}', i FROM n WHERE i < 20000;
INSERT INTO release_decisions (id, card, decision) SELECT 'RD' || i, 'RC' || (i % 20000), 'later' FROM n;
INSERT INTO series_volumes (series, book, entries) SELECT 'S' || (i % 100), 'B' || i, '[]' FROM n WHERE i < 2000;
INSERT INTO series_facts (series, book, number, kind, person, subject, attribute, value)
    SELECT 'S' || (i % 100), 'B' || (i % 2000), i, 'fact', 'H' || (i % 9000), 'N' || (i % 9001), 'a' || (i % 13), '值' FROM n;
INSERT INTO series_links (id, series, first, second, verdict, decided_by, basis)
    SELECT 'SL' || i, 'S1', 'H' || (i % 9000), 'H' || (i % 9001), 'same', 'model', '' FROM n;
INSERT INTO series_conflicts (key, series, rule, sides) SELECT 'SX' || i, 'S' || (i % 100), 'age', '{}' FROM n;
INSERT INTO series_verdicts (id, conflict, verdict) SELECT 'SQ' || i, 'SX' || (i % 50000), 'consistent' FROM n;
INSERT INTO series_corrections (id, series, book, was, becomes)
    SELECT 'SR' || i, 'S' || (i % 100), 'B1', '甲', '乙' FROM n WHERE i < 5000;
INSERT INTO series_exclusions (id, series, book, target, is_on)
    SELECT 'SE' || i, 'S' || (i % 100), 'B' || (i % 2000), CASE WHEN i % 3 = 0 THEN 'F' || i END, 1 FROM n;
INSERT INTO reuse_grants (id, series, from_book, to_book, what, is_on)
    SELECT 'RG' || i, 'S' || (i % 100), 'B' || (i % 1999), 'B' || (i % 2000), 'materials', 1 FROM n;
INSERT INTO login_slots (id, client, own, name) SELECT 'LG' || i, 'claude', 1, '名' FROM n WHERE i < 10;
DROP TABLE n;
";

/// 该走哪几个索引，照先后，隔一个空格，和这条查询。索引没有了、换成了别的，都要看得出来。
type Query = (&'static str, &'static str);

/// 一处的：查一件事、一段、一章、一个人、一个任务的，或者没做完的那几件。
const POINT: &[Query] = &[
    // 重启以后收拾现场，每次打开书都要问。
    (
        "tasks_open",
        "SELECT id FROM tasks WHERE state IN ('waiting', 'running')",
    ),
    (
        "attempts_in_flight",
        "SELECT id, send_key, stage, process FROM attempts WHERE stage IN ('registered', 'maybe_sent')",
    ),
    (
        "run_steps_open",
        "SELECT id FROM run_steps WHERE state IN ('ready', 'running', 'held') AND state = 'running'",
    ),
    (
        "recovery_plans_due",
        "SELECT id FROM recovery_plans WHERE state IN ('scheduled', 'triggering') AND continue_at <= 5",
    ),
    // 排下一步：等的都做完了没有，谁在等它。
    (
        "run_steps_open",
        "SELECT id FROM run_steps WHERE state IN ('ready', 'running', 'held') AND state = 'held' AND not_before <= 9",
    ),
    (
        "主键 sqlite_autoindex_run_steps_1",
        "SELECT need.required, step.state FROM step_needs AS need JOIN run_steps AS step ON step.id = need.needs
     WHERE need.step = 'T1/o/s/801'",
    ),
    (
        "step_needs_waiting",
        "SELECT step FROM step_needs WHERE needs = 'T1/o/s/801'",
    ),
    (
        "run_steps_by_state",
        "SELECT state, count(*) FROM run_steps WHERE task = '在做' GROUP BY state",
    ),
    (
        "work_orders_open",
        "SELECT key FROM work_orders WHERE target = 'C1' AND state IN ('waiting', 'running')",
    ),
    // 一个任务的单，照计划的先后。
    (
        "sqlite_autoindex_work_orders_1",
        "SELECT key, state FROM work_orders WHERE task = 'T7' ORDER BY place, key",
    ),
    // 做过没有、能不能发、谁在等回执。
    (
        "artifacts_by_key",
        "SELECT id FROM artifacts WHERE result_key = 'R40' ORDER BY at DESC LIMIT 1",
    ),
    (
        "sqlite_autoindex_attempts_2",
        "SELECT stage, outcome FROM attempts WHERE send_key = 'K7' ORDER BY number DESC LIMIT 1",
    ),
    (
        "repeat_guard_keys_by_result attempts_unknown attempts_resent",
        "SELECT last.id FROM repeat_guard_keys AS same JOIN attempts AS last ON last.send_key = same.key
     WHERE same.result_key = 'R7' AND last.outcome = 'unknown'
         AND NOT EXISTS (SELECT 1 FROM attempts_replaced AS again WHERE again.id = last.id)",
    ),
    (
        "subscriptions_waiting",
        "SELECT step FROM subscriptions WHERE send_key = 'K7' AND delivery = 'waiting'",
    ),
    (
        "subscriptions_by_step",
        "SELECT send_key FROM subscriptions WHERE step = 'T7/o/s/7'",
    ),
    (
        "attempts_by_step",
        "SELECT id FROM attempts WHERE step = 'T7/o/s/7' ORDER BY seq",
    ),
    (
        "recovery_plans_by_task",
        "SELECT resets_at FROM recovery_plans WHERE task = 'T7' ORDER BY at DESC LIMIT 1",
    ),
    // 重启接手时，哪一次外发是探路。
    (
        "sqlite_autoindex_recovery_plans_1 sqlite_autoindex_attempts_1 run_steps_by_state attempts_by_step",
        "SELECT max(probe.seq) FROM recovery_plans AS plan JOIN attempts AS refused ON refused.id = plan.attempt
         JOIN run_steps AS step ON step.task = plan.task
         JOIN attempts AS probe ON probe.step = step.id AND probe.seq > refused.seq AND probe.process = plan.process
     WHERE plan.id = 'N7'",
    ),
    (
        "checkpoints_latest",
        "SELECT body FROM checkpoints WHERE task = 'T7' AND order_key = 'o' AND kind = 'plan' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "usage_journal_by_task",
        "SELECT sum(output) FROM usage_journal WHERE task = 'T7'",
    ),
    // 一章里的发现、一条发现的来龙去脉。
    (
        "findings_by_chapter",
        "SELECT id FROM findings WHERE chapter = 'C7' AND fate = 'open'",
    ),
    (
        "findings_by_task",
        "SELECT id FROM findings WHERE task = 'T7' AND fate = 'dropped'",
    ),
    (
        "finding_fates_latest",
        "SELECT fate, reason FROM finding_fates WHERE finding = 'F7' ORDER BY at, seq",
    ),
    (
        "finding_checks_latest",
        "SELECT verdict FROM finding_checks WHERE finding = 'F7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT input, digest FROM result_inputs WHERE result = 'F7' AND weight = 'decisive'",
    ),
    // 这一段、这条规则变了，哪些结论受影响。
    (
        "result_inputs_used",
        "SELECT result, result_kind FROM result_inputs WHERE input_kind = 'paragraph' AND input = 'P7' AND weight = 'decisive'",
    ),
    (
        "主键",
        "SELECT fate FROM standings WHERE result = 'F7'",
    ),
    (
        "standings_to_redo",
        "SELECT result FROM standings WHERE result_kind = 'finding' AND fate = 'redo' AND fate <> 'keep' LIMIT 20",
    ),
    (
        "coverage_by_chapter",
        "SELECT stage, unit_kind, state, count(*) FROM coverage WHERE chapter = 'C7' GROUP BY stage, unit_kind, state",
    ),
    // 一个任务留下的缺口，用过某个包的任务查过哪里。
    (
        "coverage_by_task",
        "SELECT stage, unit FROM coverage WHERE task = '在做' AND state = 'refused'",
    ),
    (
        "task_events_in_order",
        "SELECT max(at) FROM task_events WHERE task = 'T7'",
    ),
    (
        "change_reports_latest",
        "SELECT body FROM change_reports WHERE version = 'V7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT state FROM coverage WHERE stage = 'read' AND unit_kind = 'paragraph' AND unit = 'P7'",
    ),
    (
        "主键",
        "SELECT seal FROM checks WHERE digest = x'01' AND version = 'V'",
    ),
    // 一章现在用哪一条、一个人的事实、按组对账。
    (
        "archive_entries_latest",
        "SELECT id, body FROM archive_entries WHERE kind = 'chapter' AND chapter = 'C7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT attribute, value FROM facts WHERE entry = 'E7'",
    ),
    (
        "facts_by_person",
        "SELECT value, entry FROM facts WHERE person = 'H7-1' AND attribute = 'a3'",
    ),
    (
        "facts_by_subject",
        "SELECT entry FROM facts WHERE subject = 'N7' AND attribute = 'a3'",
    ),
    (
        "archive_people_by_person",
        "SELECT entry FROM archive_people WHERE person = 'H7-1'",
    ),
    (
        "person_links_first person_links_second",
        "SELECT verdict FROM person_links WHERE first = 'H7-1' OR second = 'H7-1'",
    ),
    (
        "conflict_verdicts_latest",
        "SELECT verdict FROM conflict_verdicts WHERE conflict = 'X7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "claims_by_entry",
        "SELECT claim FROM claims WHERE entry = 'E7'",
    ),
    (
        "claims_by_key",
        "SELECT id FROM claims WHERE key = 'Y7'",
    ),
    (
        "claims_by_need",
        "SELECT id FROM claims ORDER BY need DESC LIMIT 20",
    ),
    // 文档现在的一版、这一版的分，这一段上改过什么。
    (
        "document_versions_latest",
        "SELECT id, title FROM document_versions WHERE document = 'O7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "scores_latest",
        "SELECT body FROM scores WHERE version = 'B7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "asides_by_place",
        "SELECT id FROM asides WHERE paragraph = 'P7' AND discarded_at IS NULL ORDER BY at",
    ),
    (
        "asides_in_order",
        "SELECT id FROM asides WHERE discarded_at IS NULL ORDER BY at DESC, id DESC LIMIT 20",
    ),
    // 一份规范文件现在的一版、它的条款；谁还用着这份原件。
    (
        "standard_versions_latest",
        "SELECT id FROM standard_versions WHERE standard = 'SD7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT number, text FROM standard_clauses WHERE version = 'SV7' ORDER BY place",
    ),
    (
        "主键",
        "SELECT text FROM standard_clauses WHERE version = 'SV7' AND number = '第7条'",
    ),
    (
        "standard_versions_by_original materials_by_original",
        "SELECT 1 FROM standard_versions WHERE original = x'07' UNION ALL SELECT 1 FROM materials WHERE original = x'07'",
    ),
    // 一份资料的全文，取回一块，它现在的译文；按两个字的人名找，原文和译文都找。
    (
        "sqlite_autoindex_material_chunks_2",
        "SELECT text FROM material_chunks WHERE material = 'MA7' ORDER BY place",
    ),
    (
        "sqlite_autoindex_material_chunks_1 sqlite_autoindex_materials_1",
        "SELECT chunk.text, its.title FROM material_chunks AS chunk JOIN materials AS its ON its.id = chunk.material
     WHERE chunk.id = 'MC7'",
    ),
    (
        "material_translations_latest",
        "SELECT text FROM material_translations WHERE chunk = 'MC7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "全文 行号 sqlite_autoindex_materials_1",
        "SELECT chunk.id, chunk.text FROM material_index
         CROSS JOIN material_chunks AS chunk ON chunk.seq = material_index.rowid
         CROSS JOIN materials AS its ON its.id = chunk.material
     WHERE material_index MATCH '\"王 冕\"' AND its.use_state = 'in_use' ORDER BY bm25(material_index) LIMIT 20",
    ),
    (
        "全文 行号 material_translations_latest",
        "SELECT found.chunk, found.text FROM translation_index
         CROSS JOIN material_translations AS found ON found.seq = translation_index.rowid
     WHERE translation_index MATCH '\"王 冕\"' AND NOT EXISTS (SELECT 1 FROM material_translations AS later
         WHERE later.chunk = found.chunk AND (later.at, later.seq) > (found.at, found.seq))
     ORDER BY bm25(translation_index) LIMIT 20",
    ),
    // 等编辑确认的建议；这种写法提过没有。
    (
        "rule_suggestions_by_state",
        "SELECT id, words FROM rule_suggestions WHERE state = 'waiting' ORDER BY at, id",
    ),
    (
        "rule_suggestions_about",
        "SELECT state, evidence FROM rule_suggestions WHERE subject = 'S7'",
    ),
    (
        "standards_by_layer",
        "SELECT id, title FROM standards WHERE layer = 'book' AND series IS NULL ORDER BY id LIMIT 50",
    ),
    (
        "materials_by_layer",
        "SELECT id, title FROM materials WHERE layer = 'book' AND series IS NULL ORDER BY id LIMIT 50",
    ),
    (
        "skill_uses_by_layer",
        "SELECT version, mode FROM skill_uses WHERE layer = 'book' AND series IS NULL AND skill = 'K7'",
    ),
    // 一篇文档收在哪里、放进过交付包没有，一条核对的结果。
    (
        "document_shelves_latest",
        "SELECT shelf FROM document_shelves WHERE document = 'O7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "document_versions_latest delivery_items_used",
        "SELECT 1 FROM document_versions AS version JOIN delivery_items AS item ON item.ref = version.id AND item.included = 1
     WHERE version.document = 'O7' LIMIT 1",
    ),
    (
        "document_checks_latest",
        "SELECT verdict FROM document_checks WHERE version = 'B7' AND entry = 'E7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    // 一条断言的结论、证据、处置和拟过的词；一块资料给哪几条当过证据。
    (
        "claim_verdicts_latest",
        "SELECT id, verdict FROM claim_verdicts WHERE key = 'Y7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "claim_evidence_of",
        "SELECT excerpt FROM claim_evidence WHERE verdict = 'CV7' ORDER BY seq",
    ),
    (
        "claim_evidence_by_material",
        "SELECT verdict FROM claim_evidence WHERE material = 'MC70'",
    ),
    (
        "claim_decisions_latest",
        "SELECT decision FROM claim_decisions WHERE key = 'Y7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "search_tries_of",
        "SELECT query, found FROM search_tries WHERE key = 'Y7' ORDER BY at, seq",
    ),
    // 一稿返稿的批注：一页一页列，没对上的单列，一条标记收到的回话；各章改到什么程度，还算数的约定。
    (
        "returned_notes_of",
        "SELECT text FROM returned_notes WHERE round = 'RD7' AND seq > 0 ORDER BY seq LIMIT 50",
    ),
    (
        "returned_notes_unplaced",
        "SELECT text FROM returned_notes WHERE round = 'RD7' AND mark IS NULL ORDER BY seq",
    ),
    (
        "returned_notes_by_mark",
        "SELECT hint FROM returned_notes WHERE mark = 'M77'",
    ),
    (
        "returned_note_fates_latest",
        "SELECT fate FROM returned_note_fates WHERE note = 'RN7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT chapter, grade FROM round_changes WHERE round = 'RD7'",
    ),
    (
        "agreements_by_state",
        "SELECT text FROM agreements WHERE state = 'kept' ORDER BY at, id LIMIT 50",
    ),
    // 各版的包，一版里有什么，一件更正现在怎么写。
    (
        "delivery_packages_in_order",
        "SELECT id, note FROM delivery_packages ORDER BY at DESC, seq DESC LIMIT 20",
    ),
    (
        "主键",
        "SELECT kind, ref, reason FROM delivery_items WHERE package = 'DP7' ORDER BY place",
    ),
    (
        "maintenance_records_latest",
        "SELECT body FROM maintenance_records WHERE matter = 'EV7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    // 工作区：各次对话，一次对话里的话、步骤、现在说到哪里、工作文件，一组建议和它们的下落，问过没有。
    (
        "conversations_in_order",
        "SELECT id, title FROM conversations ORDER BY at DESC, id DESC LIMIT 20",
    ),
    (
        "messages_in_order",
        "SELECT body FROM messages WHERE conversation = 'CO7' ORDER BY at DESC, seq DESC LIMIT 50",
    ),
    (
        "conversation_steps_in_order",
        "SELECT body FROM conversation_steps WHERE conversation = 'CO7' ORDER BY at, seq",
    ),
    (
        "scenes_latest",
        "SELECT body FROM scenes WHERE conversation = 'CO7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "work_files_in",
        "SELECT path FROM work_files WHERE conversation = 'CO7' ORDER BY path",
    ),
    (
        "proposals_in_batch proposal_fates_latest",
        "SELECT becomes, (SELECT fate FROM proposal_fates WHERE proposal = one.id ORDER BY at DESC, seq DESC LIMIT 1)
     FROM proposals AS one WHERE batch = 'BA7' ORDER BY seq",
    ),
    (
        "proposals_of",
        "SELECT batch FROM proposals WHERE conversation = 'CO7' ORDER BY at DESC, seq DESC LIMIT 50",
    ),
    (
        "asked_questions_latest",
        "SELECT allowed FROM asked_questions WHERE conversation = 'CO7' AND digest = x'07' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    // 编辑否定跨章发现写下的更正记录：按发现、按冲突，和列出未撤回的有效更正。
    (
        "archive_corrections_by_mark",
        "SELECT id, reason FROM archive_corrections WHERE mark = 'M6' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "archive_corrections_by_finding",
        "SELECT id, reason FROM archive_corrections WHERE finding = 'F6' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "archive_corrections_by_conflict",
        "SELECT id, reason FROM archive_corrections WHERE conflict = 'X7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "archive_corrections_in_order archive_corrections_revoked",
        "SELECT one.id, one.reason FROM archive_corrections AS one
         WHERE one.revokes IS NULL AND NOT EXISTS (
             SELECT 1 FROM archive_corrections AS later WHERE later.revokes = one.id)
         ORDER BY one.at DESC, one.seq DESC LIMIT 50",
    ),
];

/// 整本书的一览：数得完整就要走到头，但只走索引，不读每一行的正文。
const WHOLE: &[Query] = &[
    (
        "coverage_by_chapter",
        "SELECT chapter, stage, unit_kind, state, count(*) FROM coverage GROUP BY chapter, stage, unit_kind, state",
    ),
    (
        "findings_by_fate",
        "SELECT fate, category, count(*) FROM findings GROUP BY fate, category",
    ),
];

/// 本社库的：任务页、启动时该打开哪几本、撤回时找谁用过。
const IN_LIBRARY: &[Query] = &[
    (
        "task_list_by_page",
        "SELECT task, title FROM task_list WHERE page = 'running' ORDER BY changed_at DESC, task DESC LIMIT 50",
    ),
    (
        "task_list_by_page",
        "SELECT page, count(*) FROM task_list WHERE page = 'needs_editor'",
    ),
    (
        "task_list_by_book",
        "SELECT task FROM task_list WHERE book = 'B7' AND page = 'finished' ORDER BY changed_at DESC, task DESC LIMIT 50",
    ),
    (
        "task_list_by_book",
        "SELECT page, count(*) FROM task_list WHERE book = 'B7' GROUP BY page",
    ),
    (
        "task_list_to_continue",
        "SELECT book FROM task_list WHERE continue_at IS NOT NULL AND continue_at <= 9",
    ),
    (
        "repair_queue_waiting",
        "SELECT revocation FROM repair_queue WHERE book = 'B7' AND state = 'waiting'",
    ),
    (
        "revocations_open",
        "SELECT id, step FROM revocations WHERE finished_at IS NULL",
    ),
    (
        "revocations_of",
        "SELECT seq FROM revocations WHERE kind = 'recipe' AND target = '配'",
    ),
    (
        "bundle_skills_used",
        "SELECT bundle FROM bundle_skills WHERE version = '一'",
    ),
    (
        "bundle_recipes_used",
        "SELECT bundle FROM bundle_recipes WHERE version = '一'",
    ),
    (
        "bundle_versions_by_purpose",
        "SELECT bundle FROM bundle_versions WHERE purpose = 'full_review' ORDER BY at DESC LIMIT 20",
    ),
    (
        "sqlite_autoindex_switch_events_2",
        "SELECT from_bundle FROM switch_events WHERE purpose = 'full_review' ORDER BY epoch DESC LIMIT 1",
    ),
    (
        "sqlite_autoindex_skill_versions_2",
        "SELECT max(number) FROM skill_versions WHERE skill = '技'",
    ),
    (
        "experience_events_by_kind",
        "SELECT body FROM experience_events WHERE kind = 'decided' ORDER BY seq DESC LIMIT 20",
    ),
    (
        "experience_events_revoked",
        "SELECT id FROM experience_events WHERE revokes = '经'",
    ),
    (
        "snapshot_members_used",
        "SELECT snapshot FROM snapshot_members WHERE event = '经'",
    ),
];

/// 本社库里第四阶段的，十万行的库里问。
const IN_BIG_LIBRARY: &[Query] = &[
    // 一份规范文件现在的一版、它的条款；谁还用着这份原件。
    (
        "standard_versions_latest",
        "SELECT id FROM standard_versions WHERE standard = 'SD7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "主键",
        "SELECT number, text FROM standard_clauses WHERE version = 'SV7' ORDER BY place",
    ),
    (
        "主键",
        "SELECT text FROM standard_clauses WHERE version = 'SV7' AND number = '第7条'",
    ),
    (
        "standard_versions_by_original materials_by_original",
        "SELECT 1 FROM standard_versions WHERE original = x'07' UNION ALL SELECT 1 FROM materials WHERE original = x'07'",
    ),
    // 一份资料的全文，取回一块，它现在的译文；按两个字的人名找，原文和译文都找。
    (
        "sqlite_autoindex_material_chunks_2",
        "SELECT text FROM material_chunks WHERE material = 'MA7' ORDER BY place",
    ),
    (
        "sqlite_autoindex_material_chunks_1 sqlite_autoindex_materials_1",
        "SELECT chunk.text, its.title FROM material_chunks AS chunk JOIN materials AS its ON its.id = chunk.material
     WHERE chunk.id = 'MC7'",
    ),
    (
        "material_translations_latest",
        "SELECT text FROM material_translations WHERE chunk = 'MC7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "全文 行号 sqlite_autoindex_materials_1",
        "SELECT chunk.id, chunk.text FROM material_index
         CROSS JOIN material_chunks AS chunk ON chunk.seq = material_index.rowid
         CROSS JOIN materials AS its ON its.id = chunk.material
     WHERE material_index MATCH '\"王 冕\"' AND its.use_state = 'in_use' ORDER BY bm25(material_index) LIMIT 20",
    ),
    (
        "全文 行号 material_translations_latest",
        "SELECT found.chunk, found.text FROM translation_index
         CROSS JOIN material_translations AS found ON found.seq = translation_index.rowid
     WHERE translation_index MATCH '\"王 冕\"' AND NOT EXISTS (SELECT 1 FROM material_translations AS later
         WHERE later.chunk = found.chunk AND (later.at, later.seq) > (found.at, found.seq))
     ORDER BY bm25(translation_index) LIMIT 20",
    ),
    // 等编辑确认的建议；这种写法提过没有。
    (
        "rule_suggestions_by_state",
        "SELECT id, words FROM rule_suggestions WHERE state = 'waiting' ORDER BY at, id",
    ),
    (
        "rule_suggestions_about",
        "SELECT state, evidence FROM rule_suggestions WHERE subject = 'S7'",
    ),
    (
        "standards_by_layer",
        "SELECT id, title FROM standards WHERE layer = 'series' AND series = 'S7' ORDER BY id",
    ),
    (
        "materials_by_layer",
        "SELECT id, title FROM materials WHERE layer = 'series' AND series = 'S7' ORDER BY id",
    ),
    (
        "skill_uses_by_layer",
        "SELECT skill, version, mode FROM skill_uses WHERE layer = 'series' AND series = 'S7'",
    ),
    (
        "exemplars_by_kind",
        "SELECT id, title FROM exemplars WHERE kind = 'k7' AND usable = 1 ORDER BY id LIMIT 50",
    ),
    (
        "sqlite_autoindex_evaluation_versions_2",
        "SELECT body FROM evaluation_versions WHERE scheme = 'P7' ORDER BY number DESC LIMIT 1",
    ),
    (
        "outcomes_latest",
        "SELECT value FROM outcomes WHERE book = 'B7' AND kind = 'k0' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "skill_drafts_in_order",
        "SELECT id, name FROM skill_drafts ORDER BY at DESC, id DESC LIMIT 20",
    ),
    (
        "habits_by_state",
        "SELECT text FROM habits WHERE state = 'on' AND category = 'c10'",
    ),
    // 总开关和一本书的，各是一串。
    (
        "learning_switches_in_order",
        "SELECT at, is_on FROM learning_switches WHERE book IS NULL ORDER BY at, seq",
    ),
    (
        "learning_switches_in_order",
        "SELECT at, is_on FROM learning_switches WHERE book = 'B7' ORDER BY at, seq",
    ),
    (
        "comparisons_by_purpose",
        "SELECT body FROM comparisons WHERE purpose = 'u7' ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "release_cards_by_purpose release_decisions_latest",
        "SELECT id, (SELECT decision FROM release_decisions WHERE card = one.id ORDER BY at DESC, seq DESC LIMIT 1)
     FROM release_cards AS one WHERE purpose = 'u7' AND expires_at > 19900",
    ),
    // 书系档案。
    (
        "主键",
        "SELECT entries, stale FROM series_volumes WHERE series = 'S7' AND book = 'B7'",
    ),
    (
        "series_volumes_by_book",
        "SELECT series FROM series_volumes WHERE book = 'B7'",
    ),
    (
        "series_facts_by_subject",
        "SELECT book, value FROM series_facts WHERE series = 'S7' AND subject = 'N7' AND attribute = 'a7'",
    ),
    (
        "series_facts_by_person",
        "SELECT book, value FROM series_facts WHERE series = 'S7' AND person = 'H7'",
    ),
    (
        "series_links_first series_links_second series_links_revoked",
        "SELECT verdict FROM series_links AS one WHERE (first = 'H7' OR second = 'H7')
     AND NOT EXISTS (SELECT 1 FROM series_links AS later WHERE later.revokes = one.id)",
    ),
    (
        "series_conflicts_in_order series_verdicts_latest",
        "SELECT key, (SELECT verdict FROM series_verdicts WHERE conflict = one.key ORDER BY at DESC, seq DESC LIMIT 1)
     FROM series_conflicts AS one WHERE series = 'S7' ORDER BY at, key LIMIT 50",
    ),
    (
        "series_corrections_in_order",
        "SELECT was, becomes FROM series_corrections WHERE series = 'S7' ORDER BY at, seq",
    ),
    (
        "series_exclusions_latest",
        "SELECT is_on FROM series_exclusions WHERE series = 'S7' AND book = 'B7' AND target IS NULL
     ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "reuse_grants_latest",
        "SELECT is_on FROM reuse_grants WHERE to_book = 'B7' AND what = 'materials' AND from_book = 'B7'
     ORDER BY at DESC, seq DESC LIMIT 1",
    ),
    (
        "reuse_grants_in_series",
        "SELECT from_book, to_book, is_on FROM reuse_grants WHERE series = 'S7' ORDER BY at, seq",
    ),
    (
        "login_slots_by_client",
        "SELECT id, name FROM login_slots WHERE client = 'claude' ORDER BY id",
    ),
];

/// 查询计划里每一步怎么走。
fn plan(connection: &Connection, sql: &str) -> Vec<String> {
    connection
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap_or_else(|error| panic!("{error}\n{sql}"))
        .query_map([], |row| row.get(3))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap()
}

/// 从头翻的一步：只有翻一条部分索引，或者按索引的先后取头几条，才不算翻整张表。
fn whole_table(connection: &Connection, sql: &str, step: &str) -> bool {
    let Some(rest) = step.strip_prefix("SCAN ") else {
        return false;
    };
    if let Some((_, how)) = rest.split_once(" VIRTUAL TABLE INDEX ") {
        // 全文索引：带着要找的词才不算翻整张表。
        return !how.contains('M');
    }
    let Some((_, index)) = rest.split_once(" INDEX ") else {
        return true;
    };
    let partial: bool = connection
        .query_row(
            "SELECT sql LIKE '% WHERE %' FROM sqlite_schema WHERE name = ?1",
            [index],
            |row| row.get(0),
        )
        .unwrap();
    !partial && !sql.contains(" LIMIT ")
}

/// 走完一条查询用了多少步，照数据库自己数的。
fn effort(connection: &Connection, sql: &str) -> i32 {
    let mut query = connection.prepare(sql).unwrap();
    let mut rows = query.query([]).unwrap();
    while rows.next().unwrap().is_some() {}
    drop(rows);
    query.get_status(StatementStatus::VmStep)
}

/// 计划里走的索引，照先后。没有走索引的，写那一步的原话。
fn indexes(plan: &[String]) -> String {
    plan.iter()
        .filter(|step| step.starts_with("SCAN ") || step.starts_with("SEARCH "))
        .map(|step| match step.split_once(" INDEX ") {
            Some((table, _)) if table.ends_with("VIRTUAL TABLE") => "全文",
            Some((_, index)) => index.split(' ').next().unwrap(),
            None if step.contains(" USING INTEGER PRIMARY KEY ") => "行号",
            None if step.contains(" USING PRIMARY KEY ") => "主键",
            None => step,
        })
        .collect::<Vec<_>>()
        .join(" ")
}

/// 每条查询走的都是写着的那几个索引。
fn use_their_indexes(connection: &Connection, queries: &[Query]) {
    let wrong: Vec<_> = queries
        .iter()
        .map(|(expected, sql)| (indexes(&plan(connection, sql)), expected, sql))
        .filter(|(used, expected, _)| used != *expected)
        .map(|(used, expected, sql)| format!("走的是 {used}\n该走 {expected}\n{sql}"))
        .collect();
    assert!(wrong.is_empty(), "{}", wrong.join("\n\n"));
}

/// 十万行里找一处：不翻整张表，不先取一堆再排，走的步数也不随行数涨。
fn read_a_little(connection: &Connection, queries: &[Query]) {
    use_their_indexes(connection, queries);
    for (_, sql) in queries {
        for step in plan(connection, sql) {
            assert!(!whole_table(connection, sql, &step), "{step}\n{sql}");
            // 只要最晚的一条，索引的先后就是要的先后，不用先取一堆再排。
            let one = sql.contains("LIMIT 1") && !sql.contains("LIMIT 1 ");
            assert!(!(one && step.contains("TEMP B-TREE")), "{step}\n{sql}");
        }
        let steps = effort(connection, sql);
        assert!(steps < 10_000, "走了 {steps} 步\n{sql}");
    }
}

#[test]
fn a_big_book_is_read_by_its_indexes() {
    let book = open(&BOOK);
    book.execute_batch(&format!("BEGIN; {BIG_BOOK} COMMIT;"))
        .unwrap();
    for (table, rows) in [
        ("facts", 100_000),
        ("findings", 50_000),
        ("attempts", 20_000),
        ("material_chunks", 100_000),
        ("messages", 100_000),
    ] {
        let found: i64 = book
            .query_row(&format!("SELECT count(*) FROM {table}"), [], |row| {
                row.get(0)
            })
            .unwrap();
        assert_eq!(found, rows, "{table}");
    }
    read_a_little(&book, POINT);
    use_their_indexes(&book, WHOLE);
    let steps = effort(&book, REGISTER);
    assert!(steps < 10_000, "登记一次走了 {steps} 步");
    for (_, sql) in WHOLE {
        for step in plan(&book, sql) {
            assert!(step.contains("COVERING INDEX"), "{step}\n{sql}");
        }
    }
}

#[test]
fn the_library_is_read_by_its_indexes() {
    let library = open(&LIBRARY);
    use_their_indexes(&library, IN_LIBRARY);
    for (_, sql) in IN_LIBRARY {
        for step in plan(&library, sql) {
            assert!(!whole_table(&library, sql, &step), "{step}\n{sql}");
        }
    }
}

#[test]
fn a_big_library_is_read_by_its_indexes() {
    let library = open(&LIBRARY);
    library
        .execute_batch(&format!("BEGIN; {BIG_LIBRARY} COMMIT;"))
        .unwrap();
    read_a_little(&library, IN_BIG_LIBRARY);
}

/// 登记一次外发，写明替哪一次重发。
const REGISTER: &str =
    "INSERT INTO attempts (id, send_key, number, resends, step, process, stage, route, sent)
     VALUES ('新', 'K7', 2, 'S7', 'T7/o/s/7', 'P', 'registered', '{}', '[]')";

/// 登记以前要查的都在触发器里，每发一次查一遍：也都走索引。
#[test]
fn registering_a_send_is_checked_by_indexes() {
    let book = open(&BOOK);
    book.set_db_config(DbConfig::SQLITE_DBCONFIG_TRIGGER_EQP, true)
        .unwrap();
    let plan = plan(&book, REGISTER);
    // 最前面的是外键的，没有欠着的外键时不走。
    let triggers = plan.iter().position(|step| step.starts_with("-- TRIGGER"));
    let expected = [
        // 这个键在路上没有。
        "attempts_in_flight",
        // 同一件事发过没有，发过的替掉了没有。
        "sqlite_autoindex_repeat_guard_keys_1 repeat_guard_keys_by_result sqlite_autoindex_attempts_2",
        "attempts_resent",
        // 替的那一次在不在、是不是同一件事、替掉了没有。
        "sqlite_autoindex_attempts_1 attempts_resent sqlite_autoindex_repeat_guard_keys_1",
        "sqlite_autoindex_repeat_guard_keys_1",
        // 号用过没有。
        "sqlite_autoindex_attempts_1 sqlite_autoindex_attempts_2",
    ];
    assert_eq!(indexes(&plan[triggers.unwrap()..]), expected.join(" "));
}
