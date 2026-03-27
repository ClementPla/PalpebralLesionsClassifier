import {
  Component,
  NgZone,
  OnInit,
  OnDestroy,
  ViewChild,
  ElementRef,
  AfterViewChecked,
} from "@angular/core";
import { CommonModule } from "@angular/common";
import { MatIconModule } from "@angular/material/icon";
import { MatTooltipModule } from "@angular/material/tooltip";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWebviewWindow } from "@tauri-apps/api/webviewWindow";
import { convertFileSrc } from "@tauri-apps/api/core";
import type { UnlistenFn } from "@tauri-apps/api/event";
import { RoiSelectorComponent, Roi } from "../roi-selector/roi-selector";
import { readFile } from "@tauri-apps/plugin-fs";
type InferenceMode = "image" | "video" | "multimodal";

const IMAGE_EXTS = ["png", "jpg", "jpeg", "bmp", "tiff", "tif"];
const VIDEO_EXTS = ["mp4", "avi", "mov", "mkv", "webm", "wmv"];

function getExt(path: string): string {
  return path.split(".").pop()?.toLowerCase() ?? "";
}

@Component({
  selector: "app-editor",
  standalone: true,
  imports: [
    CommonModule,
    MatIconModule,
    MatTooltipModule,
    RoiSelectorComponent,
  ],
  templateUrl: "./editor.html",
  styleUrl: "./editor.scss",
})
export class EditorComponent implements OnInit, OnDestroy, AfterViewChecked {
  @ViewChild("imageEl") imageRef?: ElementRef<HTMLImageElement>;
  @ViewChild("videoEl") videoRef?: ElementRef<HTMLVideoElement>;
  @ViewChild("imagePane") imagePaneRef?: ElementRef<HTMLDivElement>;
  @ViewChild("videoPane") videoPaneRef?: ElementRef<HTMLDivElement>;

  // ── Drop state ────────────────────────────────────────────────────
  imagePath: string | null = null;
  videoPath: string | null = null;
  imageSrc: string | null = null;
  videoSrc: string | null = null;
  isDragOver = false;

  // ── Image dimensions ──────────────────────────────────────────────
  imageNaturalWidth = 0;
  imageNaturalHeight = 0;
  imageDisplayWidth = 0;
  imageDisplayHeight = 0;

  // ── Video dimensions ──────────────────────────────────────────────
  videoNaturalWidth = 0;
  videoNaturalHeight = 0;
  videoDisplayWidth = 0;
  videoDisplayHeight = 0;

  // ── Video player ──────────────────────────────────────────────────
  isPlaying = false;
  currentTime = 0;
  duration = 0;

  // ── ROI ───────────────────────────────────────────────────────────
  imageRoi: Roi | null = null;
  videoRoi: Roi | null = null;

  // ── Inference ─────────────────────────────────────────────────────
  isProcessing = false;
  probability: number | null = null;
  error: string | null = null;

  private unlistenDragDrop?: UnlistenFn;
  protected readonly Math = Math;

  constructor(private ngZone: NgZone) {}

  // ══════════════════════════════════════════════════════════════════
  //  LIFECYCLE
  // ══════════════════════════════════════════════════════════════════

  async ngOnInit(): Promise<void> {
    const win = getCurrentWebviewWindow();
    this.unlistenDragDrop = await win.onDragDropEvent((event) => {
      this.ngZone.run(async () => {
        if (event.payload.type === "over") {
          this.isDragOver = true;
        } else if (event.payload.type === "leave") {
          this.isDragOver = false;
        } else if (event.payload.type === "drop") {
          this.isDragOver = false;
          this.handleDrop(event.payload.paths);
        }
      });
    });
  }

  ngOnDestroy(): void {
    this.unlistenDragDrop?.();
  }

  ngAfterViewChecked(): void {
    this.updateDisplayDimensions();
  }

  // ══════════════════════════════════════════════════════════════════
  //  DROP HANDLING
  // ══════════════════════════════════════════════════════════════════

  async handleDrop(paths: string[]): Promise<void> {
    for (let path of paths) {
      try {
        const ext = getExt(path);
        await invoke("allow_dropped_path", { path });
        if (IMAGE_EXTS.includes(ext)) {
          this.imagePath = path;
          this.imageSrc = await invoke<string>("get_safe_image", { path });
        } else if (VIDEO_EXTS.includes(ext)) {
          this.videoPath = path;
          let finalPath = path;
          let finalMime = ext === "mp4" ? "video/mp4" : "video/x-msvideo";

          if (ext === "avi") {
            try {
              // 1. Get the new .mp4 path from Rust
              finalPath = await invoke<string>("transcode_to_mp4", {
                inputPath: path,
              });
              // 2. Force the browser to treat this as MP4
              finalMime = "video/mp4";
              console.log("Transcoded to:", finalPath);
            } catch (e) {
              this.error = "Transcoding failed. Make sure ffmpeg is installed.";
              return;
            }
          }

          // 3. Read the NEW path (the mp4)
          const fileBytes = await readFile(finalPath);

          // 4. Use the NEW mime type
          const blob = new Blob([fileBytes], { type: finalMime });
          this.videoSrc = URL.createObjectURL(blob);

          this.isPlaying = false;
          this.currentTime = 0;
        }
      } catch (err) {
        this.error = `Failed to load: ${err}`;
      }
      this.probability = null;
      this.error = null;
    }
  }

  clearImage(): void {
    this.imagePath = null;
    this.imageSrc = null;
    this.imageRoi = null;
    this.imageNaturalWidth = 0;
    this.imageNaturalHeight = 0;
    this.probability = null;
    this.error = null;
  }

