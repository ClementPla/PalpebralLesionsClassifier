use std::path::PathBuf;
use tauri::path::BaseDirectory;
use tauri::AppHandle;
use tauri::Manager;

pub const MODEL_IMAGE: &str = "palpebral_image.onnx";
pub const MODEL_VIDEO: &str = "palpebral_video.onnx";
pub const MODEL_MULTIMODAL: &str = "palpebral_multimodal.onnx";

/// All model identifiers the app knows about.
pub const ALL_MODELS: &[&str] = &[MODEL_IMAGE, MODEL_VIDEO, MODEL_MULTIMODAL];

/// Resolve the directory where models are stored.
fn models_dir(handle: &AppHandle) -> Result<PathBuf, String> {
    handle
        .path()
        .resolve("models", BaseDirectory::AppLocalData)
        .map_err(|e| format!("failed to resolve model directory: {e}"))
}

/// Resolve the full path for a specific model file.
pub fn model_path(handle: &AppHandle, filename: &str) -> Result<PathBuf, String> {
    Ok(models_dir(handle)?.join(filename))
}
