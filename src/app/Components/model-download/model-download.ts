import { Component, OnInit, Output, EventEmitter } from "@angular/core";
import { CommonModule } from "@angular/common";
import { MatIconModule } from "@angular/material/icon";
import { ModelService } from "../../Services/model-service";

@Component({
  selector: "app-model-download",
  standalone: true,
  imports: [CommonModule, MatIconModule],
  templateUrl: "./model-download.html",
  styleUrl: "./model-download.scss",
})
export class ModelDownloadComponent implements OnInit {
  @Output() completed = new EventEmitter<void>();

  constructor(public models: ModelService) {}

  ngOnInit(): void {
    this.models.checkModels().then(() => {
      if (this.models.allReady) this.completed.emit();
    });
  }

  async startDownload(): Promise<void> {
    await this.models.downloadAllMissing();
    if (this.models.allReady) {
      setTimeout(() => this.completed.emit(), 600);
    }
  }

  async retry(): Promise<void> {
    // Reset errored models to missing, then re-download
    for (const m of this.models.models) {
      if (m.status === "error") m.status = "missing";
    }
    await this.startDownload();
  }
}
