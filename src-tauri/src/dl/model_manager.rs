use crate::dl::model_path::{model_path, ALL_MODELS};
use futures_util::StreamExt;
use tauri::{AppHandle, Emitter};
use tokio::io::AsyncWriteExt;

#[derive(Clone, serde::Serialize)]
pub struct DownloadProgress {
    pub model: String,
    pub downloaded: u64,
    pub total: Option<u64>,
    pub fraction: f64,
    pub status: String,
}

/// Check which models are already downloaded.
/// Returns a map of model filename → exists.
#[tauri::command]
pub async fn check_models_exist(
    handle: AppHandle,
) -> Result<std::collections::HashMap<String, bool>, String> {
    let mut result = std::collections::HashMap::new();
    for &name in ALL_MODELS {
        let path = model_path(&handle, name)?;
        result.insert(name.to_string(), path.exists());
    }
    Ok(result)
}

/// Download a single model from a URL.
/// Emits `model-download-progress` events with the model name.
#[tauri::command]
pub async fn download_model(
    handle: AppHandle,
    url: String,
    model_name: String,
) -> Result<(), String> {
    // Validate model name
    if !ALL_MODELS.contains(&model_name.as_str()) {
        return Err(format!("Unknown model: {model_name}"));
    }

    let dest = model_path(&handle, &model_name)?;

    if let Some(parent) = dest.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("Failed to create model directory: {e}"))?;
    }

    let tmp = dest.with_extension("onnx.downloading");

    emit_progress(&handle, &model_name, 0, None, "Connecting…");

    let response = reqwest::get(&url)
        .await
        .map_err(|e| format!("Download failed: {e}"))?;

    if !response.status().is_success() {
        return Err(format!("HTTP error: {}", response.status()));
    }

    let total = response.content_length();
    emit_progress(&handle, &model_name, 0, total, "Downloading…");

    let mut file = tokio::fs::File::create(&tmp)
        .await
        .map_err(|e| format!("Failed to create file: {e}"))?;

    let mut stream = response.bytes_stream();
    let mut downloaded: u64 = 0;

    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| format!("Stream error: {e}"))?;
        file.write_all(&chunk)
            .await
            .map_err(|e| format!("Write error: {e}"))?;
        downloaded += chunk.len() as u64;
        emit_progress(&handle, &model_name, downloaded, total, "Downloading…");
    }

    file.flush()
        .await
        .map_err(|e| format!("Flush error: {e}"))?;
    drop(file);

    tokio::fs::rename(&tmp, &dest)
        .await
        .map_err(|e| format!("Failed to finalize download: {e}"))?;

    emit_progress(&handle, &model_name, downloaded, total, "Complete");
    Ok(())
}

/// Delete a specific cached model.
#[tauri::command]
pub async fn delete_model(handle: AppHandle, model_name: String) -> Result<(), String> {
    let path = model_path(&handle, &model_name)?;
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("Failed to delete model: {e}"))?;
    }
    Ok(())
}

fn emit_progress(
    handle: &AppHandle,
    model: &str,
    downloaded: u64,
    total: Option<u64>,
    status: &str,
) {
    let fraction = match total {
        Some(t) if t > 0 => downloaded as f64 / t as f64,
        _ => 0.0,
    };
    let _ = handle.emit(
        "model-download-progress",
        DownloadProgress {
            model: model.to_string(),
            downloaded,
            total,
            fraction,
            status: status.to_string(),
        },
    );
}
