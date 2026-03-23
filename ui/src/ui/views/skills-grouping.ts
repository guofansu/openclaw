import { t } from "../../i18n/index.ts";
import type { SkillStatusEntry } from "../types.ts";

export type SkillGroup = {
  id: string;
  label: string;
  skills: SkillStatusEntry[];
};

function getSkillSourceGroups(): Array<{ id: string; label: string; sources: string[] }> {
  return [
    { id: "workspace", label: t("skills.groups.workspace"), sources: ["openclaw-workspace"] },
    { id: "built-in", label: t("skills.groups.builtIn"), sources: ["openclaw-bundled"] },
    { id: "installed", label: t("skills.groups.installed"), sources: ["openclaw-managed"] },
    { id: "extra", label: t("skills.groups.extra"), sources: ["openclaw-extra"] },
  ];
}

export function groupSkills(skills: SkillStatusEntry[]): SkillGroup[] {
  const SKILL_SOURCE_GROUPS = getSkillSourceGroups();
  const groups = new Map<string, SkillGroup>();
  for (const def of SKILL_SOURCE_GROUPS) {
    groups.set(def.id, { id: def.id, label: def.label, skills: [] });
  }
  const builtInGroup = SKILL_SOURCE_GROUPS.find((group) => group.id === "built-in");
  const other: SkillGroup = { id: "other", label: t("skills.groups.other"), skills: [] };
  for (const skill of skills) {
    const match = skill.bundled
      ? builtInGroup
      : SKILL_SOURCE_GROUPS.find((group) => group.sources.includes(skill.source));
    if (match) {
      groups.get(match.id)?.skills.push(skill);
    } else {
      other.skills.push(skill);
    }
  }
  const ordered = SKILL_SOURCE_GROUPS.map((group) => groups.get(group.id)).filter(
    (group): group is SkillGroup => Boolean(group && group.skills.length > 0),
  );
  if (other.skills.length > 0) {
    ordered.push(other);
  }
  return ordered;
}
