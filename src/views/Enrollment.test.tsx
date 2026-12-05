import { fireEvent, render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useStore } from "../lib/store";
import { macList } from "../test/environments";
import { Enrollment } from "./ModernKeys";

it("launches the chosen FIDO enrolment in a discovered local shell", () => {
  const previous = useStore.getState();
  const openTerminal = vi.fn();
  const close = vi.fn();
  const overlay = document.createElement("div");
  overlay.id = "overlay";
  document.body.append(overlay);
  try {
    useStore.setState({ environments: macList(), openTerminal });
    render(<Enrollment close={close} />);
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "ecdsa-sk" } });
    for (const option of screen.getAllByRole("checkbox")) fireEvent.click(option);
    fireEvent.click(screen.getByRole("button", { name: /Run in terminal/ }));
    expect(close).toHaveBeenCalledOnce();
    expect(openTerminal).toHaveBeenCalledWith(null, "ssh-keygen -t ecdsa-sk -O resident -O verify-required", expect.objectContaining({ group: "local" }));
  } finally {
    overlay.remove();
    useStore.setState(previous);
  }
});
