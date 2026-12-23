import { describe, expect, it } from "vitest";
import { kmEntre, numeroLlanta, posicionValida, validarCompra } from "./inventario";

describe("inventario", () => {
  it("numera las llantas LL-0001", () => {
    expect([numeroLlanta(1), numeroLlanta(37), numeroLlanta(12345)]).toEqual(["LL-0001", "LL-0037", "LL-12345"]);
  });

  it("km rodados entre dos lecturas del odometro", () => {
    expect(kmEntre(100_000, 112_345)).toBe(12_345);
    expect(kmEntre(null, 5)).toBeNull();
    expect(kmEntre(10, null)).toBeNull();
    expect(kmEntre(500, 400)).toBeNull();
  });

  it("valida una compra de llantas y de repuestos", () => {
    const c = validarCompra({
      tipo: "llanta",
      fecha: "2026-12-01",
      descripcion: " Michelin ",
      referencia: "295/80R22.5",
      cantidad: 12,
      costoUnitario: "1850000",
      socioId: "3",
    });
    expect(c).toMatchObject({ tipo: "LLANTA", descripcion: "Michelin", cantidad: 12, costoUnitario: 1_850_000, socioId: 3 });
    expect(validarCompra({ tipo: "REPUESTO", fecha: "2026-12-01", descripcion: "Filtro de aceite", cantidad: 4, socioId: "" }).socioId).toBeNull();
    expect(() => validarCompra({ tipo: "LLANTA", descripcion: "", cantidad: 2 })).toThrow("marca");
    expect(() => validarCompra({ tipo: "REPUESTO", descripcion: "Filtro", cantidad: 0 })).toThrow("cantidad");
    expect(() => validarCompra({ tipo: "OTRO", descripcion: "x", cantidad: 1 })).toThrow();
    expect(() => validarCompra({ tipo: "LLANTA", descripcion: "x", cantidad: 1, fecha: "2999-01-01" })).toThrow("futura");
  });

  it("posiciones de llanta validas", () => {
    expect(posicionValida("llanta-16")).toBe("llanta-16");
    expect(() => posicionValida("llanta-0")).toThrow();
    expect(() => posicionValida("radiador")).toThrow();
  });
});
