import { describe, expect, test } from "vitest";
import { casosRevision, indicesRevision, sugerirVuelta } from "./revisionAnticipos";
import type { TramoRevision, ViajeRevision } from "./revisionAnticipos";

let siguiente = 1;
const viaje = (fecha: string, extra: Partial<ViajeRevision> = {}): ViajeRevision => ({
  id: siguiente++,
  placa: "TNB985",
  fecha,
  empresa: "EMPRESA",
  manifiesto: null,
  remision: null,
  anulado: false,
  ...extra,
});
const tramo = (id: number, tanqueoId: number, t: "IDA" | "VUELTA", cuadroViajeId: number | null, fecha: string, valor = 1000000): TramoRevision => ({
  id,
  tanqueoId,
  tramo: t,
  placa: "TNB985",
  cuadroViajeId,
  valor,
  fecha,
  bomba: "CHUZACA",
  deExcel: false,
  vales: 0,
});
const tipos = (c: { tipo: string }[]) => c.map((x) => x.tipo).sort();

describe("sugerencia de la vuelta", () => {
  test("solo hasta 10 dias despues de la ida: un viaje de 50 dias despues no se sugiere", () => {
    const ida = viaje("2026-10-13");
    const lejos = viaje("2026-12-02");
    const tramos = [tramo(1, 1, "IDA", ida.id, "2026-10-13"), tramo(2, 1, "VUELTA", null, "2026-10-13")];
    expect(sugerirVuelta(ida, indicesRevision(tramos, [ida, lejos]), 2)).toBeNull();
  });
  test("prefiere el viaje sin anticipos y se salta el que ya es vuelta de otro", () => {
    const ida = viaje("2026-11-01");
    const conVuelta = viaje("2026-11-02");
    const conIda = viaje("2026-11-03");
    const libre = viaje("2026-11-04");
    const tramos = [
      tramo(1, 1, "IDA", ida.id, "2026-11-01"),
      tramo(2, 1, "VUELTA", null, "2026-11-01"),
      tramo(3, 2, "VUELTA", conVuelta.id, "2026-10-30"),
      tramo(4, 3, "IDA", conIda.id, "2026-11-03", 900000),
    ];
    const ix = indicesRevision(tramos, [ida, conVuelta, conIda, libre]);
    expect(sugerirVuelta(ida, ix, 2)?.id).toBe(libre.id);
    // Sin el libre: el que tiene ida propia (con lo que ya tiene, para avisar), nunca el que ya es vuelta.
    const s = sugerirVuelta(ida, indicesRevision(tramos, [ida, conVuelta, conIda]), 2);
    expect(s?.id).toBe(conIda.id);
    expect(s?.anticipos).toBe(900000);
  });
});

