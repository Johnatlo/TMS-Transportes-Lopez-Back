import { describe, expect, it } from "vitest";
import { aplicarPago, calcularRetenciones, edadDeuda, estadoFactura, valoresFactura, vencimientoDe } from "./retenciones";
import type { ConceptoRetencion } from "./retenciones";

const compras: ConceptoRetencion = {
  id: 1,
  nombre: "Compras",
  tarifaRetefuente: 2.5,
  baseMinima: 500_000,
  tarifaReteIva: 15,
  aplicaReteIva: true,
  tarifaReteIca: 4.14,
  baseMinimaIca: 500_000,
  activo: true,
};
const responsable = { responsableIva: true, autorretenedor: false, aplicaReteIca: true };

describe("calcularRetenciones", () => {
  it("la retefuente va sobre el subtotal sin IVA", () => {
    const r = calcularRetenciones(1_000_000, 190_000, compras, responsable);
    expect(r.retefuente).toBe(25_000);
    expect(r.reteiva).toBe(28_500);
    expect(r.reteica).toBe(4_140);
  });

  it("por debajo de la base minima (sin IVA) no se retiene, aunque con IVA la pase", () => {
    // 450.000 + IVA = 535.500: la base se mira sin IVA.
    const r = calcularRetenciones(450_000, 85_500, compras, responsable);
    expect(r).toMatchObject({ retefuente: 0, reteiva: 0, reteica: 0 });
    expect(r.motivos.retefuente).toContain("base");
  });

  it("justo en la base si se retiene", () => {
    expect(calcularRetenciones(500_000, 95_000, compras, responsable).retefuente).toBe(12_500);
  });

  it("al autorretenedor no se le retiene la fuente, pero si el IVA y el ICA", () => {
    const r = calcularRetenciones(1_000_000, 190_000, compras, { ...responsable, autorretenedor: true });
    expect(r.retefuente).toBe(0);
    expect(r.reteiva).toBe(28_500);
    expect(r.reteica).toBe(4_140);
  });

  it("sin ReteIVA si el proveedor no es responsable de IVA o el concepto no la lleva", () => {
    expect(calcularRetenciones(1_000_000, 190_000, compras, { ...responsable, responsableIva: false }).reteiva).toBe(0);
    expect(calcularRetenciones(1_000_000, 190_000, { ...compras, aplicaReteIva: false }, responsable).reteiva).toBe(0);
  });

  it("sin ReteICA si el proveedor no la lleva o el concepto no tiene tarifa", () => {
    expect(calcularRetenciones(1_000_000, 0, compras, { ...responsable, aplicaReteIca: false }).reteica).toBe(0);
    expect(calcularRetenciones(1_000_000, 0, { ...compras, tarifaReteIca: 0 }, responsable).reteica).toBe(0);
  });

  it("sin concepto no hay retenciones", () => {
    expect(calcularRetenciones(1_000_000, 190_000, null, responsable)).toMatchObject({ retefuente: 0, reteiva: 0, reteica: 0 });
  });
});

describe("valores y estado de la factura", () => {
  it("el gasto es el total y al proveedor se le paga el total menos retenciones", () => {
    expect(valoresFactura({ subtotal: 1_000_000, iva: 190_000, retefuente: 25_000, reteiva: 28_500, reteica: 4_140 })).toEqual({
      total: 1_190_000,
      neto: 1_132_360,
    });
  });

  it("estado segun lo pagado y el vencimiento", () => {
    const f = { anulada: false, neto: 100, pagado: 0, vencimiento: "2026-12-10" };
    expect(estadoFactura(f, "2026-12-01")).toBe("PENDIENTE");
    expect(estadoFactura({ ...f, pagado: 40 }, "2026-12-01")).toBe("PARCIAL");
    expect(estadoFactura({ ...f, pagado: 40 }, "2026-12-11")).toBe("VENCIDA");
    expect(estadoFactura({ ...f, pagado: 100 }, "2026-12-11")).toBe("PAGADA");
    expect(estadoFactura({ ...f, anulada: true }, "2026-12-11")).toBe("ANULADA");
  });

  it("edad de la deuda por dias de vencida", () => {
    expect(edadDeuda("2026-12-10", "2026-12-10")).toBe("POR_VENCER");
    expect(edadDeuda("2026-12-10", "2026-12-11")).toBe("D1_30");
    expect(edadDeuda("2026-10-01", "2026-12-01")).toBe("D61_90");
    expect(edadDeuda("2026-01-01", "2026-12-01")).toBe("MAS_90");
  });

  it("vencimiento = fecha + dias de credito", () => {
    expect(vencimientoDe("2026-11-20", 30)).toBe("2026-12-20");
    expect(vencimientoDe("2026-11-20", 0)).toBe("2026-11-20");
  });
});

describe("aplicarPago", () => {
  it("abona primero a la que vence antes y no se pasa del saldo", () => {
    const r = aplicarPago(150, [
      { id: 2, vencimiento: "2026-12-20", saldo: 100 },
      { id: 1, vencimiento: "2026-12-01", saldo: 100 },
    ]);
    expect(r).toEqual({
      aplicado: [
        { id: 1, valor: 100 },
        { id: 2, valor: 50 },
      ],
      sobrante: 0,
    });
  });

  it("devuelve lo que sobra si el pago es mayor que la deuda", () => {
    expect(aplicarPago(300, [{ id: 1, vencimiento: "2026-12-01", saldo: 100 }]).sobrante).toBe(200);
  });
});
