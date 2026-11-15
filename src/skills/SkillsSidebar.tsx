// 技能库侧栏：已安装技能列表（选择与展示）。安装 / 校验等动作在主区，搜索统一由顶栏 Command Center 承担。

import { useI18n } from "../i18n";
import { IconRefresh, IconSkill } from "../icons";
import type { SkillLibrary } from "../types";
import { shortHash, sourceLabel } from "./labels";

interface SkillsSidebarProps {
  library: SkillLibrary | null;
  selected: string | null;
  error: string | null;
  onSelect: (name: string | null) => void;
  onRefresh: () => void;
}

export function SkillsSidebar({
  library,
  selected,
  error,
  onSelect,
  onRefresh,
}: SkillsSidebarProps) {
  const { t } = useI18n();
  const skills = library?.skills ?? [];

  return (
    <>
      <div className="caption sb-sec">
        <span>{t("nav.skills")}</span>
        <span className="spacer" />
        <span className="caption sb-count">{skills.length}</span>
        <button
          type="button"
          className="icon-btn"
          title={t("skills.reloadStore")}
          aria-label={t("skills.reloadStore")}
          onClick={onRefresh}
        >
          <IconRefresh />
        </button>
      </div>

      {error && <div className="session pending skills-side-error">{error}</div>}
      {!library && !error && <div className="session pending">{t("skills.loadingStore")}</div>}
      {library && skills.length === 0 && (
        <div className="session pending">{t("skills.storeEmptySidebar")}</div>
      )}

      <nav className="sidebar-list skills-list" aria-label={t("skills.installed")}>
        {skills.map((skill) => {
          const current = skill.versions.find((version) => version.contentHash === skill.currentHash);
          const missing = !current || !current.present;
          return (
            <button
              key={skill.name}
              type="button"
              className={`search-item sidebar-item skills-item${selected === skill.name ? " active" : ""}`}
              title={skill.description || skill.name}
              aria-current={selected === skill.name ? "true" : undefined}
              onClick={() => onSelect(selected === skill.name ? null : skill.name)}
            >
              <span className="icon-tile skills-item-icon"><IconSkill /></span>
              <span className="skills-item-body">
                <span className="truncate search-item-name">
                  {skill.name}
                  {missing && <span className="skill-dot error" title={t("skills.currentVersionMissing")} />}
                </span>
                <span className="truncate caption search-item-meta">
                  {sourceLabel(t, skill.source, skill.sourceType, current?.revision ?? null)}
                </span>
                <span className="caption skills-item-foot">
                  <span className="mono">{shortHash(skill.currentHash)}</span>
                  <span>{t("skills.versionCount", { count: skill.versions.length })}</span>
                </span>
              </span>
            </button>
          );
        })}
      </nav>
    </>
  );
}
