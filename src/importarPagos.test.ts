import { describe, expect, test, vi } from "vitest";

// El modulo importa la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { clavePago, manifiestoCuadro, numeroManifiesto, proponerPagos } from "./importarPagos";
import type { PagoImportado } from "./importarPagos";
import type { FilaCuadro } from "./cuadro";

/** Una fila del Excel de pagos. */
const pago = (c: Partial<PagoImportado>): PagoImportado => ({
  hoja: "NOV 26",
  fila: 2,
  fecha: "2026-11-01",
  placa: "SWK-973",
  empresa: "ECOAMBIENTAL",
  remision: "1211",
  manifiesto: "00006928",
  pesoKg: 33480,
  flete: 4_156_500,
  anticipoEmpresa: null,
  fechaPagoAnticipo: null,
  anticipoBomba: 2_200_000,
  facturaNumero: "7506",
  facturaFecha: "2026-11-04",
  facturaFechaPago: "2026-11-13",
  fechaPagoSaldo: "2026-11-18",
  ...c,
});

/** Un viaje del cuadro pagos (solo lo que usa la propuesta). */
const viaje = (c: Partial<FilaCuadro>): FilaCuadro =>
  ({
    id: 1,
    anulado: false,
    fecha: "2026-11-01",
    placa: "SWK973",
    empresa: "ECOAMBIENTAL RECICLAJE S.A.S.",
    remision: "1211",
    manifiesto: "00006928",
    pesoKg: 33480,
    valorFlete: 4_156_500,
    anticipoEmpresa: null,
    anticipoEmpresaFechaPago: null,
    facturaNumero: null,
    facturaFecha: null,
    facturaFechaPago: null,
    fechaPagoSaldo: null,
    ...c,
  }) as FilaCuadro;

describe("carga del Excel de pagos", () => {
  test("el numero de manifiesto se compara sin ceros ni sufijos", () => {
    expect([numeroManifiesto("00005171  00005171A 00005171B"), numeroManifiesto(4987), numeroManifiesto(null)]).toEqual([5171, 4987, null]);
  });

  test("varios manifiestos en una celda se guardan compactos (caben en la columna)", () => {
    expect([
      manifiestoCuadro("00005425/00005425A/00005425B/00005425C/00005425D/00005425E"),
      manifiestoCuadro("00005171  00005171A 00005171B"),
      manifiestoCuadro("5375"),
      manifiestoCuadro("00005682A"),
    ]).toEqual(["00005425/A/B/C/D/E", "00005171/A/B", "00005375", "00005682A"]);
  });

  test("un viaje que ya esta: solo se llena lo vacio; lo distinto queda como diferencia", () => {
    const [p] = proponerPagos([pago({})], [viaje({ facturaNumero: "7500" })], new Set());
    expect(p.accion).toBe("COMPLETAR");
    expect(p.cuadroId).toBe(1);
    expect(p.cambios.map((c) => c.campo)).toEqual(["facturaFecha", "facturaFechaPago", "fechaPagoSaldo"]);
    expect(p.diferencias.map((c) => [c.campo, c.enCuadro, c.enExcel])).toEqual([["facturaNumero", "7500", "7506"]]);
  });

  test("el peso distinto no es diferencia (manifiesto vs remision) y el manifiesto se compara por su numero", () => {
    const [p] = proponerPagos([pago({ pesoKg: 31_350, manifiesto: "00006928" })], [viaje({ pesoKg: 34_000, manifiesto: "00006928A" })], new Set());
    expect(p.diferencias).toEqual([]);
  });

  test("sin manifiesto se busca por placa, remision y fecha cercana", () => {
    const [p] = proponerPagos([pago({ manifiesto: null, fecha: "2026-11-02" })], [viaje({ manifiesto: null })], new Set());
    expect([p.accion, p.cuadroId]).toEqual(["COMPLETAR", 1]);
  });

  test("antes de septiembre y sin viaje: se crea como historial; despues, se deja para revisar sin cargar", () => {
    const [vieja, nueva] = proponerPagos([pago({ fecha: "2026-03-01", manifiesto: "5375" }), pago({ manifiesto: "7000", remision: "9" })], [], new Set());
    expect(vieja.accion).toBe("CREAR_HISTORICO");
    expect(nueva.accion).toBe("OMITIR");
    expect(nueva.duda).toMatch(/No se encontro/);
  });

  test("reimportar no duplica lo que ya se creo", () => {
    const p = pago({ fecha: "2026-03-01", manifiesto: "5375" });
    const [r] = proponerPagos([p], [], new Set([clavePago(p)]));
    expect(r.accion).toBe("SIN_CAMBIOS");
  });

  test("un mismo viaje del cuadro no se cruza con dos filas", () => {
    const [a, b] = proponerPagos([pago({}), pago({ fila: 3, fecha: "2026-03-01", manifiesto: null, remision: "1211" })], [viaje({})], new Set());
    expect(a.cuadroId).toBe(1);
    expect(b.cuadroId).toBeNull();
  });
});
