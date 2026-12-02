//! 存储生命周期黑盒回归：创建 → 读取 → 冲突 → 启停 → 运行记录 → 删除。

use pipi_automation::{AutomationListEntry, AutomationStore, definition_revision, new_run_id};
use pipi_protocol::automation::{
    AUTOMATION_VERSION, AutomationDefinition, AutomationRun, AutomationRunStatus,
    AutomationRunStep, AutomationRunTrigger, AutomationStep, AutomationStepStatus,
    AutomationTrigger, MAX_RUNS_PER_AUTOMATION, NotifyOn, StepKind,
};

fn agent_step(id: &str) -> AutomationStep {
    AutomationStep {
        id: id.into(),
        kind: StepKind::Agent,
        name: format!("步骤 {id}"),
        prompt: Some(format!("处理 {id}")),
        command: None,
        timeout_seconds: 600,
        continue_on_error: false,
        max_subagents: None,
    }
}

fn definition(name: &str) -> AutomationDefinition {
    AutomationDefinition {
        version: AUTOMATION_VERSION,
        id: "daily-deps".into(),
        name: name.into(),
        enabled: true,
        trigger: AutomationTrigger::manual(),
        steps: vec![agent_step("review")],
        notify_on: NotifyOn::Failure,
    }
}

fn run(automation_id: &str, id: &str, started_at_ms: u64) -> AutomationRun {
    AutomationRun {
        id: id.into(),
        automation_id: automation_id.into(),
        trigger: AutomationRunTrigger::Manual,
        status: AutomationRunStatus::Succeeded,
        started_at_ms,
        finished_at_ms: Some(started_at_ms + 1_000),
        duration_ms: Some(1_000),
        session_id: Some("session-1".into()),
        steps: vec![AutomationRunStep {
            id: "review".into(),
            kind: StepKind::Agent,
            name: "审查".into(),
            status: AutomationStepStatus::Succeeded,
            started_at_ms: Some(started_at_ms),
            duration_ms: Some(1_000),
            output: Some("ok".into()),
            progress: None,
            error: None,
        }],
        error: None,
    }
}

