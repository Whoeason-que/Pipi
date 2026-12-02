//! 技能（Skills）—— SKILL.md 的发现、解析与过滤（av 标准的一部分）。
//!
//! 渐进式披露（移植自 pi 的最小技能系统）：只有技能的**名称与描述**常驻
//! 上下文，模型需要时用 read 工具按需读取 SKILL.md 全文 —— 索引 + 按需
//! 读取就是全部机制，不需要专用工具。
//!
//! 技能来源（由宿主决定）：
//! - 约定目录（Agent 目录 `skills/`、项目 `.pi/skills`）；
//! - av 契约 `[resources.skills].sources` 的声明式路径；
//! - 全局 store（`~/.av/skills/<name>/<hash16>/`，经 `[resources.skills].use`
//!   声明启用，见 [`crate::skills::store`]）。
//!
//! 本模块只负责**发现与解析**；索引渲染在宿主的 system prompt 组装层。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

/// 技能元信息（SKILL.md frontmatter）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SkillMeta {
    pub name: String,
    pub description: Option<String>,
    /// `true` 时仅允许显式调用，不注入模型可见技能索引。
    pub disable_model_invocation: bool,
    /// SKILL.md 的绝对路径（模型用 read 工具按需加载全文）。
    pub path: PathBuf,
}

/// 扫描一个技能目录：containment_root 之外的路径一律拒绝（canonical 之后判定），
/// 跨调用按路径与技能名去重（先发现者赢）。约定目录与 av 契约 sources 共用。
fn load_bounded_skill_dir(
    skills_dir: &Path,
    containment_root: &Path,
    seen_paths: &mut HashSet<PathBuf>,
    seen_names: &mut HashSet<String>,
    skills: &mut Vec<SkillMeta>,
) {
    let Ok(canonical_root) = fs::canonicalize(containment_root) else {
        return;
    };
    let Ok(canonical_skills_dir) = fs::canonicalize(skills_dir) else {
        return;
    };
    if !canonical_skills_dir.starts_with(&canonical_root) {
        return;
    }

    let mut files = Vec::new();
    let mut visited_dirs = HashSet::new();
    collect_skill_files(
        &canonical_skills_dir,
        &canonical_root,
        &mut visited_dirs,
        &mut files,
    );
    files.sort();

    for path in files {
        let Ok(canonical_path) = fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_path.starts_with(&canonical_root)
            || !seen_paths.insert(canonical_path.clone())
        {
            continue;
        }
        let Some(skill) = parse_skill_metadata(&canonical_path) else {
            continue;
        };
        if seen_names.insert(skill.name.clone()) {
            skills.push(skill);
        }
    }
}

fn collect_skill_files(
    directory: &Path,
    containment_root: &Path,
    visited_dirs: &mut HashSet<PathBuf>,
    files: &mut Vec<PathBuf>,
) {
    let Ok(directory) = fs::canonicalize(directory) else {
        return;
    };
    if !directory.starts_with(containment_root) || !visited_dirs.insert(directory.clone()) {
        return;
    }

    let declared_skill = directory.join("SKILL.md");
    if declared_skill.exists() {
        if let Ok(path) = fs::canonicalize(&declared_skill)
            && path.starts_with(containment_root)
            && path.is_file()
        {
            files.push(path);
        }
        return;
    }

    let mut entries = fs::read_dir(&directory)
        .into_iter()
        .flatten()
        .flatten()
        .map(|entry| entry.path())
        .collect::<Vec<_>>();
    entries.sort();
    for entry in entries {
        let Some(name) = entry.file_name().and_then(|name| name.to_str()) else {
            continue;
        };
        if name.starts_with('.') || name == "node_modules" {
            continue;
        }
        let Ok(path) = fs::canonicalize(&entry) else {
            continue;
        };
        if !path.starts_with(containment_root) || !path.is_dir() {
            continue;
        }
        collect_skill_files(&path, containment_root, visited_dirs, files);
    }
}

