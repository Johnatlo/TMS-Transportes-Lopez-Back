import { describe, expect, test, vi } from "vitest";

// El modulo importa la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { unaFilaPorViaje } from "./conductores";
import type { ViajeConductor } from "./conductores";

/** Una fila de Cuentas conductores (solo lo que usa la union). */
const fila = (c: Partial<ViajeConductor>): ViajeConductor =>
  ({
    cuadroViajeId: 1,
    placa: "SZX880",
    manifiesto: "00006671",
    cliente: "SAENZ HERMANOS",
    remision: "1258336",
    producido: 4_300_000,
    producidoManual: false,
    consolidado: false,
    efectivo: 0,
    combustible: 0,
    transferencia: 0,
    transferenciasGerente: [],
    recibido: 0,
    cuenta: null,
    ...c,
  }) as ViajeConductor;

describe("un viaje con varios clientes es una sola fila en Cuentas conductores", () => {
  test("la fila en 0 no se muestra y sus anticipos van en la que cuenta", () => {
    const r = unaFilaPorViaje([
      fila({ efectivo: 500_000, recibido: 500_000 }),
      fila({ cuadroViajeId: 2, cliente: "CARTONES AMERICA", producido: 0, consolidado: true, combustible: 1_200_000, recibido: 1_200_000 }),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ cuadroViajeId: 1, efectivo: 500_000, combustible: 1_200_000, recibido: 1_700_000 });
    expect(r[0].otrosClientes).toEqual([{ cuadroViajeId: 2, cliente: "CARTONES AMERICA", remision: "1258336" }]);
  });

  test("la cuenta de viaje toma el combustible de todo el viaje (si el ACPM no se escribio a mano) y recalcula el saldo", () => {
    const cuenta = { id: 9, acpm: 0, acpmManual: false, peajes: 300_000, total: 300_000, saldo: 0 } as unknown as ViajeConductor["cuenta"];
    const [r] = unaFilaPorViaje([fila({ cuenta }), fila({ cuadroViajeId: 2, producido: 0, consolidado: true, combustible: 1_000_000, recibido: 1_000_000 })]);
    expect(r.cuenta).toMatchObject({ acpm: 1_000_000, total: 1_300_000 });
  });

  test("si la cuenta de viaje esta en la fila en 0, esa fila lleva el viaje: recibe los anticipos y el producido de la otra", () => {
    const cuenta = { id: 3, acpm: 0, acpmManual: true, otros: 2_000_000, total: 2_000_000, saldo: 0 } as unknown as ViajeConductor["cuenta"];
    const r = unaFilaPorViaje([
      fila({ cuadroViajeId: 1, cliente: "CARTONES AMERICA", combustible: 1_000_000, efectivo: 500_000, recibido: 1_500_000 }),
      fila({ cuadroViajeId: 2, producido: 0, consolidado: true, efectivo: 700_000, recibido: 700_000, cuenta }),
    ]);
    expect(r).toHaveLength(1);
    expect(r[0]).toMatchObject({ cuadroViajeId: 2, producido: 4_300_000, consolidado: false, recibido: 2_200_000 });
    expect(r[0].cuenta).toMatchObject({ total: 2_000_000, saldo: -200_000 });
  });

  test("dos filas del manifiesto, cada una con su cuenta de viaje: siguen aparte (no se pierde lo anotado)", () => {
    const cuenta = (id: number) => ({ id, acpm: 0, acpmManual: true, total: 0, saldo: 0 }) as unknown as ViajeConductor["cuenta"];
    const r = unaFilaPorViaje([fila({ cuenta: cuenta(3) }), fila({ cuadroViajeId: 2, producido: 0, consolidado: true, cuenta: cuenta(4) })]);
    expect(r.map((x) => x.cuadroViajeId)).toEqual([1, 2]);
  });
});
