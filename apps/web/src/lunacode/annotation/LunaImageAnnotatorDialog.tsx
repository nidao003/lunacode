import { useRef, useState, type PointerEvent } from "react";
import { MapPinIcon, SquareIcon, Trash2Icon, Undo2Icon } from "lucide-react";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import {
  addBoxAnnotation,
  addPinAnnotation,
  clampUnit,
  formatAnnotationNotes,
  removeAnnotation,
  renderAnnotatedImageToFile,
  updateAnnotationNote,
  type LunaImageAnnotation,
  type LunaImageAnnotationKind,
} from "./lunaImageAnnotation.logic";

interface DragBox {
  readonly startX: number;
  readonly startY: number;
  readonly currentX: number;
  readonly currentY: number;
}

export interface LunaImageAnnotatorDialogProps {
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly imageUrl: string;
  readonly imageName: string;
  readonly onApply: (payload: {
    readonly file: File;
    readonly noteText: string;
  }) => void | Promise<void>;
}

export function LunaImageAnnotatorDialog({
  open,
  onOpenChange,
  imageUrl,
  imageName,
  onApply,
}: LunaImageAnnotatorDialogProps) {
  const [tool, setTool] = useState<LunaImageAnnotationKind>("pin");
  const [annotations, setAnnotations] = useState<ReadonlyArray<LunaImageAnnotation>>([]);
  const [history, setHistory] = useState<ReadonlyArray<ReadonlyArray<LunaImageAnnotation>>>([]);
  const [dragBox, setDragBox] = useState<DragBox | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const imageRef = useRef<HTMLImageElement | null>(null);
  const seqRef = useRef(0);

  const pushAnnotations = (next: ReadonlyArray<LunaImageAnnotation>) => {
    setHistory((prev) => [...prev, annotations]);
    setAnnotations(next);
    setError(null);
  };

  const getRelativePoint = (event: PointerEvent<HTMLDivElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0) return { x: 0, y: 0 };
    return {
      x: clampUnit((event.clientX - rect.left) / rect.width),
      y: clampUnit((event.clientY - rect.top) / rect.height),
    };
  };

  const nextId = () => {
    seqRef.current += 1;
    return `ann-${seqRef.current}`;
  };

  const handlePointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const pt = getRelativePoint(event);
    if (tool === "pin") {
      pushAnnotations(addPinAnnotation(annotations, { id: nextId(), x: pt.x, y: pt.y }));
      return;
    }
    event.currentTarget.setPointerCapture(event.pointerId);
    setDragBox({ startX: pt.x, startY: pt.y, currentX: pt.x, currentY: pt.y });
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (!dragBox) return;
    const pt = getRelativePoint(event);
    setDragBox({ ...dragBox, currentX: pt.x, currentY: pt.y });
  };

  const handlePointerUp = () => {
    if (!dragBox) return;
    const next = addBoxAnnotation(annotations, {
      id: nextId(),
      startX: dragBox.startX,
      startY: dragBox.startY,
      endX: dragBox.currentX,
      endY: dragBox.currentY,
    });
    if (next !== annotations) {
      pushAnnotations(next);
    }
    setDragBox(null);
  };

  const handleUndo = () => {
    if (history.length === 0) return;
    const previous = history[history.length - 1]!;
    setHistory((prev) => prev.slice(0, -1));
    setAnnotations(previous);
  };

  const handleApply = async () => {
    const img = imageRef.current;
    if (!img || annotations.length === 0 || saving) return;
    setSaving(true);
    setError(null);
    try {
      const file = await renderAnnotatedImageToFile(img, annotations, imageName);
      const noteText = formatAnnotationNotes(annotations, imageName);
      await onApply({ file, noteText });
      setAnnotations([]);
      setHistory([]);
      onOpenChange(false);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "生成标注图片失败");
    } finally {
      setSaving(false);
    }
  };

  const draftBoxStyle = dragBox
    ? {
        left: `${Math.min(dragBox.startX, dragBox.currentX) * 100}%`,
        top: `${Math.min(dragBox.startY, dragBox.currentY) * 100}%`,
        width: `${Math.abs(dragBox.currentX - dragBox.startX) * 100}%`,
        height: `${Math.abs(dragBox.currentY - dragBox.startY) * 100}%`,
      }
    : null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-4xl">
        <DialogHeader>
          <DialogTitle>图片批注</DialogTitle>
          <DialogDescription>
            点击添加编号图钉或拖拽框选区域，填写说明后将标注图与结构化备注一起添加到输入框。
          </DialogDescription>
        </DialogHeader>
        <DialogPanel>
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant={tool === "pin" ? "default" : "outline"}
                  onClick={() => setTool("pin")}
                >
                  <MapPinIcon aria-hidden className="size-3.5" />
                  <span>图钉</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant={tool === "box" ? "default" : "outline"}
                  onClick={() => setTool("box")}
                >
                  <SquareIcon aria-hidden className="size-3.5" />
                  <span>框选</span>
                </Button>
              </div>
              <div className="flex items-center gap-1.5">
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={history.length === 0}
                  onClick={handleUndo}
                >
                  <Undo2Icon aria-hidden className="size-3.5" />
                  <span>撤销</span>
                </Button>
                <Button
                  type="button"
                  size="xs"
                  variant="ghost-muted"
                  disabled={annotations.length === 0}
                  onClick={() => pushAnnotations([])}
                >
                  <Trash2Icon aria-hidden className="size-3.5" />
                  <span>清空</span>
                </Button>
              </div>
            </div>

            <div className="grid gap-3 md:grid-cols-[minmax(0,1fr)_16rem]">
              <div className="flex items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/30 p-2">
                <div
                  data-testid="luna-annotation-canvas"
                  className="relative inline-block max-h-[55vh] cursor-crosshair select-none"
                  onPointerDown={handlePointerDown}
                  onPointerMove={handlePointerMove}
                  onPointerUp={handlePointerUp}
                  onPointerCancel={() => setDragBox(null)}
                >
                  <img
                    ref={imageRef}
                    src={imageUrl}
                    alt={imageName}
                    draggable={false}
                    className="block max-h-[55vh] w-auto max-w-full rounded object-contain"
                  />
                  {annotations.map((item) =>
                    item.kind === "pin" ? (
                      <span
                        key={item.id}
                        style={{ left: `${item.x * 100}%`, top: `${item.y * 100}%` }}
                        className="pointer-events-none absolute flex size-6 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-destructive text-2xs font-bold text-white shadow"
                      >
                        {item.number}
                      </span>
                    ) : (
                      <div
                        key={item.id}
                        style={{
                          left: `${item.x * 100}%`,
                          top: `${item.y * 100}%`,
                          width: `${item.width * 100}%`,
                          height: `${item.height * 100}%`,
                        }}
                        className="pointer-events-none absolute border-2 border-destructive bg-destructive/15"
                      >
                        <span className="absolute -top-3 -left-3 flex size-6 items-center justify-center rounded-full border-2 border-white bg-destructive text-2xs font-bold text-white shadow">
                          {item.number}
                        </span>
                      </div>
                    ),
                  )}
                  {draftBoxStyle ? (
                    <div
                      style={draftBoxStyle}
                      className="pointer-events-none absolute border-2 border-dashed border-destructive bg-destructive/15"
                    />
                  ) : null}
                </div>
              </div>

              <div className="space-y-2 overflow-y-auto md:max-h-[55vh]">
                <div className="text-xs font-medium text-foreground">
                  标注备注（{annotations.length}）
                </div>
                {annotations.length === 0 ? (
                  <p className="rounded-md border border-dashed border-border p-3 text-xs text-muted-foreground">
                    在左侧图片上点击添加图钉，或切换“框选”拖拽圈定需要调整的区域。
                  </p>
                ) : (
                  annotations.map((item) => (
                    <div
                      key={item.id}
                      className="space-y-1.5 rounded-md border border-border/80 bg-muted/20 p-2"
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-medium text-foreground">
                          #{item.number} · {item.kind === "pin" ? "图钉" : "框选"}
                        </span>
                        <button
                          type="button"
                          aria-label={`删除标注 #${item.number}`}
                          className="cursor-pointer text-muted-foreground hover:text-destructive"
                          onClick={() => pushAnnotations(removeAnnotation(annotations, item.id))}
                        >
                          删除
                        </button>
                      </div>
                      <Input
                        size="sm"
                        placeholder="填写修改说明…"
                        aria-label={`标注 #${item.number} 备注`}
                        value={item.note}
                        onChange={(event) =>
                          setAnnotations(
                            updateAnnotationNote(annotations, item.id, event.target.value),
                          )
                        }
                      />
                    </div>
                  ))
                )}
              </div>
            </div>

            {error ? (
              <p role="alert" className="text-xs text-destructive">
                {error}
              </p>
            ) : null}
          </div>
        </DialogPanel>
        <DialogFooter>
          <DialogClose render={<Button type="button" size="sm" variant="ghost" />}>
            取消
          </DialogClose>
          <Button
            type="button"
            size="sm"
            variant="default"
            disabled={annotations.length === 0 || saving}
            onClick={() => void handleApply()}
          >
            {saving ? "生成中…" : "添加到输入框"}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}