fn parse_skill_metadata(path: &Path) -> Option<SkillMeta> {
    let content = fs::read_to_string(path).ok()?;
    let (frontmatter, _) = parse_frontmatter(&content);
    let parent_name = path.parent()?.file_name()?.to_str()?.to_string();
    let name = frontmatter
        .iter()
        .find(|(key, _)| key == "name")
        .map(|(_, value)| value.clone())
        .filter(|value| !value.is_empty())
        .unwrap_or(parent_name);
    let description = frontmatter
        .iter()
        .find(|(key, _)| key == "description")
        .map(|(_, value)| value.clone())
        .filter(|value| !value.trim().is_empty())?;
    if !valid_skill_name(&name) || description.len() > 1024 {
        return None;
    }
    let disable_model_invocation = frontmatter
        .iter()
        .any(|(key, value)| key == "disable-model-invocation" && value == "true");
    Some(SkillMeta {
        name,
        description: Some(description),
        disable_model_invocation,
        path: path.to_path_buf(),
    })
}

/// 技能名形状：小写字母、数字、`-`，≤64 字符，不以 `-` 开头/结尾、无 `--`。
pub fn valid_skill_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 64
        && name
            .chars()
            .all(|ch| ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-')
        && !name.starts_with('-')
        && !name.ends_with('-')
        && !name.contains("--")
}

/// 统一技能名错误文案；调用点只决定是否追加上下文，不再各自拼规则说明。
///
/// 上层命令（Tauri/Web）直接透传这条英文错误；CLI 若需要本地化，应在展示层
/// 翻译，不能在下层维护多套规则文案。
pub fn validate_skill_name(name: &str) -> Result<(), String> {
    if valid_skill_name(name) {
        Ok(())
    } else {
        Err(format!(
            "Invalid skill name {name:?}: expected lowercase ASCII letters, digits or '-', at most 64 characters, no leading/trailing '-' and no '--'"
        ))
    }
}

/// 解析 frontmatter：开头 `---` 块内的顶层 `key: value` 行。
/// 返回 (键值对, 正文)。不引入 YAML 依赖 —— pi 的技能 frontmatter
/// 实际只用平铺的字符串字段；缩进行的嵌套块（`metadata:`、折叠体、
/// 列表项）不算顶层字段，原样略过。
pub fn parse_frontmatter(content: &str) -> (Vec<(String, String)>, String) {
    let normalized = content.replace("\r\n", "\n").replace('\r', "\n");
    if !normalized.starts_with("---") {
        return (Vec::new(), normalized.trim().to_string());
    }
    let Some(end) = normalized[3..].find("\n---").map(|i| i + 3) else {
        return (Vec::new(), normalized.trim().to_string());
    };
    let yaml = &normalized[3..end];
    let body = normalized[end + 4..].trim().to_string();
    let mut pairs = Vec::new();
    for line in yaml.lines().skip(1) {
        if line.starts_with(' ') || line.starts_with('\t') {
            continue;
        }
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        if let Some((key, value)) = line.split_once(':') {
            let value = value.trim().trim_matches('"').trim_matches('\'');
            pairs.push((key.trim().to_string(), value.to_string()));
        }
    }
    (pairs, body)
}

/// 按声明的 sources 扫描技能（av 契约 `[resources.skills].sources`）。
///
/// 每个 source 独立做包含检查（canonical 路径必须落在 containment_root 内），
/// 跨源按 canonical 路径与技能名去重（先发现者赢，与约定目录加载一致）。
pub fn load_skill_sources(sources: &[PathBuf], containment_root: &Path) -> Vec<SkillMeta> {
    let mut skills = Vec::new();
    let mut seen_paths = HashSet::new();
    let mut seen_names = HashSet::new();
    for source in sources {
        load_bounded_skill_dir(
            source,
            containment_root,
            &mut seen_paths,
            &mut seen_names,
            &mut skills,
        );
    }
    skills
}

/// 读取单个技能目录（`<dir>/SKILL.md`）的元信息；不可解析时返回 `None`。
/// 与目录扫描同一套 frontmatter 规则（名称/描述/长度校验）。
pub fn read_skill_meta(dir: &Path) -> Option<SkillMeta> {
    let canonical = fs::canonicalize(dir.join("SKILL.md")).ok()?;
    if !canonical.is_file() {
        return None;
    }
    parse_skill_metadata(&canonical)
}

