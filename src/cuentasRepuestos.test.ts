import { describe, expect, it } from "vitest";
import { saldosRepuestos } from "./cuentasRepuestos";
import type { CargoRepuesto } from "./cuentasRepuestos";

const A = 1;
const B = 2;
const C = 3;
const cargo = (costo: number, compradorId: number | null, duenos: Array<[number, number]>, que = "LL-0001"): CargoRepuesto => ({
  que,
  fecha: "2026-12-01",
  placa: "JTY219",
  costo,
  compradorId,
  duenos: duenos.map(([socioId, porcentaje]) => ({ socioId, porcentaje })),
});

describe("cuentas entre socios por repuestos", () => {
  it("el dueno del vehiculo le debe al que compro", () => {
    const { saldos } = saldosRepuestos([cargo(1_800_000, A, [[B, 100]])], []);
    expect(saldos).toHaveLength(1);
    expect(saldos[0]).toMatchObject({ deudorId: B, acreedorId: A, cargado: 1_800_000, saldo: 1_800_000 });
  });

  it("en una sociedad, la parte del propio comprador no se cobra", () => {
    const { saldos } = saldosRepuestos(
      [
        cargo(1_000_000, A, [
          [A, 50],
          [C, 50],
        ]),
      ],
      [],
    );
    expect(saldos).toEqual([expect.objectContaining({ deudorId: C, acreedorId: A, saldo: 500_000 })]);
  });

  it("lo que se deben uno al otro se cruza y los pagos se restan", () => {
    const { saldos } = saldosRepuestos(
      [cargo(1_000_000, A, [[B, 100]]), cargo(300_000, B, [[A, 100]], "Filtro")],
      [{ deudorId: B, acreedorId: A, monto: 200_000 }],
    );
    expect(saldos).toEqual([expect.objectContaining({ deudorId: B, acreedorId: A, cargado: 1_000_000, cruzado: 300_000, pagado: 200_000, saldo: 500_000 })]);
  });

  it("si paga de mas, el saldo se voltea", () => {
    const { saldos } = saldosRepuestos([cargo(100_000, A, [[B, 100]])], [{ deudorId: B, acreedorId: A, monto: 150_000 }]);
    expect(saldos[0]).toMatchObject({ deudorId: A, acreedorId: B, saldo: 50_000 });
  });

  it("lo que compro la empresa se le debe a la empresa", () => {
    const { saldos } = saldosRepuestos([cargo(90_000, null, [[A, 100]])], []);
    expect(saldos[0]).toMatchObject({ deudorId: A, acreedorId: null, saldo: 90_000 });
  });

  it("sin participacion registrada queda sin dueno", () => {
    const { saldos, sinDueno } = saldosRepuestos([cargo(400_000, A, []), cargo(100_000, A, [[B, 60]])], []);
    expect(sinDueno.map((s) => s.monto)).toEqual([400_000, 40_000]);
    expect(saldos[0]).toMatchObject({ deudorId: B, saldo: 60_000 });
  });

  it("el comprador que usa lo suyo no genera cuenta", () => {
    expect(saldosRepuestos([cargo(500_000, A, [[A, 100]])], []).saldos).toEqual([]);
  });
});
