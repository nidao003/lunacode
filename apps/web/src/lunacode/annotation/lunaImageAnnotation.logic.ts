export type LunaImageAnnotationKind = "pin" | "box";

export interface LunaPinAnnotation {
  readonly id: string;
  readonly kind: "pin";
  readonly number: number;
  readonly x: number;
  readonly y: number;
  readonly note: string;
}

export interface LunaBoxAnnotation {
  readonly id: string;
  readonly kind: "box";
  readonly number: number;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly note: string;
}

export type LunaImageAnnotation = LunaPinAnnotation | LunaBoxAnnotation;

const MIN_BOX_SIZE = 0.015;

export function clampUnit(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(1, value));
}

function renumberAnnotations(
  annotations: ReadonlyArray<LunaImageAnnotation>,
): ReadonlyArray<LunaImageAnnotation> {
  return annotations.map((entry, index) => ({ ...entry, number: index + 1 }));
}

export function addPinAnnotation(
  annotations: ReadonlyArray<LunaImageAnnotation>,
  input: { readonly id: string; readonly x: number; readonly y: number; readonly note?: string },
): ReadonlyArray<LunaImageAnnotation> {
  return renumberAnnotations([
    ...annotations,
    {
      id: input.id,
      kind: "pin",
      number: annotations.length + 1,
      x: clampUnit(input.x),
      y: clampUnit(input.y),
      note: input.note ?? "",
    },
  ]);
}

export function addBoxAnnotation(
  annotations: ReadonlyArray<LunaImageAnnotation>,
  input: {
    readonly id: string;
    readonly startX: number;
    readonly startY: number;
    readonly endX: number;
    readonly endY: number;
    readonly note?: string;
  },
): ReadonlyArray<LunaImageAnnotation> {
  const x1 = clampUnit(input.startX);
  const y1 = clampUnit(input.startY);
  const x2 = clampUnit(input.endX);
  const y2 = clampUnit(input.endY);
  const width = Math.abs(x2 - x1);
  const height = Math.abs(y2 - y1);
  if (width < MIN_BOX_SIZE || height < MIN_BOX_SIZE) {
    return annotations;
  }
  return renumberAnnotations([
    ...annotations,
    {
      id: input.id,
      kind: "box",
      number: annotations.length + 1,
      x: Math.min(x1, x2),
      y: Math.min(y1, y2),
      width,
      height,
      note: input.note ?? "",
    },
  ]);
}

export function updateAnnotationNote(
  annotations: ReadonlyArray<LunaImageAnnotation>,
  id: string,
  note: string,
): ReadonlyArray<LunaImageAnnotation> {
  return annotations.map((entry) => (entry.id === id ? { ...entry, note } : entry));
}

export function removeAnnotation(
  annotations: ReadonlyArray<LunaImageAnnotation>,
  id: string,
): ReadonlyArray<LunaImageAnnotation> {
  return renumberAnnotations(annotations.filter((entry) => entry.id !== id));
}

export function formatAnnotationNotes(
  annotations: ReadonlyArray<LunaImageAnnotation>,
  imageLabel: string,
): string {
  if (annotations.length === 0) return "";
  const safeLabel = imageLabel.trim() || "image.png";
  const lines = annotations.map((entry) => {
    const kindLabel = entry.kind === "pin" ? "图钉" : "框选";
    const note = entry.note.trim();
    return note ? `#${entry.number} (${kindLabel}) ${note}` : `#${entry.number} (${kindLabel})`;
  });
  return `[图片标注: ${safeLabel}]\n${lines.join("\n")}`;
}

function drawAnnotationsOnContext(
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number,
  annotations: ReadonlyArray<LunaImageAnnotation>,
): void {
  const badgeRadius = Math.max(12, Math.round(Math.min(width, height) * 0.024));
  const strokeWidth = Math.max(2, Math.round(badgeRadius * 0.2));
  const fontSize = Math.max(12, Math.round(badgeRadius * 1.1));

  ctx.save();
  ctx.lineWidth = strokeWidth;
  ctx.font = `700 ${fontSize}px ui-sans-serif, system-ui, -apple-system, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";

  for (const item of annotations) {
    const color = "#e11d48";
    if (item.kind === "box") {
      const bx = item.x * width;
      const by = item.y * height;
      const bw = item.width * width;
      const bh = item.height * height;
      ctx.fillStyle = "rgba(225, 29, 72, 0.14)";
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = color;
      ctx.strokeRect(bx, by, bw, bh);

      const cx = Math.max(badgeRadius, Math.min(width - badgeRadius, bx));
      const cy = Math.max(badgeRadius, Math.min(height - badgeRadius, by));
      ctx.beginPath();
      ctx.arc(cx, cy, badgeRadius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(String(item.number), cx, cy + 0.5);
    } else {
      const cx = Math.max(badgeRadius, Math.min(width - badgeRadius, item.x * width));
      const cy = Math.max(badgeRadius, Math.min(height - badgeRadius, item.y * height));
      ctx.beginPath();
      ctx.arc(cx, cy, badgeRadius, 0, Math.PI * 2);
      ctx.fillStyle = color;
      ctx.fill();
      ctx.strokeStyle = "#ffffff";
      ctx.stroke();
      ctx.fillStyle = "#ffffff";
      ctx.fillText(String(item.number), cx, cy + 0.5);
    }
  }
  ctx.restore();
}

export async function renderAnnotatedImageToFile(
  image: HTMLImageElement,
  annotations: ReadonlyArray<LunaImageAnnotation>,
  originalName: string,
): Promise<File> {
  const width = image.naturalWidth || image.width;
  const height = image.naturalHeight || image.height;
  if (width <= 0 || height <= 0) {
    throw new Error("图片尚未加载完成，无法导出标注图。");
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d");
  if (!ctx) {
    throw new Error("当前浏览器不支持画布导出。");
  }
  ctx.drawImage(image, 0, 0, width, height);
  drawAnnotationsOnContext(ctx, width, height, annotations);

  const blob = await new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((next) => {
      if (next) resolve(next);
      else reject(new Error("生成标注 PNG 失败。"));
    }, "image/png");
  });
  const baseName = originalName.replace(/\.[^.]+$/, "").trim() || "image";
  return new File([blob], `${baseName}-annotated.png`, { type: "image/png" });
}