/// only / exclude 按技能名 glob 过滤（exclude 优先；`only` 缺席 = 全部保留）。
///
/// 模式非法即 fail-closed 报错 —— 宁可拒绝不可放行。
pub fn filter_skills_by_name(
    skills: Vec<SkillMeta>,
    only: Option<&[String]>,
    exclude: Option<&[String]>,
) -> Result<Vec<SkillMeta>, String> {
    let exclude_patterns = compile_name_patterns(exclude)?;
    let only_patterns = compile_name_patterns(only)?;
    Ok(skills
        .into_iter()
        .filter(|skill| {
            name_filter_reason(&skill.name, &exclude_patterns, &only_patterns).is_none()
        })
        .collect())
}

/// 名称被 only / exclude 过滤的原因；未被过滤返回 `None`。
///
/// 与 [`filter_skills_by_name`] 共用同一套 glob 判定 —— 宿主用它向用户解释
/// 「技能声明了但不会注入」，避免在别处重写一遍匹配规则。
pub fn skill_name_filter_reason(
    name: &str,
    only: Option<&[String]>,
    exclude: Option<&[String]>,
) -> Result<Option<String>, String> {
    let exclude_patterns = compile_name_patterns(exclude)?;
    let only_patterns = compile_name_patterns(only)?;
    Ok(name_filter_reason(name, &exclude_patterns, &only_patterns))
}

fn compile_name_patterns(patterns: Option<&[String]>) -> Result<Vec<glob::Pattern>, String> {
    patterns
        .unwrap_or(&[])
        .iter()
        .map(|pattern| {
            glob::Pattern::new(pattern).map_err(|e| format!("技能过滤模式 {pattern:?} 无效：{e}"))
        })
        .collect()
}

