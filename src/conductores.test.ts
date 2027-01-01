import { describe, expect, it } from "vitest";
import { trabajabaEn } from "./conductores";

describe("conductores que salen en la liquidacion aunque no tengan viajes", () => {
  it("trabajaba en el periodo segun su ingreso y su retiro", () => {
    const p = { desde: "2026-11-27", hasta: "2026-12-26" };
    expect(trabajabaEn("2026-01-10", null, p)).toBe(true);
    expect(trabajabaEn("2026-12-20", null, p)).toBe(true);
    expect(trabajabaEn("2026-12-27", null, p)).toBe(false);
    expect(trabajabaEn("2025-05-01", "2026-11-30", p)).toBe(true);
    expect(trabajabaEn("2025-05-01", "2026-11-20", p)).toBe(false);
    expect(trabajabaEn(new Date("2026-02-01T00:00:00Z"), null, p)).toBe(true);
  });
});
