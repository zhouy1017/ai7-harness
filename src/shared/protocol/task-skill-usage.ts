/** Recorded ordinary transport entries, grouped by Run and exact Skill revision. */
export interface TaskSkillUsage {
  readonly entries: readonly {
    readonly runOrdinal: number;
    readonly categoryLabel: string | null;
    readonly name: string;
    readonly version: number;
    readonly files: readonly string[];
  }[];
  readonly truncated: boolean;
}
