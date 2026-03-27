use crate::dl::model_path::{model_path, MODEL_IMAGE, MODEL_MULTIMODAL, MODEL_VIDEO};
use ort::{
    execution_providers::{CPUExecutionProvider, CUDAExecutionProvider},
    session::{builder::GraphOptimizationLevel, Session},
    value::Tensor,
};
use std::sync::{Mutex, OnceLock};
use std::time::Instant;
use tauri::Manager;

const IMAGE_INPUT_SIZE: u32 = 518;
const VIDEO_INPUT_SIZE: u32 = 224;
const VIDEO_NUM_FRAMES: usize = 43;

// ImageNet normalization
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

#[inline(always)]
fn normalize(byte: u8, ch: usize) -> f32 {
    (byte as f32 / 255.0 - MEAN[ch]) / STD[ch]
}

// ── Session cache ─────────────────────────────────────────────────────────────

fn get_session(model_file: &str) -> &'static Mutex<Session> {
    static IMAGE_SESSION: OnceLock<Mutex<Session>> = OnceLock::new();
    static VIDEO_SESSION: OnceLock<Mutex<Session>> = OnceLock::new();
    static MULTI_SESSION: OnceLock<Mutex<Session>> = OnceLock::new();

    let cell = if model_file.contains("image") {
        &IMAGE_SESSION
    } else if model_file.contains("video") {
        &VIDEO_SESSION
    } else {
        &MULTI_SESSION
    };

    cell.get_or_init(|| {
        let t = Instant::now();
        println!("[inference] loading model: {model_file}");
        let session = Session::builder()
            .expect("failed to create session builder")
            .with_optimization_level(GraphOptimizationLevel::Level3)
            .expect("failed to set optimization level")
            .with_intra_threads(4)
            .expect("failed to set intra threads")
            .with_execution_providers([
                CUDAExecutionProvider::default().build(),
                CPUExecutionProvider::default().build(),
            ])
            .expect("failed to register execution providers")
            .commit_from_file(model_file)
            .expect("failed to load ONNX model");
        println!("[inference] model loaded in {:.2?}", t.elapsed());
        Mutex::new(session)
    })
}

// ══════════════════════════════════════════════════════════════════════════════
//  ROI HELPERS
// ══════════════════════════════════════════════════════════════════════════════

/// Parse an optional ROI from `[x, y, w, h]` floats.
/// Returns (x, y, w, h) as u32, clamped to image bounds.
fn parse_roi(roi: &Option<Vec<f64>>, max_w: u32, max_h: u32) -> Option<(u32, u32, u32, u32)> {
    let r = roi.as_ref()?;
    if r.len() < 4 {
        return None;
    }
    let x = (r[0].max(0.0) as u32).min(max_w.saturating_sub(1));
    let y = (r[1].max(0.0) as u32).min(max_h.saturating_sub(1));
    let w = (r[2].max(1.0) as u32).min(max_w - x);
    let h = (r[3].max(1.0) as u32).min(max_h - y);
    Some((x, y, w, h))
}

/// Build the ffmpeg crop filter string for a video ROI.
fn roi_to_crop_filter(roi: &Option<Vec<f64>>) -> Option<String> {
    let r = roi.as_ref()?;
    if r.len() < 4 {
        return None;
    }
    let x = r[0].max(0.0) as u32;
    let y = r[1].max(0.0) as u32;
    let w = r[2].max(1.0) as u32;
    let h = r[3].max(1.0) as u32;
    Some(format!("crop={w}:{h}:{x}:{y}"))
}

// ══════════════════════════════════════════════════════════════════════════════
//  PREPROCESSING
// ══════════════════════════════════════════════════════════════════════════════

/// Load an image, optionally crop to ROI, pad to square, resize, normalize.
fn preprocess_image(image_path: &str, roi: &Option<Vec<f64>>) -> Result<Vec<f32>, String> {
    let img = image::open(image_path)
        .map_err(|e| format!("failed to open image: {e}"))?
        .to_rgb8();

    let (iw, ih) = img.dimensions();

    // Crop to ROI if provided
    let cropped = if let Some((x, y, w, h)) = parse_roi(roi, iw, ih) {
        println!("[preprocess/image] crop ROI: {x},{y} {w}×{h}");
        image::imageops::crop_imm(&img, x, y, w, h).to_image()
    } else {
        img
    };

    let squared = pad_to_square_rgb(&cropped);
    let resized = image::imageops::resize(
        &squared,
        IMAGE_INPUT_SIZE,
        IMAGE_INPUT_SIZE,
        image::imageops::FilterType::Triangle,
    );

    let pixels = resized.as_raw();
    let n = (IMAGE_INPUT_SIZE * IMAGE_INPUT_SIZE) as usize;
    let mut tensor = vec![0f32; 3 * n];
    for i in 0..n {
        tensor[i] = normalize(pixels[i * 3], 0);
        tensor[n + i] = normalize(pixels[i * 3 + 1], 1);
        tensor[2 * n + i] = normalize(pixels[i * 3 + 2], 2);
    }
    Ok(tensor)
}

