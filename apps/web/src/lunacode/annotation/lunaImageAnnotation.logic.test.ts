import { describe, expect, it } from "vite-plus/test";
import {
  addBoxAnnotation,
  addPinAnnotation,
  formatAnnotationNotes,
  removeAnnotation,
  updateAnnotationNote,
} from "./lunaImageAnnotation.logic";

describe("lunaImageAnnotation.logic", () => {
  it("adds numbered pins and boxes, clamps coords, ignores tiny boxes, and renumbers on remove", () => {
    let items = addPinAnnotation([], { id: "p1", x: 1.5, y: -0.2, note: "按钮对齐" });
    items = addBoxAnnotation(items, {
      id: "tiny",
      startX: 0.2,
      startY: 0.2,
      endX: 0.205,
      endY: 0.205,
    });
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({ number: 1, x: 1, y: 0, note: "按钮对齐" });

    items = addBoxAnnotation(items, {
      id: "b1",
      startX: 0.8,
      startY: 0.7,
      endX: 0.3,
      endY: 0.2,
    });
    items = addPinAnnotation(items, { id: "p2", x: 0.4, y: 0.5 });
    items = updateAnnotationNote(items, "b1", "间距太宽");
    expect(items.map((item) => item.number)).toEqual([1, 2, 3]);
    expect(items[1]).toMatchObject({
      kind: "box",
      x: 0.3,
      y: 0.2,
      note: "间距太宽",
    });
    expect((items[1] as { readonly width: number }).width).toBeCloseTo(0.5);
    expect((items[1] as { readonly height: number }).height).toBeCloseTo(0.5);

    items = removeAnnotation(items, "b1");
    expect(items.map((item) => [item.id, item.number])).toEqual([
      ["p1", 1],
      ["p2", 2],
    ]);
  });

  it("formats structured Chinese annotation notes for agent prompts", () => {
    let items = addPinAnnotation([], { id: "p1", x: 0.2, y: 0.3, note: "文案改成中文" });
    items = addBoxAnnotation(items, {
      id: "b1",
      startX: 0.1,
      startY: 0.1,
      endX: 0.5,
      endY: 0.4,
    });

    expect(formatAnnotationNotes([], "shot.png")).toBe("");
    expect(formatAnnotationNotes(items, "shot.png")).toBe(
      "[图片标注: shot.png]\n#1 (图钉) 文案改成中文\n#2 (框选)",
    );
  });
});
