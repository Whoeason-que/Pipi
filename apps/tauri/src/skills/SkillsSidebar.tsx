// 技能库侧栏：已安装技能列表（选择与展示）。安装 / 校验等动作在主区，搜索统一由顶栏 Command Center 承担。

import { LoadingState } from "../components/LoadingState";
import { Notice } from "../components/Notice";
import { SidebarPane } from "../components/SidebarPane";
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
    <SidebarPane
      title={t("nav.skills")}
      count={skills.length}
      actions={
        <button
          type="button"
          className="icon-btn"
          title={t("skills.reloadStore")}
          aria-label={t("skills.reloadStore")}
          onClick={onRefresh}
        >
          <IconRefresh />
        </button>
      }
    >
      {error && <Notice compact>{error}</Notice>}
      {!library && !error && <LoadingState label={t("skills.loadingStore")} />}
      {library && skills.length === 0 && (
        <div className="list-status">{t("skills.storeEmptySidebar")}</div>
      )}

      <nav className="sidebar-list skills-list" aria-label={t("skills.installed")}>
        {skills.map((skill) => {
          const current = skill.versions.find((version) => version.contentHash === skill.currentHash);
          const missing = !current || !current.present;
          return (
            <button
              key={skill.name}
              type="button"
              className={`sidebar-item skills-item${selected === skill.name ? " active" : ""}`}
              title={skill.description || skill.name}
              aria-current={selected === skill.name ? "page" : undefined}
              onClick={() => onSelect(selected === skill.name ? null : skill.name)}
            >
              <span className="icon-tile sidebar-item-icon"><IconSkill /></span>
              <span className="skills-item-body">
                <span className="truncate sidebar-item-title">
                  {skill.name}
                  {missing && <span className="status-dot danger" title={t("skills.currentVersionMissing")} />}
                </span>
                <span className="truncate sidebar-item-meta">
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
    </SidebarPane>
  );
}