fn pad_to_square_rgb(img: &image::RgbImage) -> image::RgbImage {
    let (w, h) = img.dimensions();
    if w == h {
        return img.clone();
    }
    let side = w.max(h);
    let mut canvas = image::RgbImage::new(side, side);
    let offset_x = (side - w) / 2;
    let offset_y = (side - h) / 2;
    image::imageops::overlay(&mut canvas, img, offset_x as i64, offset_y as i64);
    canvas
}

/// Decode video, optionally crop to ROI, pad to square, resize, sample 16 frames, normalize.
fn preprocess_video(video_path: &str, roi: &Option<Vec<f64>>) -> Result<Vec<f32>, String> {
    // Build ffmpeg filter chain: optional crop → pad to square → resize
    let crop_part = roi_to_crop_filter(roi)
        .map(|c| format!("{c},"))
        .unwrap_or_default();

    let vf = format!(
        "{crop_part}\
         pad=max(iw\\,ih):max(iw\\,ih):(max(iw\\,ih)-iw)/2:(max(iw\\,ih)-ih)/2,\
         scale={VIDEO_INPUT_SIZE}:{VIDEO_INPUT_SIZE}"
    );

    println!("[preprocess/video] ffmpeg -vf \"{vf}\"");

    let output = std::process::Command::new("ffmpeg")
        .args([
            "-i",
            video_path,
            "-vf",
            &vf,
            "-f",
            "rawvideo",
            "-pix_fmt",
            "rgb24",
            "-loglevel",
            "error",
            "-",
        ])
        .output()
        .map_err(|e| format!("failed to run ffmpeg: {e}"))?;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        return Err(format!("ffmpeg failed: {stderr}"));
    }

    let frame_bytes = (VIDEO_INPUT_SIZE * VIDEO_INPUT_SIZE * 3) as usize;
    let raw = output.stdout;

    if raw.len() < frame_bytes {
        return Err("Video has no decodable frames".into());
    }

    let total_frames = raw.len() / frame_bytes;
    println!(
        "[inference] video: {total_frames} frames at {VIDEO_INPUT_SIZE}×{VIDEO_INPUT_SIZE}, \
         sampling {VIDEO_NUM_FRAMES}"
    );

    let n = (VIDEO_INPUT_SIZE * VIDEO_INPUT_SIZE) as usize;
    let mut tensor = vec![0f32; VIDEO_NUM_FRAMES * 3 * n];

    for f in 0..VIDEO_NUM_FRAMES {
        let src_idx = if total_frames >= VIDEO_NUM_FRAMES {
            f * total_frames / VIDEO_NUM_FRAMES
        } else {
            f.min(total_frames - 1)
        };

        let frame_start = src_idx * frame_bytes;
        let dst_base = f * 3 * n;

        for i in 0..n {
            tensor[dst_base + i] = normalize(raw[frame_start + i * 3], 0);
            tensor[dst_base + n + i] = normalize(raw[frame_start + i * 3 + 1], 1);
            tensor[dst_base + 2 * n + i] = normalize(raw[frame_start + i * 3 + 2], 2);
        }
    }

    Ok(tensor)
}

// ══════════════════════════════════════════════════════════════════════════════
//  INFERENCE COMMANDS
// ══════════════════════════════════════════════════════════════════════════════

/// Image-only model. ROI is optional `[x, y, w, h]` in pixel coordinates.
#[tauri::command]
pub async fn run_image_inference(
    handle: tauri::AppHandle,
    image_path: String,
    roi: Option<Vec<f64>>,
) -> Result<String, String> {
    let model_file = model_path(&handle, MODEL_IMAGE)?;
    if !model_file.exists() {
        return Err("Image model not downloaded.".into());
    }
    let model_str = model_file.to_str().ok_or("Invalid UTF-8 in model path")?;

    let t = Instant::now();
    let image_data = preprocess_image(&image_path, &roi)?;
    println!("[inference/image] preprocess  {:.2?}", t.elapsed());

    let t = Instant::now();
    let input = Tensor::<f32>::from_array((
        vec![1, 3, IMAGE_INPUT_SIZE as usize, IMAGE_INPUT_SIZE as usize],
        image_data,
    ))
    .map_err(|e| format!("tensor error: {e}"))?;

    let session = get_session(model_str);
    let mut session = session.lock().map_err(|_| "session lock failed")?;
    let outputs = session
        .run(ort::inputs!["input" => input])
        .map_err(|e| format!("inference failed: {e}"))?;
    println!("[inference/image] inference   {:.2?}", t.elapsed());

    extract_probability(&outputs)
}

