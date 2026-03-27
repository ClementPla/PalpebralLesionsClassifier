use base64::{engine::general_purpose, Engine as _};
use image::DynamicImage;
use std::io::Cursor;

#[tauri::command]
pub async fn get_safe_image(path: String) -> Result<String, String> {
    // 1. Read the file bytes directly from the disk
    // Rust has full permission to do this, even if the browser doesn't.
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;

    let ext = std::path::Path::new(&path)
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_lowercase();

    if ext == "tiff" || ext == "tif" {
        // 2. Handle TIFF conversion (Browsers can't show TIFFs anyway)
        let img = image::load_from_memory(&bytes).map_err(|e| e.to_string())?;
        let mut buffer = Vec::new();
        img.write_to(&mut Cursor::new(&mut buffer), image::ImageFormat::Png)
            .map_err(|e| e.to_string())?;

        let b64 = general_purpose::STANDARD.encode(buffer);
        Ok(format!("data:image/png;base64,{}", b64))
    } else {
        // 3. For JPEG/PNG, just Base64 encode the bytes
        let b64 = general_purpose::STANDARD.encode(bytes);
        let mime = match ext.as_str() {
            "jpg" | "jpeg" => "image/jpeg",
            "png" => "image/png",
            "bmp" => "image/bmp",
            _ => "image/jpeg", // fallback
        };
        Ok(format!("data:{};base64,{}", mime, b64))
    }
}

use std::process::Command;

#[tauri::command]
pub async fn transcode_to_mp4(input_path: String) -> Result<String, String> {
    let output_path = input_path.replace(".avi", "_temp.mp4");

    // Call system ffmpeg to convert
    let status = Command::new("ffmpeg")
        .args([
            "-i",
            &input_path,
            "-c:v",
            "libx264",
            "-preset",
            "fast",
            "-y", // overwrite
            &output_path,
        ])
        .status()
        .map_err(|e| e.to_string())?;

    if status.success() {
        Ok(output_path)
    } else {
        Err("Conversion failed".into())
    }
}
