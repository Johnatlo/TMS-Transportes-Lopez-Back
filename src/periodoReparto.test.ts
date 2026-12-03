import { describe, expect, test } from "vitest";
import { cierreDe, mesDelReparto, periodoReparto } from "./calculoUtilidades";

describe("periodo del reparto (por el cierre)", () => {
  test("por defecto, como los conductores: del 27 del mes anterior al 26 (tambien en enero)", () => {
    expect(periodoReparto("2026-11")).toEqual({ desde: "2026-10-27", hasta: "2026-11-26" });
    expect(periodoReparto("2027-01")).toEqual({ desde: "2026-12-27", hasta: "2027-01-26" });
  });

  test("con el cierre de un mes cambiado, el siguiente arranca al dia siguiente", () => {
    const cierres = new Map([["2026-11", "2026-11-28"]]);
    expect(periodoReparto("2026-11", cierres)).toEqual({ desde: "2026-10-27", hasta: "2026-11-28" });
    expect(periodoReparto("2026-12", cierres)).toEqual({ desde: "2026-11-29", hasta: "2026-12-26" });
    expect(cierreDe("2026-12", cierres)).toBe("2026-12-26");
  });

  test("el mes del reparto de una fecha", () => {
    expect([mesDelReparto("2026-11-26"), mesDelReparto("2026-11-27"), mesDelReparto("2026-12-31")]).toEqual(["2026-11", "2026-12", "2027-01"]);
    const cierres = new Map([["2026-11", "2026-11-28"]]);
    expect([mesDelReparto("2026-11-28", cierres), mesDelReparto("2026-11-29", cierres)]).toEqual(["2026-11", "2026-12"]);
  });
});
