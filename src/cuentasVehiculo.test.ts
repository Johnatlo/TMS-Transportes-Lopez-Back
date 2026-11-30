import { describe, expect, test, vi } from "vitest";

// Estas pruebas no tocan la base de datos.
vi.mock("./db", () => ({ pool: {} }));

import { calcularLinea } from "./calculoNomina";
import type { ParametrosNomina } from "./calculoNomina";
import { desglosarNomina } from "./cuentasVehiculo";

const P2026: ParametrosNomina = {
  anio: 2026,
  smmlv: 1_750_905,
  auxilioTransporte: 249_095,
  pensionEmpleador: 12,
  saludEmpleador: 0,
  arl: [0.522, 1.044, 2.436, 4.35, 6.96],
  caja: 4,
  prima: 8.33,
  cesantias: 8.33,
  interesesCesantias: 12,
  vacaciones: 4.17,
  saludEmpleado: 4,
  pensionEmpleado: 4,
  limiteNoSalarial: 40,
};

/** Luis Eduardo Romero, noviembre de 2026: minimo, 4 % + 5 %, sin auxilio, ARL IV, 30 dias y $39.257.000 de producido. */
const luis = calcularLinea(
  { salarioBase: null, salarioAdicional: 0, pctSalarial: 4, pctViaticos: 5, auxilio: false, riesgoArl: 4, dias: 30, producido: 39_257_000, ajuste: 0 },
  P2026,
);

describe("desglose de la nomina cargada al vehiculo", () => {
  test("el calculo de Luis da el costo de la pantalla de nomina (6.685.036)", () => {
    expect(Math.round(luis.costoTotal)).toBe(6_685_036);
  });

  test("todo el gasto en el carro: los conceptos y el rojo suman lo cargado (3.532.610)", () => {
    const l = desglosarNomina(3_532_610.4, 3_532_610.4, luis, -3_152_426);
    const de = (k: string) => l.find((x) => x.clave === k)?.monto;
    expect(de("basico")).toBe(1_750_905);
    expect(de("variable")).toBe(1_570_280);
    expect(de("viaticos")).toBe(1_962_850);
    expect(de("pensionEmpleador")).toBe(398_600);
    expect(de("arl")).toBe(144_500);
    expect(de("rojo")).toBe(-3_152_426);
    expect(l.find((x) => x.clave === "otros")).toBeUndefined();
    expect(Math.round(l.reduce((s, x) => s + x.monto, 0) * 100) / 100).toBe(3_532_610.4);
  });

  test("la parte del mes (causado por dias): cada concepto en la misma proporcion y la suma exacta", () => {
    const parte = 3_190_744.19;
    const l = desglosarNomina(parte, 3_532_610.4, luis, -3_152_426);
    expect(Math.round(l.reduce((s, x) => s + x.monto, 0) * 100) / 100).toBe(parte);
    expect(l.find((x) => x.clave === "basico")!.monto).toBeCloseTo((1_750_905 * parte) / 3_532_610.4, 0);
  });

  test("si se excluyeron conceptos del gasto, la diferencia queda aparte y la suma sigue exacta", () => {
    // Solo se cargaron 1.000.000 del costo (sin rojo).
    const l = desglosarNomina(1_000_000, 1_000_000, luis, 0);
    const otros = l.find((x) => x.clave === "otros");
    expect(otros?.monto).toBeLessThan(0);
    expect(Math.round(l.reduce((s, x) => s + x.monto, 0) * 100) / 100).toBe(1_000_000);
  });

  test("sin calculo (liquidaciones viejas): una sola linea", () => {
    expect(desglosarNomina(500_000, 500_000, null, 0)).toEqual([{ clave: "otros", nombre: "Nomina", monto: 500_000 }]);
  });
});
