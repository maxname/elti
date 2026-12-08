import { act, render, renderHook, screen } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { api, type HostSample } from "../lib/api";
import { MonitorDetails, MonitorLine, useHostMonitor } from "./hostMonitor";

const sample: HostSample = { load: 0.25, memoryPercent: 68, disk: { percent: 91, mount: "/vol" }, uptimeSeconds: 123456 };
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("polls once per unique host every 30 seconds, pauses when hidden, and drops disconnected hosts", async () => {
  vi.useFakeTimers();
  let hidden = false;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  const poll = vi.spyOn(api, "hostMonitor").mockResolvedValue(sample);
  const { result, rerender } = renderHook(({ ids }) => useHostMonitor(ids), { initialProps: { ids: ["h", "h"] } });
  await act(async () => {});
  expect(result.current.h).toEqual(sample);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(poll).toHaveBeenCalledTimes(2);
  act(() => {
    hidden = true;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
  });
  expect(poll).toHaveBeenCalledTimes(2);
  await act(async () => {
    hidden = false;
    document.dispatchEvent(new Event("visibilitychange"));
  });
  expect(poll).toHaveBeenCalledTimes(3);
  rerender({ ids: [] });
  expect(result.current.h).toBeUndefined();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(poll).toHaveBeenCalledTimes(3);
});

it("reports missing fields and warns only above 90%", () => {
  const { rerender } = render(<MonitorDetails sample={sample} />);
  expect(screen.getByText("Disk usage is above 90%.")).toBeInTheDocument();
  rerender(<MonitorDetails sample={{ ...sample, memoryPercent: null, disk: { mount: "/vol", percent: 90 } }} />);
  expect(screen.queryByText("Disk usage is above 90%.")).toBeNull();
  expect(screen.getByText("—")).toBeInTheDocument();
  rerender(<MonitorDetails sample={null} />);
  expect(screen.getByText(/Readings unavailable/)).toBeInTheDocument();
});

it("colours only the disk reading when disk usage exceeds 90 percent", () => {
  const { container, rerender } = render(<MonitorLine sample={sample} />);
  expect(container.firstElementChild).toHaveTextContent("Load 0.25 · RAM 68% · ⚠ Disk 91% · Up 1 day");
  expect(container.querySelectorAll(".text-warn")).toHaveLength(1);
  expect(container.querySelector(".text-warn")).toHaveTextContent("Disk 91%");
  expect(screen.getByRole("img", { name: "Disk usage is above 90%." })).toBeInTheDocument();

  rerender(<MonitorLine sample={{ ...sample, disk: { mount: "/", percent: 90 } }} />);
  expect(container.firstElementChild).toHaveTextContent("Disk 90%");
  expect(container.querySelector(".text-warn")).toBeNull();

  rerender(<MonitorLine sample={{ ...sample, disk: null }} />);
  expect(container.firstElementChild).toHaveTextContent("Disk —");
  expect(container.querySelector(".text-warn")).toBeNull();
});

it("is short on a phone: no uptime, each figure whole, and a break only between figures", () => {
  const { container } = render(<MonitorLine sample={sample} compact />);
  const line = container.firstElementChild!;
  // The uptime is not shown, but the line still says it to whoever asks for all of it.
  expect(line.textContent).not.toContain("Up ");
  expect(line.getAttribute("title")).toContain("Up ");
  // Every figure in a box that does not break, with a plain space between them to break at.
  const figures = [...line.children];
  expect(figures.map((figure) => figure.textContent)).toEqual([expect.stringMatching(/^Load .+ ·$/), expect.stringMatching(/^RAM .+ ·$/), expect.stringMatching(/^⚠ Disk /)]);
  for (const figure of figures) expect(figure).toHaveClass("whitespace-nowrap");
  expect([...line.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.textContent)).toEqual([" ", " "]);
  // The disk alone is in the warning's colour.
  expect(figures.map((figure) => figure.classList.contains("text-warn"))).toEqual([false, false, true]);
});
