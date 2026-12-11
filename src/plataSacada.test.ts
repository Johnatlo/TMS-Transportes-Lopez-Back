import { describe, expect, test } from "vitest";
import { armarPlataSacada, enSociedadConMauricio } from "./plataSacada";
import type { DatosPlataSacada } from "./plataSacada";

// Socios: 1 CELSO, 2 MAURICIO LOPEZ, 3 EDWIN. Carros: 10 SZX826 (CELSO 100 %), 20 SZX880 (MAURICIO 50 % + EDWIN 50 %),
// 30 XJB207 (CELSO 50 % + EDWIN 50 %, sin MAURICIO).
const datos = (): DatosPlataSacada => ({
  viajes: [
    {
      vehiculoId: 10,
      placa: "SZX826",
      fechaPago: "2026-11-05",
      fechaViaje: "2026-11-01",
      saldo: 3_919_056,
      remision: "6934",
      manifiesto: "7001",
      cliente: "RECOLAM",
    },
    { vehiculoId: 10, placa: "SZX826", fechaPago: "2026-12-02", fechaViaje: "2026-11-20", saldo: 1_000_000, remision: null, manifiesto: null, cliente: "X" },
    { vehiculoId: 20, placa: "SZX880", fechaPago: "2026-11-06", fechaViaje: "2026-11-02", saldo: 2_000_000, remision: null, manifiesto: null, cliente: "Y" },
    { vehiculoId: 30, placa: "XJB207", fechaPago: "2026-11-07", fechaViaje: "2026-11-03", saldo: 3_000_000, remision: null, manifiesto: null, cliente: "Z" },
  ],
  liquidaciones: [
    { id: 1, fecha: "2026-11-15", nombre: "SOCIEDAD", pagado: 1_000_000, filas: [{ placa: "SZX-880", saldo: 1_500_000 }] },
    // Un carro que no esta en sociedad con MAURICIO: su liquidacion no cuenta (cuentan sus viajes pagados).
    { id: 2, fecha: "2026-11-16", nombre: "CELSO", pagado: 500_000, filas: [{ placa: "SZX826", saldo: 500_000 }] },
  ],
  pagos: [
    { socioId: 1, fecha: "2026-11-12", monto: 5_000_000, nota: "Reparto de octubre", soporteUrl: "https://drive/x" },
    { socioId: 1, fecha: "2026-11-20", monto: -200_000, nota: "Devolvio", soporteUrl: null },
    { socioId: 2, fecha: "2026-11-12", monto: 9_000_000, nota: null, soporteUrl: null },
  ],
  prestamos: [
    {
      socioId: 1,
      fecha: "2026-11-20",
      monto: 2_000_000,
      descripcion: "Adelanto",
      partes: [
        { vehiculoId: 10, monto: 1_200_000 },
        { vehiculoId: 30, monto: 800_000 },
      ],
    },
  ],
  gastosPropios: [
    { socioId: 1, fecha: "2026-11-30", monto: 300_000, descripcion: "Seguro de la moto", categoria: "SEGUROS", soporteUrl: null },
    { socioId: 1, fecha: "2026-11-30", monto: -50_000, descripcion: "Reintegro", categoria: "OTROS", soporteUrl: null },
  ],
  participaciones: [
    { vehiculoId: 10, socioId: 1, porcentaje: 100, desde: "2000-01-01", hasta: null },
    { vehiculoId: 20, socioId: 2, porcentaje: 50, desde: "2026-01-01", hasta: null },
    { vehiculoId: 20, socioId: 3, porcentaje: 50, desde: "2026-01-01", hasta: null },
    { vehiculoId: 30, socioId: 1, porcentaje: 50, desde: "2026-01-01", hasta: null },
    { vehiculoId: 30, socioId: 3, porcentaje: 50, desde: "2026-01-01", hasta: null },
  ],
  socios: new Map([
    [1, "CELSO LOPEZ"],
    [2, "MAURICIO LOPEZ CUENCA"],
    [3, "EDWIN"],
  ]),
  placas: new Map([
    [10, "SZX826"],
    [20, "SZX880"],
    [30, "XJB207"],
  ]),
  vehiculoDePlaca: (p) => ({ SZX826: 10, SZX880: 20, XJB207: 30 })[p.replace(/[^A-Z0-9]/g, "")],
});