#[test]
fn definition_and_run_lifecycle() {
    let root = pipi_test_support::temp_dir("pipi-automation-store");
    let store = AutomationStore::new(root.join("agents/Q/automations"));
    assert!(store.list().unwrap().is_empty());

    let first = definition("每日依赖体检");
    let revision = store.save(&first, None).unwrap();
    assert_eq!(revision, definition_revision(&first));

    let (loaded, loaded_revision) = store.read("daily-deps").unwrap();
    assert_eq!(loaded, first);
    assert_eq!(loaded_revision, revision);
    assert!(
        std::fs::read_to_string(store.definition_path("daily-deps").unwrap())
            .unwrap()
            .contains("\"notifyOn\": \"failure\"")
    );

    // 新建时已存在 / 编辑时 revision 不符，都必须拒绝。
    assert!(store.save(&first, None).is_err());
    let mut renamed = first.clone();
    renamed.name = "改名".into();
    let error = store.save(&renamed, Some("sha256:deadbeef")).unwrap_err();
    assert!(error.contains("Revision conflict"));

    let second_revision = store.save(&renamed, Some(&revision)).unwrap();
    let (current, enabled_revision) = store.read("daily-deps").unwrap();
    assert_eq!(current.name, "改名");
    assert_eq!(enabled_revision, second_revision);
    assert!(current.enabled);

    let third_revision = store
        .set_enabled("daily-deps", false, Some(&enabled_revision))
        .unwrap();
    let (current, current_revision) = store.read("daily-deps").unwrap();
    assert!(!current.enabled);
    assert_eq!(current_revision, third_revision);

    // 运行记录：按开始时间倒序，更新同一条记录不新增。
    store
        .write_run(
            "daily-deps",
            &run("daily-deps", "1700000000000-00000001", 100),
        )
        .unwrap();
    store
        .write_run(
            "daily-deps",
            &run("daily-deps", "1700000000000-00000003", 300),
        )
        .unwrap();
    store
        .write_run(
            "daily-deps",
            &run("daily-deps", "1700000000000-00000002", 200),
        )
        .unwrap();
    let runs = store.list_runs("daily-deps", 10).unwrap();
    assert_eq!(
        runs.iter().map(|run| run.started_at_ms).collect::<Vec<_>>(),
        vec![300, 200, 100]
    );
    let single = store
        .read_run("daily-deps", "1700000000000-00000002")
        .unwrap();
    assert_eq!(single.started_at_ms, 200);
    assert_eq!(
        store
            .latest_run("daily-deps")
            .unwrap()
            .unwrap()
            .started_at_ms,
        300
    );

    let entries = store.list().unwrap();
    assert_eq!(entries.len(), 1);
    match &entries[0] {
        AutomationListEntry::Valid(summary) => {
            assert_eq!(summary.definition.name, "改名");
            assert_eq!(summary.revision, third_revision);
        }
        AutomationListEntry::Invalid { error, .. } => panic!("unexpected invalid: {error}"),
    }

    store.delete("daily-deps").unwrap();
    assert!(store.list().unwrap().is_empty());
    assert!(store.read("daily-deps").is_err());
    // 删除是幂等的。
    store.delete("daily-deps").unwrap();

    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn corrupt_definition_is_listed_as_invalid_instead_of_hiding_the_rest() {
    let root = pipi_test_support::temp_dir("pipi-automation-invalid");
    let store = AutomationStore::new(root.join("automations"));
    store.save(&definition("好的"), None).unwrap();

    let broken = store.root().join("broken");
    std::fs::create_dir_all(&broken).unwrap();
    std::fs::write(
        broken.join("automation.json"),
        r#"{"version":1,"id":"broken","name":"坏","trigger":{"kind":"manual"},"steps":[],"future":true}"#,
    )
    .unwrap();

    let entries = store.list().unwrap();
    assert_eq!(entries.len(), 2);
    assert!(entries.iter().any(|entry| {
        matches!(entry, AutomationListEntry::Invalid { id, .. } if id == "broken")
    }));
    assert!(entries.iter().any(|entry| {
        matches!(entry, AutomationListEntry::Valid(summary) if summary.definition.id == "daily-deps")
    }));

    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn run_history_is_capped_at_the_retention_limit() {
    let root = pipi_test_support::temp_dir("pipi-automation-retention");
    let store = AutomationStore::new(root.join("automations"));
    store.save(&definition("保留策略"), None).unwrap();

    for index in 0..(MAX_RUNS_PER_AUTOMATION + 5) {
        let id = format!("17000000{:05}-{:08x}", index, index);
        store
            .write_run("daily-deps", &run("daily-deps", &id, 1_000 + index as u64))
            .unwrap();
    }
    let runs = store
        .list_runs("daily-deps", MAX_RUNS_PER_AUTOMATION + 10)
        .unwrap();
    assert_eq!(runs.len(), MAX_RUNS_PER_AUTOMATION);
    // 保留的是最新的那批。
    assert_eq!(
        runs[0].started_at_ms,
        1_000 + (MAX_RUNS_PER_AUTOMATION + 4) as u64
    );
    assert_eq!(runs.last().unwrap().started_at_ms, 1_005);

    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn oversized_definition_and_run_are_rejected() {
    let root = pipi_test_support::temp_dir("pipi-automation-limits");
    let store = AutomationStore::new(root.join("automations"));

    let mut huge = definition("超限");
    let prompt = "x".repeat(32 * 1024);
    huge.steps = (0..3)
        .map(|index| AutomationStep {
            id: format!("s{index}"),
            kind: StepKind::Agent,
            name: format!("s{index}"),
            prompt: Some(prompt.clone()),
            command: None,
            timeout_seconds: 600,
            continue_on_error: false,
            max_subagents: None,
        })
        .collect();
    let error = store.save(&huge, None).unwrap_err();
    assert!(error.contains("65536"), "{error}");

    store.save(&definition("正常"), None).unwrap();
    let mut oversized_run = run("daily-deps", &new_run_id(), 1);
    oversized_run.steps[0].output = Some("x".repeat(1024 * 1024));
    let error = store.write_run("daily-deps", &oversized_run).unwrap_err();
    assert!(error.contains("1048576"), "{error}");

    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn run_records_must_belong_to_their_automation() {
    let root = pipi_test_support::temp_dir("pipi-automation-run-owner");
    let store = AutomationStore::new(root.join("automations"));
    store.save(&definition("归属"), None).unwrap();
    let error = store
        .write_run("daily-deps", &run("other", &new_run_id(), 1))
        .unwrap_err();
    assert!(error.contains("belongs to automation"));

    std::fs::remove_dir_all(&root).ok();
}

#[cfg(unix)]
#[test]
fn symlinked_root_is_rejected() {
    let root = pipi_test_support::temp_dir("pipi-automation-symlink");
    let real = root.join("real");
    std::fs::create_dir_all(&real).unwrap();
    let link = root.join("link");
    std::os::unix::fs::symlink(&real, &link).unwrap();

    let store = AutomationStore::new(&link);
    let error = store.list().unwrap_err();
    assert!(error.contains("symbolic link"), "{error}");
    assert!(store.save(&definition("链接"), None).is_err());

    std::fs::remove_dir_all(&root).ok();
}

#[test]
fn stale_running_runs_are_reconciled_without_touching_live_ones() {
    let root = pipi_test_support::temp_dir("pipi-automation-reconcile");
    let store = AutomationStore::new(root.join("automations"));
    store.save(&definition("崩溃恢复"), None).unwrap();

    let mut orphaned = run("daily-deps", "1700000000001-00000001", 1_000);
    orphaned.status = AutomationRunStatus::Running;
    orphaned.finished_at_ms = None;
    orphaned.duration_ms = None;
    orphaned.steps = vec![
        AutomationRunStep {
            id: "backup".into(),
            kind: StepKind::Shell,
            name: "备份".into(),
            status: AutomationStepStatus::Succeeded,
            started_at_ms: Some(1_000),
            duration_ms: Some(100),
            output: Some("backed up".into()),
            progress: None,
            error: None,
        },
        AutomationRunStep {
            id: "build".into(),
            kind: StepKind::Agent,
            name: "建造".into(),
            status: AutomationStepStatus::Running,
            started_at_ms: Some(1_100),
            duration_ms: None,
            output: None,
            progress: Some("Turn 2".into()),
            error: None,
        },
        AutomationRunStep {
            id: "verify".into(),
            kind: StepKind::Shell,
            name: "验收".into(),
            status: AutomationStepStatus::Pending,
            started_at_ms: None,
            duration_ms: None,
            output: None,
            progress: None,
            error: None,
        },
    ];
    store.write_run("daily-deps", &orphaned).unwrap();

    let mut active = run("daily-deps", "1700000000002-00000002", 2_000);
    active.status = AutomationRunStatus::Running;
    active.finished_at_ms = None;
    active.duration_ms = None;
    active.steps[0].status = AutomationStepStatus::Running;
    store.write_run("daily-deps", &active).unwrap();

    let fixed = store
        .reconcile_stale_runs(|automation, run_id| {
            automation == "daily-deps" && run_id == "1700000000002-00000002"
        })
        .unwrap();
    assert_eq!(fixed, 1);

    let reloaded_orphan = store
        .read_run("daily-deps", "1700000000001-00000001")
        .unwrap();
    assert_eq!(reloaded_orphan.status, AutomationRunStatus::Failed);
    assert!(reloaded_orphan.finished_at_ms.is_some());
    assert!(
        reloaded_orphan
            .error
            .as_deref()
            .is_some_and(|message| message.contains("Interrupted"))
    );
    assert_eq!(
        reloaded_orphan.steps[0].status,
        AutomationStepStatus::Succeeded
    );
    assert_eq!(
        reloaded_orphan.steps[1].status,
        AutomationStepStatus::Cancelled
    );
    assert_eq!(reloaded_orphan.steps[1].progress, None);
    assert_eq!(
        reloaded_orphan.steps[2].status,
        AutomationStepStatus::Skipped
    );

    let reloaded_active = store
        .read_run("daily-deps", "1700000000002-00000002")
        .unwrap();
    assert_eq!(reloaded_active.status, AutomationRunStatus::Running);

    std::fs::remove_dir_all(&root).ok();
}
