import { describe, expect, test } from "vitest";
import { estaRepartido, primerDiaLibre, viajesBloqueados } from "./proteccionMeses";

describe("meses congelados (cerrados, reparto aprobado, nomina aprobada, liquidacion pagada)", () => {
  const congelados = new Set(["2026-09", "2026-10"]);
  test("una vigencia que cae en un mes congelado (o antes) no se deja: debe empezar el 1 del mes siguiente al ultimo", () => {
    expect(primerDiaLibre(congelados, "2026-10-15")).toBe("2026-11-01");
    expect(primerDiaLibre(congelados, "2026-08-01")).toBe("2026-11-01");
    expect(primerDiaLibre(new Set(["2026-12"]), "2026-12-05")).toBe("2027-01-01");
  });
  test("desde el mes siguiente al ultimo congelado, libre", () => {
    expect(primerDiaLibre(congelados, "2026-11-01")).toBeNull();
    expect(primerDiaLibre(new Set(), "2020-01-01")).toBeNull();
  });
  test("fletes conductor: una liquidacion pagada solo protege los viajes de ese conductor", () => {
    const v = (fecha: string, empleadoId: number | null, mesConductor = fecha.slice(0, 7)) => ({ fecha, empleadoId, mesConductor });
    const c = { mesesCerrados: new Set(["2026-09"]), nominasAprobadas: [{ desde: "2026-07-01", hasta: "2026-07-31" }], liquidados: new Set(["7|2026-11"]) };
    // El caso real: Ferney y Jose liquidados en noviembre no deben impedir corregir el viaje del XJB-207 (otro conductor).
    expect(viajesBloqueados([v("2026-11-21", 9)], c)).toEqual([]);
    expect(viajesBloqueados([v("2026-11-21", 7)], c).map((b) => b.motivo)).toEqual(["su conductor ya se liquido"]);
    expect(viajesBloqueados([v("2026-09-10", null)], c).map((b) => b.motivo)).toEqual(["mes cerrado en Gastos"]);
    expect(viajesBloqueados([v("2026-07-15", 9)], c).map((b) => b.motivo)).toEqual(["nomina aprobada"]);
    // El 27 de octubre ya es de la liquidacion de noviembre.
    expect(viajesBloqueados([v("2026-10-27", 7, "2026-11")], c).length).toBe(1);
  });
});

describe("el reparto va aparte del cierre", () => {
  test("una matriz queda libre al dia siguiente del fin del periodo repartido, no del mes", () => {
    expect(primerDiaLibre(new Set(), "2026-11-26", ["2026-11-26"])).toBe("2026-11-27");
    expect(primerDiaLibre(new Set(), "2026-11-27", ["2026-11-26"])).toBeNull();
    expect(primerDiaLibre(new Set(["2026-11"]), "2026-09-01", ["2026-11-26"])).toBe("2026-12-01");
  });
  test("un carro repartido no bloquea a los demas; el mes completo si", () => {
    const r = { completos: new Set(["2026-10"]), carros: new Set(["2026-11|33"]) };
    expect([estaRepartido(r, "2026-11", [33]), estaRepartido(r, "2026-11", [42, 33])]).toEqual([true, true]);
    expect([estaRepartido(r, "2026-11", [42]), estaRepartido(r, "2026-11", [null]), estaRepartido(r, "2026-12", [33])]).toEqual([false, false, false]);
    expect(estaRepartido(r, "2026-10", [42])).toBe(true);
  });
  test("fletes conductor: solo los viajes del carro repartido", () => {
    const v = (vehiculoId: number) => ({ fecha: "2026-11-05", empleadoId: null, mesConductor: "2026-11", vehiculoId });
    const b = viajesBloqueados([v(33), v(42)], {
      mesesCerrados: new Set(),
      nominasAprobadas: [],
      liquidados: new Set(),
      repartido: (x) => x.vehiculoId === 33,
    });
    expect(b.map((x) => x.viaje.vehiculoId)).toEqual([33]);
  });
});

describe("viajesBloqueados con liquidacion por carro", () => {
  test("solo bloquea los viajes del carro liquidado", () => {
    const viajes = [
      { fecha: "2026-11-05", empleadoId: 22, mesConductor: "2026-11", vehiculoId: 45 },
      { fecha: "2026-11-20", empleadoId: 22, mesConductor: "2026-11", vehiculoId: 88 },
    ];
    const r = viajesBloqueados(viajes, { mesesCerrados: new Set(), nominasAprobadas: [], liquidados: new Set(["22|2026-11|45"]) });
    expect(r.map((x) => x.viaje.vehiculoId)).toEqual([45]);
  });
});