describe("casos para revisar", () => {
  test("vuelta pendiente de mas de 15 dias: muestra la ida y los viajes despues", () => {
    const ida = viaje("2026-10-13", { manifiesto: "00006819" });
    const despues = viaje("2026-10-16");
    const tramos = [tramo(1, 1, "IDA", ida.id, "2026-10-13"), tramo(2, 1, "VUELTA", null, "2026-10-13")];
    const casos = casosRevision(tramos, [ida, despues], "2026-12-09");
    expect(tipos(casos)).toEqual(["VUELTA_PENDIENTE_VIEJA"]);
    expect(casos[0].ida?.manifiesto).toBe("00006819");
    expect(casos[0].candidatos.map((c) => [c.id, c.recomendado])).toEqual([[despues.id, true]]);
    // Reciente (menos de 15 dias): no sale.
    expect(casosRevision(tramos, [ida, despues], "2026-10-20")).toEqual([]);
  });
  test("marcado esta bien asi: no vuelve a salir", () => {
    const ida = viaje("2026-10-13");
    const tramos = [tramo(1, 1, "IDA", ida.id, "2026-10-13"), tramo(2, 1, "VUELTA", null, "2026-10-13")];
    expect(casosRevision(tramos, [ida], "2026-12-09", new Set(["VUELTA_PENDIENTE_VIEJA:2"]))).toEqual([]);
  });
  test("vuelta asignada lejos de la ida, o antes de la ida", () => {
    const ida = viaje("2026-10-01");
    const lejos = viaje("2026-10-30");
    const antes = viaje("2026-09-25");
    expect(tipos(casosRevision([tramo(1, 1, "IDA", ida.id, "2026-10-01"), tramo(2, 1, "VUELTA", lejos.id, "2026-10-01")], [ida, lejos], "2026-12-09"))).toEqual(
      ["VUELTA_LEJANA"],
    );
    expect(tipos(casosRevision([tramo(1, 1, "IDA", ida.id, "2026-10-01"), tramo(2, 1, "VUELTA", antes.id, "2026-10-01")], [ida, antes], "2026-12-09"))).toEqual(
      ["VUELTA_LEJANA"],
    );
  });
  test("vuelta sin ida (se borro la ida) y la ida registrada lejos del tanqueo", () => {
    const v = viaje("2026-09-03");
    const casos = casosRevision([tramo(1, 9, "VUELTA", v.id, "2026-09-03", 2219000), tramo(2, 368, "IDA", v.id, "2026-10-01", 2219000)], [v], "2026-12-09");
    expect(tipos(casos)).toEqual(["IDA_LEJANA", "VUELTA_SIN_IDA"]);
  });
  test("viaje con tres anticipos: marca los del mismo valor", () => {
    const v = viaje("2026-10-13");
    const otro = viaje("2026-10-05");
    const casos = casosRevision(
      [
        tramo(1, 380, "IDA", otro.id, "2026-10-05", 1500000),
        tramo(2, 380, "VUELTA", v.id, "2026-10-05", 200112),
        tramo(3, 256, "IDA", v.id, "2026-10-13", 1200000),
        tramo(4, 359, "IDA", v.id, "2026-10-13", 1200000),
      ],
      [v, otro],
      "2026-12-09",
    );
    expect(tipos(casos)).toEqual(["VIAJE_CON_VARIOS"]);
    expect(casos[0].tramos.map((t) => [t.id, t.igualA])).toEqual([
      [2, null],
      [3, 4],
      [4, 3],
    ]);
  });
  test("posible duplicado: mismo dia y mismo valor (Excel y a mano); no si los dos tienen vale o son de otro dia", () => {
    const a = viaje("2026-11-01");
    const b = viaje("2026-11-03");
    const excel = { ...tramo(1, 1, "IDA", a.id, "2026-11-01", 1300000), deExcel: true };
    const aMano = tramo(2, 2, "IDA", a.id, "2026-11-01", 1300000);
    const casos = casosRevision([excel, aMano], [a], "2026-12-09");
    expect(casos.map((c) => [c.tipo, c.tramos.map((t) => [t.id, t.deExcel])])).toEqual([
      [
        "POSIBLE_DUPLICADO",
        [
          [1, true],
          [2, false],
        ],
      ],
    ]);
    expect(
      casosRevision(
        [
          { ...excel, vales: 1 },
          { ...aMano, vales: 1 },
        ],
        [a],
        "2026-12-09",
      ),
    ).toEqual([]);
    expect(casosRevision([excel, { ...aMano, cuadroViajeId: b.id, fecha: "2026-11-03" }], [a, b], "2026-12-09")).toEqual([]);
    // Dos anticipos del mismo viaje con valores distintos son normales.
    expect(casosRevision([excel, { ...aMano, valor: 200000 }], [a], "2026-12-09")).toEqual([]);
  });
  test("tramo en viaje anulado: propone los viajes de la placa cerca", () => {
    const anulado = viaje("2026-11-10", { anulado: true });
    const bueno = viaje("2026-11-10");
    const casos = casosRevision([tramo(1, 1, "IDA", anulado.id, "2026-11-10")], [anulado, bueno], "2026-12-09");
    expect(tipos(casos)).toEqual(["VIAJE_ANULADO"]);
    expect(casos[0].candidatos.map((x) => [x.id, x.recomendado])).toEqual([[bueno.id, true]]);
  });
});
