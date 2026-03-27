import { Injectable, NgZone } from "@angular/core";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";

export type ModelStatus =
  | "checking"
  | "ready"
  | "missing"
  | "downloading"
  | "error";

export interface DownloadProgress {
  model: string;
  downloaded: number;
  total: number | null;
  fraction: number;
  status: string;
}

export interface ModelInfo {
  name: string;
  filename: string;
  url: string;
  status: ModelStatus;
  progress: DownloadProgress;
  error: string | null;
}

/**
 * Update these URLs when models are uploaded to HuggingFace.
 */
const MODELS: Omit<ModelInfo, "status" | "progress" | "error">[] = [
  {
    name: "Image Model",
    filename: "palpebral_image.onnx",
    url: "https://huggingface.co/ClementP/PalpebralLesionsClassification/resolve/main/palpebral_image.onnx?download=true",
  },
  {
    name: "Video Model",
    filename: "palpebral_video.onnx",
    url: "https://huggingface.co/ClementP/PalpebralLesionsClassification/resolve/main/palpebral_video.onnx?download=true",
  },
  {
    name: "Multimodal Model",
    filename: "palpebral_multimodal.onnx",
    url: "https://huggingface.co/ClementP/PalpebralLesionsClassification/resolve/main/palpebral_multimodal.onnx?download=true",
  },
];

@Injectable({ providedIn: "root" })
export class ModelService {
  models: ModelInfo[] = MODELS.map((m) => ({
    ...m,
    status: "checking" as ModelStatus,
    progress: {
      model: m.filename,
      downloaded: 0,
      total: null,
      fraction: 0,
      status: "",
    },
    error: null,
  }));

  private unlisten?: UnlistenFn;

  constructor(private ngZone: NgZone) {}

  get allReady(): boolean {
    return this.models.every((m) => m.status === "ready");
  }

  get anyMissing(): boolean {
    return this.models.some((m) => m.status === "missing");
  }

  get anyDownloading(): boolean {
    return this.models.some((m) => m.status === "downloading");
  }

  get anyError(): boolean {
    return this.models.some((m) => m.status === "error");
  }

  /** Check which models exist on disk. */
  async checkModels(): Promise<void> {
    try {
      const exists =
        await invoke<Record<string, boolean>>("check_models_exist");
      this.ngZone.run(() => {
        for (const model of this.models) {
          model.status = exists[model.filename] ? "ready" : "missing";
        }
      });
    } catch (e) {
      this.ngZone.run(() => {
        for (const model of this.models) {
          model.status = "error";
          model.error = `Check failed: ${e}`;
        }
      });
    }
  }

  /** Download all missing models sequentially. */
  async downloadAllMissing(): Promise<void> {
    // Listen for progress events
    this.unlisten = await listen<DownloadProgress>(
      "model-download-progress",
      (event) => {
        this.ngZone.run(() => {
          const model = this.models.find(
            (m) => m.filename === event.payload.model,
          );
          if (model) model.progress = event.payload;
        });
      },
    );

    try {
      for (const model of this.models) {
        if (model.status !== "missing") continue;
        model.status = "downloading";
        model.error = null;

        try {
          await invoke("download_model", {
            url: model.url,
            modelName: model.filename,
          });
          this.ngZone.run(() => {
            model.status = "ready";
          });
        } catch (e) {
          this.ngZone.run(() => {
            model.status = "error";
            model.error = `${e}`;
          });
        }
      }
    } finally {
      this.unlisten?.();
      this.unlisten = undefined;
    }
  }

  formatBytes(bytes: number): string {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    if (bytes < 1024 * 1024 * 1024)
      return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
    return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  }
}
