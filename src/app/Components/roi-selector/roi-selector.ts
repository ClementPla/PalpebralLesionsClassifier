import {
  Component,
  Input,
  Output,
  EventEmitter,
  ElementRef,
  ViewChild,
  OnChanges,
  SimpleChanges,
} from "@angular/core";
import { CommonModule } from "@angular/common";

export interface Roi {
  x: number; // left (px in content space)
  y: number; // top
  width: number; // box width
  height: number; // box height
}

type Corner = "tl" | "tr" | "bl" | "br";

@Component({
  selector: "app-roi-selector",
  standalone: true,
  imports: [CommonModule],
  templateUrl: "./roi-selector.html",
  styleUrl: "./roi-selector.scss",
})
export class RoiSelectorComponent implements OnChanges {
  /** Natural dimensions of the content (image or video frame). */
  @Input() contentWidth = 0;
  @Input() contentHeight = 0;

  /** Displayed size of the content element (for coordinate mapping). */
  @Input() displayWidth = 0;
  @Input() displayHeight = 0;

  /** Whether the ROI selector is enabled. */
  @Input() enabled = true;

  /** Current ROI in content-space coordinates. */
  @Input() roi: Roi | null = null;
  @Output() roiChange = new EventEmitter<Roi>();

  // ── Internal state ──────────────────────────────────────────────
  dragging: Corner | null = null;
  private dragStartMouse = { x: 0, y: 0 };
  private dragStartRoi: Roi = { x: 0, y: 0, width: 0, height: 0 };

  /** ROI in display-space (for rendering). */
  get displayRoi(): Roi | null {
    if (!this.roi || !this.contentWidth || !this.displayWidth) return null;
    const sx = this.displayWidth / this.contentWidth;
    const sy = this.displayHeight / this.contentHeight;
    return {
      x: this.roi.x * sx,
      y: this.roi.y * sy,
      width: this.roi.width * sx,
      height: this.roi.height * sy,
    };
  }

  ngOnChanges(changes: SimpleChanges): void {
    // Auto-initialize ROI to full content when dimensions become available
    if (
      (changes["contentWidth"] || changes["contentHeight"]) &&
      this.contentWidth > 0 &&
      this.contentHeight > 0 &&
      !this.roi
    ) {
      const margin = 0.05;
      const r: Roi = {
        x: this.contentWidth * margin,
        y: this.contentHeight * margin,
        width: this.contentWidth * (1 - 2 * margin),
        height: this.contentHeight * (1 - 2 * margin),
      };
      this.roi = r;
      this.roiChange.emit(r);
    }
  }

  // ── Corner drag ─────────────────────────────────────────────────

  onCornerDown(event: MouseEvent, corner: Corner): void {
    if (!this.enabled || !this.roi) return;
    event.preventDefault();
    event.stopPropagation();
    this.dragging = corner;
    this.dragStartMouse = { x: event.clientX, y: event.clientY };
    this.dragStartRoi = { ...this.roi };

    const onMove = (e: MouseEvent) => this.onDragMove(e);
    const onUp = () => {
      this.dragging = null;
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };
    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  }

  private onDragMove(e: MouseEvent): void {
    if (!this.dragging || !this.displayWidth || !this.contentWidth) return;

    const sx = this.contentWidth / this.displayWidth;
    const sy = this.contentHeight / this.displayHeight;
    const dx = (e.clientX - this.dragStartMouse.x) * sx;
    const dy = (e.clientY - this.dragStartMouse.y) * sy;

    const r = { ...this.dragStartRoi };
    const minSize = 20;

    switch (this.dragging) {
      case "tl":
        r.x = Math.max(0, Math.min(r.x + dx, r.x + r.width - minSize));
        r.y = Math.max(0, Math.min(r.y + dy, r.y + r.height - minSize));
        r.width = this.dragStartRoi.x + this.dragStartRoi.width - r.x;
        r.height = this.dragStartRoi.y + this.dragStartRoi.height - r.y;
        break;
      case "tr":
        r.width = Math.max(
          minSize,
          Math.min(this.dragStartRoi.width + dx, this.contentWidth - r.x),
        );
        r.y = Math.max(0, Math.min(r.y + dy, r.y + r.height - minSize));
        r.height = this.dragStartRoi.y + this.dragStartRoi.height - r.y;
        break;
      case "bl":
        r.x = Math.max(0, Math.min(r.x + dx, r.x + r.width - minSize));
        r.width = this.dragStartRoi.x + this.dragStartRoi.width - r.x;
        r.height = Math.max(
          minSize,
          Math.min(this.dragStartRoi.height + dy, this.contentHeight - r.y),
        );
        break;
      case "br":
        r.width = Math.max(
          minSize,
          Math.min(this.dragStartRoi.width + dx, this.contentWidth - r.x),
        );
        r.height = Math.max(
          minSize,
          Math.min(this.dragStartRoi.height + dy, this.contentHeight - r.y),
        );
        break;
    }

    this.roi = r;
    this.roiChange.emit(r);
  }

  // ── Reset ───────────────────────────────────────────────────────

  resetToFull(): void {
    if (!this.contentWidth || !this.contentHeight) return;
    const r: Roi = {
      x: 0,
      y: 0,
      width: this.contentWidth,
      height: this.contentHeight,
    };
    this.roi = r;
    this.roiChange.emit(r);
  }
}
