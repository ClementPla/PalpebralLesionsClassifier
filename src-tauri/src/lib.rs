use tauri_plugin_fs::FsExt;
pub mod dl;
pub mod utils;

#[tauri::command]
async fn allow_dropped_path(app: tauri::AppHandle, path: std::path::PathBuf) -> Result<(), String> {
    // Instead of just the file, allow the directory and all its contents (*)
    if let Some(parent) = path.parent() {
        app.fs_scope()
            .allow_directory(parent, true) // 'true' means recursive
            .map_err(|e| e.to_string())?;

        // Log this to your terminal to verify the path is what you think it is
        println!("Scope allowed for: {:?}", parent);
    }
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            allow_dropped_path,
            utils::get_safe_image,
            utils::transcode_to_mp4,
            dl::model_manager::check_models_exist,
            dl::model_manager::download_model,
            dl::model_manager::delete_model,
            dl::inference::run_image_inference,
            dl::inference::run_video_inference,
            dl::inference::run_multimodal_inference,
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