/// Video-only model. ROI is optional `[x, y, w, h]` in video-frame pixel coordinates.
#[tauri::command]
pub async fn run_video_inference(
    handle: tauri::AppHandle,
    video_path: String,
    roi: Option<Vec<f64>>,
) -> Result<String, String> {
    let model_file = model_path(&handle, MODEL_VIDEO)?;
    if !model_file.exists() {
        return Err("Video model not downloaded.".into());
    }
    let model_str = model_file.to_str().ok_or("Invalid UTF-8 in model path")?;

    let t = Instant::now();
    let video_data = preprocess_video(&video_path, &roi)?;
    println!("[inference/video] preprocess  {:.2?}", t.elapsed());

    let t = Instant::now();
    let input = Tensor::<f32>::from_array((
        vec![
            1,
            VIDEO_NUM_FRAMES,
            3,
            VIDEO_INPUT_SIZE as usize,
            VIDEO_INPUT_SIZE as usize,
        ],
        video_data,
    ))
    .map_err(|e| format!("tensor error: {e}"))?;

    let session = get_session(model_str);
    let mut session = session.lock().map_err(|_| "session lock failed")?;
    let outputs = session
        .run(ort::inputs!["input" => input])
        .map_err(|e| format!("inference failed: {e}"))?;
    println!("[inference/video] inference   {:.2?}", t.elapsed());

    extract_probability(&outputs)
}

/// Multimodal model. Each ROI is optional `[x, y, w, h]`.
#[tauri::command]
pub async fn run_multimodal_inference(
    handle: tauri::AppHandle,
    image_path: String,
    video_path: String,
    image_roi: Option<Vec<f64>>,
    video_roi: Option<Vec<f64>>,
) -> Result<String, String> {
    let model_file = model_path(&handle, MODEL_MULTIMODAL)?;
    if !model_file.exists() {
        return Err("Multimodal model not downloaded.".into());
    }
    let model_str = model_file.to_str().ok_or("Invalid UTF-8 in model path")?;

    let t = Instant::now();
    let image_data = preprocess_image(&image_path, &image_roi)?;
    let video_data = preprocess_video(&video_path, &video_roi)?;
    println!("[inference/multi] preprocess  {:.2?}", t.elapsed());

    let t = Instant::now();
    let image_input = Tensor::<f32>::from_array((
        vec![1, 3, IMAGE_INPUT_SIZE as usize, IMAGE_INPUT_SIZE as usize],
        image_data,
    ))
    .map_err(|e| format!("tensor error: {e}"))?;

    let video_input = Tensor::<f32>::from_array((
        vec![
            1,
            VIDEO_NUM_FRAMES,
            3,
            VIDEO_INPUT_SIZE as usize,
            VIDEO_INPUT_SIZE as usize,
        ],
        video_data,
    ))
    .map_err(|e| format!("tensor error: {e}"))?;

    let session = get_session(model_str);
    let mut session = session.lock().map_err(|_| "session lock failed")?;
    let outputs = session
        .run(ort::inputs![
            "image"   => image_input,
            "video" => video_input
        ])
        .map_err(|e| format!("inference failed: {e}"))?;
    println!("[inference/multi] inference   {:.2?}", t.elapsed());

    // Extract the three probabilities from outputs and average them
    let p1 = outputs["pImage"]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("failed to extract pImage: {e}"))?
        .1[0] as f64;

    let p2 = outputs["pVolume"]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("failed to extract pVolume: {e}"))?
        .1[0] as f64;

    let p3 = outputs["pFusion"]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("failed to extract pFusion: {e}"))?
        .1[0] as f64;
    let proba = (p1 + p2 + p3) / 3.0;
    Ok(format!(r#"{{"probability":{proba:.6}}}"#))
}

// ══════════════════════════════════════════════════════════════════════════════
//  HELPERS
// ══════════════════════════════════════════════════════════════════════════════

fn extract_probability(outputs: &ort::session::SessionOutputs) -> Result<String, String> {
    let output = outputs.values().next().ok_or("no output tensor")?;
    let (_, data) = output
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("failed to extract output: {e}"))?;
    let raw = data[0];

    let probability = if raw < 0.0 || raw > 1.0 {
        sigmoid(raw)
    } else {
        raw as f64
    };

    Ok(format!(r#"{{"probability":{:.6}}}"#, probability))
}

fn sigmoid(x: f32) -> f64 {
    if x >= 0.0 {
        1.0 / (1.0 + (-x as f64).exp())
    } else {
        let ex = (x as f64).exp();
        ex / (1.0 + ex)
    }
}
