import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import { act, render } from "../../../test/render";
import { LunaImageAnnotatorDialog } from "./LunaImageAnnotatorDialog";

const ONE_PIXEL_PNG =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=";

it("adds numbered pin note and exports annotated PNG via onApply", async () => {
  const onApply = vi.fn();
  const onOpenChange = vi.fn();

  await using _screen = await render(
    <LunaImageAnnotatorDialog
      open
      onOpenChange={onOpenChange}
      imageUrl={ONE_PIXEL_PNG}
      imageName="mock.png"
      onApply={onApply}
    />,
  );

  const canvas = page.getByTestId("luna-annotation-canvas");
  await expect.element(canvas).toBeVisible();
  await userEvent.click(canvas);

  const noteInput = page.getByRole("textbox", { name: "标注 #1 备注" });
  await expect.element(noteInput).toBeVisible();
  await userEvent.fill(noteInput, "按钮再靠右 8px");
  const applyButton = page
    .getByRole("button", { name: "添加到输入框" })
    .element() as HTMLButtonElement;
  await act(() => {
    applyButton.click();
  });

  await vi.waitFor(() => expect(onApply).toHaveBeenCalledTimes(1));
  const payload = onApply.mock.calls[0]![0] as { readonly file: File; readonly noteText: string };
  expect(payload.file.name).toBe("mock-annotated.png");
  expect(payload.file.type).toBe("image/png");
  expect(payload.noteText).toContain("#1 (图钉) 按钮再靠右 8px");
  expect(onOpenChange).toHaveBeenCalledWith(false);
});
