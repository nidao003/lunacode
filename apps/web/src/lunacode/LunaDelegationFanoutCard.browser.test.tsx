import "~/index.css";

import { expect, it } from "vite-plus/test";
import { render } from "../../test/render";
import { LunaDelegationFanoutPanel, LunaDelegationMiniProgress } from "./LunaDelegationFanoutCard";

it("renders fan-out topology edges and stops pulse animations when settled", async () => {
  const activeAgents = [
    { item: { id: "sub-1" }, status: "completed" as const },
    { item: { id: "sub-2" }, status: "running" as const },
  ];

  await using screen = await render(
    <div>
      <LunaDelegationMiniProgress agents={activeAgents} />
      <LunaDelegationFanoutPanel agents={activeAgents}>
        <div>child 1</div>
        <div>child 2</div>
      </LunaDelegationFanoutPanel>
    </div>,
  );

  expect(screen.container.querySelectorAll("[data-luna-fanout-edge]")).toHaveLength(2);
  expect(
    screen.container
      .querySelector('[data-luna-fanout-panel="true"]')
      ?.getAttribute("data-luna-fanout-active"),
  ).toBe("true");
  expect(screen.container.querySelector('[data-luna-fanout-hub-pulse="true"]')).not.toBeNull();

  const settledAgents = [
    { item: { id: "sub-1" }, status: "completed" as const },
    { item: { id: "sub-2" }, status: "failed" as const },
  ];

  await screen.rerender(
    <div>
      <LunaDelegationMiniProgress agents={settledAgents} />
      <LunaDelegationFanoutPanel agents={settledAgents}>
        <div>child 1</div>
        <div>child 2</div>
      </LunaDelegationFanoutPanel>
    </div>,
  );

  expect(
    screen.container
      .querySelector('[data-luna-fanout-panel="true"]')
      ?.getAttribute("data-luna-fanout-active"),
  ).toBe("false");
  expect(screen.container.querySelector('[data-luna-fanout-hub-pulse="true"]')).toBeNull();
});

it("renders single-delegation straight edge, labels, and stops pulse when settled", async () => {
  const singleActive = [{ item: { id: "sub-only" }, status: "running" as const }];

  await using screen = await render(
    <LunaDelegationFanoutPanel agents={singleActive} rowPitchPx={92}>
      <div>single card</div>
    </LunaDelegationFanoutPanel>,
  );

  const panel = screen.container.querySelector('[data-luna-fanout-panel="true"]');
  expect(panel?.getAttribute("data-luna-fanout-single")).toBe("true");
  expect(panel?.getAttribute("data-luna-fanout-active")).toBe("true");
  expect(panel?.textContent).toContain("单次委派");
  expect(panel?.textContent).toContain("主对话");

  const edges = screen.container.querySelectorAll("[data-luna-fanout-edge]");
  expect(edges).toHaveLength(1);
  const edgePath = edges[0]?.getAttribute("d") ?? "";
  expect(edgePath.startsWith("M ")).toBe(true);
  expect(edgePath).toContain(" L ");

  await screen.rerender(
    <LunaDelegationFanoutPanel
      agents={[{ item: { id: "sub-only" }, status: "completed" as const }]}
      rowPitchPx={92}
    >
      <div>single card</div>
    </LunaDelegationFanoutPanel>,
  );

  expect(panel?.getAttribute("data-luna-fanout-active")).toBe("false");
  expect(screen.container.querySelector('[data-luna-fanout-hub-pulse="true"]')).toBeNull();
});
