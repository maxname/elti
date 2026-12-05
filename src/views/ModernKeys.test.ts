import { expect, it } from "vitest";
import { enrollmentCommand } from "./ModernKeys";

it("requests only the FIDO options the user chose", () => {
  expect(enrollmentCommand("ed25519-sk", true, true)).toBe("ssh-keygen -t ed25519-sk -O resident -O verify-required");
  expect(enrollmentCommand("ecdsa-sk", false, false)).toBe("ssh-keygen -t ecdsa-sk");
});
