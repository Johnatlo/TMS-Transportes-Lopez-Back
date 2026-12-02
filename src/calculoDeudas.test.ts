import { describe, expect, test } from "vitest";
import { dividirAbono, dividirDeuda, movimientosDelMes } from "./calculoDeudas";
import { repartoMes } from "./calculoUtilidades";
import type { Cascada } from "./calculoUtilidades";

describe("deudas de los socios", () => {
  test("se divide por la participacion del socio en cada vehiculo, o en partes iguales, y suma exacto", () => {
    const vehiculos = [
      { vehiculoId: 1, porcentaje: 50 },
      { vehiculoId: 2, porcentaje: 25 },
    ];
    expect(dividirDeuda(3_000_000, vehiculos, "PARTICIPACION")).toEqual([
      { vehiculoId: 1, monto: 2_000_000 },
      { vehiculoId: 2, monto: 1_000_000 },
    ]);
    const iguales = dividirDeuda(1_000_000, [...vehiculos, { vehiculoId: 3, porcentaje: 10 }], "IGUALES");
    expect(iguales.map((p) => p.monto)).toEqual([333_333.34, 333_333.33, 333_333.33]);
  });

  test("por participacion, un vehiculo donde el socio no tiene parte no se puede", () => {
    expect(() => dividirDeuda(100, [{ vehiculoId: 1, porcentaje: 0 }], "PARTICIPACION")).toThrow(/no tiene participacion/);
    expect(() => dividirDeuda(100, [], "IGUALES")).toThrow(/al menos un vehiculo/);
  });

  test("cada abono se divide en la misma proporcion que la deuda", () => {
    const partes = [
      { vehiculoId: 1, monto: 2_000_000 },
      { vehiculoId: 2, monto: 1_000_000 },
    ];
    expect(dividirAbono(900_000, partes)).toEqual([
      { vehiculoId: 1, monto: 600_000 },
      { vehiculoId: 2, monto: 300_000 },
    ]);
  });

  test("en el mes: el aplazado vuelve al fondo y lo descontado sale; los prestamos y pagos directos no lo mueven", () => {
    const m = movimientosDelMes(
      "2026-08",
      { desde: "2026-07-27", hasta: "2026-08-26" },
      [
        { tipo: "APLAZADO", fecha: "2026-08-10", anulada: false, partes: [{ vehiculoId: 1, monto: 500 }] },
        { tipo: "APLAZADO", fecha: "2026-08-12", anulada: true, partes: [{ vehiculoId: 1, monto: 999 }] },
        { tipo: "PRESTAMO", fecha: "2026-08-01", anulada: false, partes: [{ vehiculoId: 2, monto: 700 }] },
        { tipo: "APLAZADO", fecha: "2026-09-01", anulada: false, partes: [{ vehiculoId: 1, monto: 50 }] },
      ],
      [
        { tipo: "REPARTO", mes: "2026-08", partes: [{ vehiculoId: 2, monto: 200 }] },
        { tipo: "PAGO", mes: null, partes: [] },
        { tipo: "REPARTO", mes: "2026-09", partes: [{ vehiculoId: 2, monto: 1 }] },
      ],
    );
    expect(m.get(1)).toEqual({ aplazado: 500, descontado: 0 });
    expect(m.get(2)).toEqual({ aplazado: 0, descontado: 200 });
  });

  test("el fondo del vehiculo suma el aplazado y resta lo descontado antes de repartir", () => {
    const cascada = { vehiculoId: 1, utilidad: 1_000 } as Cascada;
    const r = repartoMes({
      lista: [cascada],
      fondos: new Map([[1, { base: 0, saldoAnterior: 100 }]]),
      liquidado: new Map(),
      repartimos: new Map([[1, 0]]),
      participaciones: [],
      partidas: [],
      desde: "2026-08-01",
      hasta: "2026-08-31",
      receptor: new Map(),
      gmfPorMil: 4,
      deudas: new Map([[1, { aplazado: 300, descontado: 50 }]]),
    });
    expect(r.fondos[0]).toMatchObject({ aplazado: 300, descontado: 50, antesDeRepartir: 1_350, saldoFinal: 1_350 });
  });
});
