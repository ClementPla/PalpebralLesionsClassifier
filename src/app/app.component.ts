import { Component, OnInit } from "@angular/core";
import { CommonModule } from "@angular/common";
import { MatIconModule } from "@angular/material/icon";
import { EditorComponent } from "./Components/editor/editor";
import { ModelDownloadComponent } from "./Components/model-download/model-download";
import { ModelService } from "./Services/model-service";

@Component({
  selector: "app-root",
  standalone: true,
  imports: [
    CommonModule,
    MatIconModule,
    EditorComponent,
    ModelDownloadComponent,
  ],
  templateUrl: "./app.component.html",
  styleUrl: "./app.component.scss",
})
export class AppComponent implements OnInit {
  showModelDownload = true;

  constructor(private modelService: ModelService) {}

  async ngOnInit(): Promise<void> {
    await this.modelService.checkModels();
    if (this.modelService.allReady) {
      this.showModelDownload = false;
    }
  }

  onModelsReady(): void {
    this.showModelDownload = false;
  }
}