describe("plata que saco", () => {
  test("sociedad con MAURICIO: mas de un socio y uno es MAURICIO", () => {
    const d = datos();
    expect(enSociedadConMauricio(d, 20, "2026-11-10")).toBe(true);
    expect(enSociedadConMauricio(d, 30, "2026-11-10")).toBe(false);
    expect(enSociedadConMauricio(d, 10, "2026-11-10")).toBe(false);
  });

  test("por socio: viajes por su participacion, pagos, prestamos y gastos propios, en orden de fecha", () => {
    const r = armarPlataSacada(datos(), { socioId: 1 }, "2026-11-01", "2026-11-30");
    expect(r.movimientos.map((m) => [m.fecha, m.tipo, m.placa, m.valor, m.porcentaje])).toEqual([
      ["2026-11-05", "VIAJE", "SZX826", 3_919_056, null],
      ["2026-11-07", "VIAJE", "XJB207", 1_500_000, 50],
      ["2026-11-12", "PAGO_CUENTA", null, 5_000_000, null],
      ["2026-11-20", "PAGO_CUENTA", null, -200_000, null],
      ["2026-11-20", "PRESTAMO", null, 2_000_000, null],
      ["2026-11-30", "GASTO_PROPIO", null, 300_000, null],
      ["2026-11-30", "GASTO_PROPIO", null, -50_000, null],
    ]);
    expect(r.movimientos[0].detalle).toBe("Remisión 6934 · Manifiesto 7001 · RECOLAM · viaje del 01/11/2026");
    expect(r.movimientos[1].valorCompleto).toBe(3_000_000);
    expect(r.totales.map((t) => [t.tipo, t.cantidad, t.valor])).toEqual([
      ["VIAJE", 2, 5_419_056],
      ["PAGO_CUENTA", 2, 4_800_000],
      ["PRESTAMO", 1, 2_000_000],
      ["GASTO_PROPIO", 2, 250_000],
    ]);
    expect(r.total).toBe(5_419_056 + 4_800_000 + 2_000_000 + 250_000);
  });

  test("carro en sociedad con MAURICIO: no cuentan sus viajes pagados sino las liquidaciones, por participacion", () => {
    const r = armarPlataSacada(datos(), { socioId: 3 }, "2026-11-01", "2026-11-30");
    expect(r.movimientos.map((m) => [m.tipo, m.placa, m.valor])).toEqual([
      ["VIAJE", "XJB207", 1_500_000],
      ["LIQUIDACION", "SZX880", 500_000],
    ]);
  });

  test("por carro: viajes, liquidaciones y su parte de los prestamos; sin pagos de cuenta ni gastos propios", () => {
    const r = armarPlataSacada(datos(), { vehiculoId: 10 }, "2026-11-01", "2026-11-30");
    expect(r.movimientos.map((m) => [m.tipo, m.valor, m.porcentaje])).toEqual([
      ["VIAJE", 3_919_056, null],
      ["PRESTAMO", 1_200_000, null],
    ]);
    expect(r.movimientos[1].detalle).toBe("Adelanto (CELSO LOPEZ)");
    const sociedad = armarPlataSacada(datos(), { vehiculoId: 20 }, "2026-11-01", "2026-11-30");
    expect(sociedad.movimientos.map((m) => [m.tipo, m.valor])).toEqual([["LIQUIDACION", 1_000_000]]);
  });

  test("el rango de fechas incluye los extremos y deja fuera lo demas", () => {
    const r = armarPlataSacada(datos(), { vehiculoId: 10 }, "2026-11-05", "2026-11-05");
    expect(r.movimientos).toHaveLength(1);
    expect(armarPlataSacada(datos(), { vehiculoId: 10 }, "2026-12-01", "2026-12-31").total).toBe(1_000_000);
  });
});