fn name_filter_reason(
    name: &str,
    exclude_patterns: &[glob::Pattern],
    only_patterns: &[glob::Pattern],
) -> Option<String> {
    if let Some(pattern) = exclude_patterns
        .iter()
        .find(|pattern| pattern.matches(name))
    {
        return Some(format!("命中 exclude 模式 {:?}", pattern.as_str()));
    }
    if !only_patterns.is_empty() && !only_patterns.iter().any(|pattern| pattern.matches(name)) {
        let patterns = only_patterns
            .iter()
            .map(|pattern| pattern.as_str())
            .collect::<Vec<_>>()
            .join("、");
        return Some(format!("不在 only 模式内（{patterns}）"));
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;

    fn make_skill(dir: &Path, name: &str, content: &str) {
        let d = dir.join(name);
        fs::create_dir_all(&d).unwrap();
        fs::write(d.join("SKILL.md"), content).unwrap();
    }

    #[test]
    fn frontmatter_parsing() {
        let (fm, body) = parse_frontmatter(
            "---\nname: git-safety\ndescription: \"安全用 git\"\n---\n\n# 正文\n",
        );
        assert_eq!(fm.len(), 2);
        assert_eq!(fm[0], ("name".into(), "git-safety".into()));
        assert_eq!(fm[1], ("description".into(), "安全用 git".into()));
        assert!(body.starts_with("# 正文"));
        // 无 frontmatter
        let (fm, body) = parse_frontmatter("# 普通文档\n");
        assert!(fm.is_empty());
        assert_eq!(body, "# 普通文档");
        // 未闭合
        let (fm, _) = parse_frontmatter("---\nname: x\n");
        assert!(fm.is_empty());
        // 缩进行的嵌套块与列表项不拍平成顶层字段
        let (fm, _) = parse_frontmatter(
            "---\nname: x\ndescription: d\nmetadata:\n  version: 1.0\n  author: me\ntags:\n  - a\n---\n",
        );
        assert_eq!(
            fm,
            vec![
                ("name".to_string(), "x".to_string()),
                ("description".to_string(), "d".to_string()),
                ("metadata".to_string(), String::new()),
                ("tags".to_string(), String::new()),
            ]
        );
    }

    #[test]
    fn skill_name_shape() {
        assert!(valid_skill_name("pdf"));
        assert!(valid_skill_name("git-safety-2"));
        assert!(!valid_skill_name(""));
        assert!(!valid_skill_name("PDF"));
        assert!(!valid_skill_name("-x"));
        assert!(!valid_skill_name("x-"));
        assert!(!valid_skill_name("a--b"));
        assert!(!valid_skill_name(&"a".repeat(65)));
    }

    #[test]
    fn loads_sources_in_order_and_falls_back_to_nested_discovery() {
        let root = pipi_test_support::temp_dir("av-skills");
        let agent = root.join("agent");
        let global = agent.join("skills");
        let workspace = root.join("workspace");
        let project = workspace.join(".pi/skills/team/nested");
        fs::create_dir_all(&global).unwrap();
        fs::create_dir_all(&project).unwrap();
        make_skill(
            &global,
            "global",
            "---\nname: global\ndescription: global skill\n---\nbody",
        );
        fs::write(
            project.join("SKILL.md"),
            "---\nname: nested\ndescription: nested project skill\n---\nbody",
        )
        .unwrap();

        let skills = load_skill_sources(&[global.clone(), workspace.join(".pi/skills")], &root);

        assert_eq!(
            skills
                .iter()
                .map(|skill| skill.name.as_str())
                .collect::<Vec<_>>(),
            vec!["global", "nested"]
        );
        assert!(skills[1].path.ends_with("SKILL.md"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn declared_skill_directory_stops_nested_discovery() {
        let root = pipi_test_support::temp_dir("av-skills");
        let workspace = root.join("workspace");
        let skill = workspace.join(".pi/skills/root-skill");
        let nested = skill.join("nested");
        fs::create_dir_all(&nested).unwrap();
        fs::write(
            skill.join("SKILL.md"),
            "---\nname: root-skill\ndescription: root skill\n---\nbody",
        )
        .unwrap();
        fs::write(
            nested.join("SKILL.md"),
            "---\nname: nested-skill\ndescription: nested skill\n---\nbody",
        )
        .unwrap();

        let skills = load_skill_sources(&[workspace.join(".pi/skills")], &workspace);

        assert_eq!(
            skills
                .iter()
                .map(|skill| skill.name.as_str())
                .collect::<Vec<_>>(),
            vec!["root-skill"]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn parses_disable_model_invocation_metadata() {
        let root = pipi_test_support::temp_dir("av-skills");
        let workspace = root.join("workspace");
        let project = workspace.join(".pi/skills");
        fs::create_dir_all(&project).unwrap();
        make_skill(
            &project,
            "disabled",
            "---\nname: disabled\ndescription: explicit only\ndisable-model-invocation: true\n---\nbody",
        );

        let skills = load_skill_sources(std::slice::from_ref(&project), &workspace);

        assert_eq!(skills.len(), 1);
        assert!(skills[0].disable_model_invocation);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn earlier_source_wins_over_later_duplicate_name() {
        let root = pipi_test_support::temp_dir("av-skills");
        let agent = root.join("agent");
        let global = agent.join("skills");
        let workspace = root.join("workspace");
        let project = workspace.join(".pi/skills");
        fs::create_dir_all(&global).unwrap();
        fs::create_dir_all(&project).unwrap();
        make_skill(
            &global,
            "global-shared",
            "---\nname: shared\ndescription: global\n---\nbody",
        );
        make_skill(
            &project,
            "project-shared",
            "---\nname: shared\ndescription: project\n---\nbody",
        );

        let skills = load_skill_sources(&[global.clone(), project.clone()], &root);

        assert_eq!(skills.len(), 1);
        assert_eq!(skills[0].description.as_deref(), Some("global"));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn invalid_skill_metadata_is_omitted() {
        let root = pipi_test_support::temp_dir("av-skills");
        let workspace = root.join("workspace");
        let project = workspace.join(".pi/skills");
        fs::create_dir_all(&project).unwrap();
        make_skill(
            &project,
            "missing-description",
            "---\nname: missing-description\n---\nbody",
        );
        make_skill(
            &project,
            "invalid-name",
            "---\nname: Invalid_Name\ndescription: invalid\n---\nbody",
        );
        make_skill(
            &project,
            "valid-name",
            "---\nname: valid-name\ndescription: valid\n---\nbody",
        );

        let skills = load_skill_sources(std::slice::from_ref(&project), &workspace);

        assert_eq!(
            skills
                .iter()
                .map(|skill| skill.name.as_str())
                .collect::<Vec<_>>(),
            vec!["valid-name"]
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(any(unix, windows))]
    #[test]
    fn rejects_skill_roots_outside_containment_root() {
        let root = pipi_test_support::temp_dir("av-skills");
        let agent = root.join("agent");
        let external = root.join("external");
        fs::create_dir_all(&agent).unwrap();
        fs::create_dir_all(&external).unwrap();
        make_skill(
            &external,
            "outside",
            "---\nname: outside\ndescription: outside\n---\nbody",
        );

        #[cfg(unix)]
        std::os::unix::fs::symlink(&external, agent.join("skills")).unwrap();
        #[cfg(windows)]
        std::os::windows::fs::symlink_dir(&external, agent.join("skills")).unwrap();

        let skills = load_skill_sources(&[agent.join("skills")], &agent);

        assert!(skills.is_empty());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn load_skill_sources_scans_with_dedupe() {
        let root = pipi_test_support::temp_dir("av-skills");
        let a = root.join("pack-a");
        let b = root.join("pack-b");
        make_skill(
            &a,
            "alpha",
            "---\nname: alpha\ndescription: from a\n---\nbody",
        );
        make_skill(
            &b,
            "beta",
            "---\nname: beta\ndescription: from b\n---\nbody",
        );
        make_skill(
            &b,
            "alpha-dup",
            "---\nname: alpha\ndescription: dup\n---\nbody",
        );

        let skills = load_skill_sources(&[a.clone(), b.clone()], &root);
        assert_eq!(skills.len(), 2, "同名技能先发现者赢：{:?}", skills);
        assert_eq!(skills[0].name, "alpha");
        assert_eq!(skills[0].description.as_deref(), Some("from a"));

        // source 逃逸包含根：拒绝加载
        let outside = pipi_test_support::temp_dir("av-skills");
        make_skill(
            &outside,
            "escaped",
            "---\nname: escaped\ndescription: x\n---\nbody",
        );
        let skills = load_skill_sources(std::slice::from_ref(&outside), &root);
        assert!(skills.is_empty());
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(outside);
    }

    #[test]
    fn filter_skills_only_and_exclude() {
        let make = |name: &str| SkillMeta {
            name: name.to_string(),
            description: None,
            disable_model_invocation: false,
            path: PathBuf::from(format!("/x/{name}/SKILL.md")),
        };
        let skills = vec![
            make("git-safety"),
            make("review-pr"),
            make("experimental-x"),
        ];

        // exclude 优先
        let filtered =
            filter_skills_by_name(skills.clone(), None, Some(&["experimental-*".into()])).unwrap();
        assert_eq!(
            filtered.iter().map(|s| s.name.as_str()).collect::<Vec<_>>(),
            vec!["git-safety", "review-pr"]
        );
        // only 白名单
        let filtered =
            filter_skills_by_name(skills.clone(), Some(&["git-*".into()]), None).unwrap();
        assert_eq!(filtered.len(), 1);
        assert_eq!(filtered[0].name, "git-safety");
        // 同时命中：exclude 赢
        let filtered = filter_skills_by_name(
            skills,
            Some(&["git-*".into()]),
            Some(&["git-safety".into()]),
        )
        .unwrap();
        assert!(filtered.is_empty());
        // 模式非法 fail-closed
        assert!(filter_skills_by_name(vec![], None, Some(&["[".into()])).is_err());
    }

    #[test]
    fn filter_reason_explains_why_a_name_is_dropped() {
        // 未被过滤
        assert_eq!(skill_name_filter_reason("pdf", None, None).unwrap(), None);
        assert_eq!(
            skill_name_filter_reason("git-safety", Some(&["git-*".into()]), None).unwrap(),
            None
        );
        // exclude 命中
        let reason =
            skill_name_filter_reason("experimental-x", None, Some(&["experimental-*".into()]))
                .unwrap()
                .unwrap();
        assert!(
            reason.contains("exclude") && reason.contains("experimental-*"),
            "{reason}"
        );
        // 不在 only 内
        let reason = skill_name_filter_reason("pdf", Some(&["git-*".into()]), None)
            .unwrap()
            .unwrap();
        assert!(
            reason.contains("only") && reason.contains("git-*"),
            "{reason}"
        );
        // exclude 优先于 only
        let reason = skill_name_filter_reason(
            "git-safety",
            Some(&["git-*".into()]),
            Some(&["git-safety".into()]),
        )
        .unwrap()
        .unwrap();
        assert!(reason.contains("exclude"), "{reason}");
        // 模式非法的口径与 filter_skills_by_name 一致
        assert!(skill_name_filter_reason("pdf", None, Some(&["[".into()])).is_err());
    }
}
