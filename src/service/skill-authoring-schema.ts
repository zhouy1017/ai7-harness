import { appendOnly } from './append-only.js';

// Drafts never enter the revision or selection tables until confirmation.
export const SKILL_AUTHORING_SQL = {
  imported_skill_drafts: `CREATE TABLE imported_skill_drafts (
    draft_id TEXT NOT NULL CHECK(length(draft_id) = 36),
    version INTEGER NOT NULL CHECK(version >= 1),
    state TEXT NOT NULL CHECK(state IN ('pending', 'confirmed', 'discarded')),
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64),
    PRIMARY KEY(draft_id, version)
  ) STRICT`,
  imported_skill_retirements: `CREATE TABLE imported_skill_retirements (
    skill_id TEXT PRIMARY KEY REFERENCES imported_skills(skill_id),
    revision_id TEXT NOT NULL REFERENCES imported_skill_revisions(revision_id),
    recorded_at TEXT NOT NULL,
    canonical_json TEXT NOT NULL,
    sha256 TEXT NOT NULL UNIQUE CHECK(length(sha256) = 64)
  ) STRICT`,
  ...appendOnly({ imported_skill_drafts: 'SKILL_DRAFT_IMMUTABLE', imported_skill_retirements: 'SKILL_RETIREMENT_IMMUTABLE' }),
  imported_skill_retired_grant: `CREATE TRIGGER imported_skill_retired_grant BEFORE INSERT ON imported_skill_execution_events
    WHEN NEW.action = 'grant' AND EXISTS (SELECT 1 FROM imported_skill_retirements WHERE skill_id = NEW.skill_id)
    BEGIN SELECT RAISE(ABORT, 'SKILL_RETIRED'); END`,
};
