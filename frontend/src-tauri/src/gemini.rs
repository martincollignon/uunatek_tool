use serde::Serialize;

#[derive(Debug, Serialize)]
pub struct GeminiStatus {
    pub configured: bool,
    pub message: String,
}

/// Resolve API key: check compile-time bundled env first, then runtime env.
fn resolve_api_key() -> Option<String> {
    const BUNDLED_KEY: Option<&str> = option_env!("GEMINI_API_KEY");
    if let Some(key) = BUNDLED_KEY {
        let trimmed = key.trim();
        if !trimmed.is_empty() && trimmed != "your_api_key_here" {
            return Some(trimmed.to_string());
        }
    }

    std::env::var("GEMINI_API_KEY").ok().and_then(|key| {
        let trimmed = key.trim();
        if !trimmed.is_empty() && trimmed != "your_api_key_here" {
            Some(trimmed.to_string())
        } else {
            None
        }
    })
}

/// Return the compile-time bundled or runtime-environment Gemini API key, if set.
#[tauri::command]
pub fn get_bundled_gemini_api_key() -> Option<String> {
    resolve_api_key()
}

/// Check if a bundled or environment Gemini API key is configured.
#[tauri::command]
pub fn gemini_check_status() -> GeminiStatus {
    match resolve_api_key() {
        Some(_) => GeminiStatus {
            configured: true,
            message: "Gemini API key is configured".to_string(),
        },
        None => GeminiStatus {
            configured: false,
            message: "Gemini API key not configured. Configure it in Settings.".to_string(),
        },
    }
}
