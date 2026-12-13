//! OpenCode 结构化会话模型目录查询（控制 `session.rs` 行数 ≤ 500）。

use std::path::Path;

use crate::agent::opencode_config;
use crate::types::agent_session_stream::AgentModel;

pub fn list_models_in_home(
    home_dir: &Path,
    binary: &str,
    current_model: Option<&str>,
) -> Vec<AgentModel> {
    let mut models = opencode_config::list_opencode_models(home_dir, binary, false);
    if let Some(active) = current_model.map(str::trim).filter(|m| !m.is_empty()) {
        if models.iter().any(|model| model.model_id == active) {
            for model in &mut models {
                model.is_default = Some(model.model_id == active);
            }
        }
    }
    models
}

pub fn list_models_for_session(binary: &str, current_model: Option<&str>) -> Vec<AgentModel> {
    let Some(home_dir) = std::env::var_os("HOME").map(std::path::PathBuf::from) else {
        return Vec::new();
    };
    list_models_in_home(&home_dir, binary, current_model)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::agent::agent_event_broadcaster::AgentEventBroadcaster;
    use crate::agent::opencode_streaming::session::{OpenCodeSessionConfig, OpenCodeSessionHandle};
    use crate::agent::provider_spawn::ProviderSpawnOverrides;
    use crate::agent::session_handle::AgentSessionHandle;
    use std::fs;
    use std::time::{Duration, Instant};
    use tempfile::tempdir;

    #[test]
    fn opencode_session_lists_local_models_and_marks_active_model() {
        let dir = tempdir().unwrap();
        let config_dir = dir.path().join(".config").join("opencode");
        fs::create_dir_all(&config_dir).unwrap();
        fs::write(
            config_dir.join("opencode.json"),
            r#"{"model":"opencode/glm-5-free"}"#,
        )
        .unwrap();

        let models = list_models_in_home(dir.path(), "opencode", Some("opencode/glm-5-free"));
        assert_eq!(models.len(), 1);
        assert_eq!(models[0].model_id, "opencode/glm-5-free");
        assert_eq!(models[0].is_default, Some(true));
    }

    #[test]
    fn opencode_session_set_model_uses_new_model_flag_on_next_send_message() {
        let dir = tempdir().unwrap();
        let args_log = dir.path().join("args.log");
        let script = dir.path().join("fake-opencode.sh");
        fs::write(
            &script,
            format!(
                "#!/usr/bin/env bash\nprintf '%s\\n' \"$*\" >> \"{}\"\n",
                args_log.display()
            ),
        )
        .unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = fs::metadata(&script).unwrap().permissions();
            perms.set_mode(0o755);
            fs::set_permissions(&script, perms).unwrap();
        }

        let handle = OpenCodeSessionHandle::start(OpenCodeSessionConfig {
            project_id: 1,
            session_id: 2,
            binary: script.to_string_lossy().into_owned(),
            cwd: dir.path().to_string_lossy().into_owned(),
            model: Some("opencode/glm-5-free".into()),
            dangerous: false,
            mode_id: None,
            broadcaster: AgentEventBroadcaster::new(),
            resume_session_id: None,
            spawn_overrides: ProviderSpawnOverrides::default(),
        })
        .expect("start");
        let as_trait: &dyn AgentSessionHandle = &handle;
        as_trait
            .set_model("anthropic/claude-opus-4".into())
            .expect("set_model");
        as_trait
            .send_message("hello".into(), Vec::new())
            .expect("send_message");

        let deadline = Instant::now() + Duration::from_secs(15);
        let logged = loop {
            let content = fs::read_to_string(&args_log).unwrap_or_default();
            if content.contains("hello") {
                break content;
            }
            assert!(
                Instant::now() < deadline,
                "mock opencode did not record args"
            );
            std::thread::sleep(Duration::from_millis(20));
        };
        assert!(logged.contains("-m anthropic/claude-opus-4"));
        handle.shutdown();
    }
}