  clearVideo(): void {
    this.videoPath = null;
    this.videoSrc = null;
    this.videoRoi = null;
    this.videoNaturalWidth = 0;
    this.videoNaturalHeight = 0;
    this.isPlaying = false;
    this.probability = null;
    this.error = null;
  }

  clearAll(): void {
    this.clearImage();
    this.clearVideo();
  }

  // ══════════════════════════════════════════════════════════════════
  //  IMAGE EVENTS
  // ══════════════════════════════════════════════════════════════════

  onImageLoad(): void {
    const img = this.imageRef?.nativeElement;
    if (!img) return;
    this.imageNaturalWidth = img.naturalWidth;
    this.imageNaturalHeight = img.naturalHeight;
    this.updateDisplayDimensions();
  }

  // ══════════════════════════════════════════════════════════════════
  //  VIDEO PLAYER
  // ══════════════════════════════════════════════════════════════════

  onVideoLoaded(): void {
    const vid = this.videoRef?.nativeElement;
    if (!vid) return;
    this.videoNaturalWidth = vid.videoWidth;
    this.videoNaturalHeight = vid.videoHeight;
    this.duration = vid.duration;
    this.updateDisplayDimensions();
  }

  onVideoTimeUpdate(): void {
    const vid = this.videoRef?.nativeElement;
    if (!vid) return;
    this.currentTime = vid.currentTime;
  }

  async togglePlay(): Promise<void> {
    const vid = this.videoRef?.nativeElement;
    if (!vid) return;

    try {
      if (vid.paused) {
        // play() returns a promise; we must await it or catch the error
        await vid.play();
        this.isPlaying = true;
      } else {
        vid.pause();
        this.isPlaying = false;
      }
    } catch (err) {
      console.error("Playback failed:", err);
    }
  }
  onSeek(event: Event): void {
    const vid = this.videoRef?.nativeElement;
    if (!vid) return;
    const value = parseFloat((event.target as HTMLInputElement).value);
    vid.currentTime = value;
    this.currentTime = value;
  }

  formatTime(seconds: number): string {
    const m = Math.floor(seconds / 60);
    const s = Math.floor(seconds % 60);
    return `${m}:${s.toString().padStart(2, "0")}`;
  }

  // ══════════════════════════════════════════════════════════════════
  //  DISPLAY DIMENSIONS
  // ══════════════════════════════════════════════════════════════════

  private updateDisplayDimensions(): void {
    // Image
    const img = this.imageRef?.nativeElement;
    if (img && img.complete && img.naturalWidth) {
      this.imageDisplayWidth = img.clientWidth;
      this.imageDisplayHeight = img.clientHeight;
    }
    // Video
    const vid = this.videoRef?.nativeElement;
    if (vid && vid.videoWidth) {
      this.videoDisplayWidth = vid.clientWidth;
      this.videoDisplayHeight = vid.clientHeight;
    }
  }

  // ══════════════════════════════════════════════════════════════════
  //  ROI
  // ══════════════════════════════════════════════════════════════════

  onImageRoiChange(roi: Roi): void {
    this.imageRoi = roi;
  }

  onVideoRoiChange(roi: Roi): void {
    this.videoRoi = roi;
  }

  // ══════════════════════════════════════════════════════════════════
  //  INFERENCE
  // ══════════════════════════════════════════════════════════════════

  get mode(): InferenceMode | null {
    if (this.imagePath && this.videoPath) return "multimodal";
    if (this.imagePath) return "image";
    if (this.videoPath) return "video";
    return null;
  }

  get modeLabel(): string {
    switch (this.mode) {
      case "image":
        return "Image-only model";
      case "video":
        return "Video-only model";
      case "multimodal":
        return "Multimodal model";
      default:
        return "";
    }
  }

  get canRun(): boolean {
    return !!this.mode && !this.isProcessing;
  }

  async runInference(): Promise<void> {
    if (!this.mode || this.isProcessing) return;
    this.isProcessing = true;
    this.error = null;
    this.probability = null;

    // Serialize ROI as [x, y, w, h] or null
    const imgRoi = this.imageRoi
      ? [
          this.imageRoi.x,
          this.imageRoi.y,
          this.imageRoi.width,
          this.imageRoi.height,
        ]
      : null;
    const vidRoi = this.videoRoi
      ? [
          this.videoRoi.x,
          this.videoRoi.y,
          this.videoRoi.width,
          this.videoRoi.height,
        ]
      : null;

    try {
      let json: string;
      switch (this.mode) {
        case "image":
          json = await invoke<string>("run_image_inference", {
            imagePath: this.imagePath,
            roi: imgRoi,
          });
          break;
        case "video":
          json = await invoke<string>("run_video_inference", {
            videoPath: this.videoPath,
            roi: vidRoi,
          });
          break;
        case "multimodal":
          json = await invoke<string>("run_multimodal_inference", {
            imagePath: this.imagePath,
            videoPath: this.videoPath,
            imageRoi: imgRoi,
            videoRoi: vidRoi,
          });
          break;
      }
      this.ngZone.run(() => {
        const result = JSON.parse(json);
        this.probability = result.probability;
      });
    } catch (e) {
      this.ngZone.run(() => {
        this.error = `${e}`;
      });
    } finally {
      this.ngZone.run(() => {
        this.isProcessing = false;
      });
    }
  }

  basename(path: string): string {
    return path.split(/[/\\]/).pop() ?? path;
  }
}
