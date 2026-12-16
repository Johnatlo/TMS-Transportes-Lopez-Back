import { describe, expect, test, vi } from "vitest";

// El cuadro importa la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { anioPosible, CLIENTE_FLUJO_LARGO, datosAHeredar, estadoDe, reconocidosCorame, sumarDias } from "./cuadro";
import type { FilaCuadro } from "./cuadro";

type Base = Omit<FilaCuadro, "estado" | "estadoFactura" | "todoPagado" | "estadoAnticipoEmpresa" | "anticipoEmpresaABomba" | "urbano">;

/** Viaje recien cargado; cada prueba cambia lo que necesita. */
function viaje(cambios: Partial<Base> = {}): Base {
  return {
    id: 1,
    fecha: "2026-10-05",
    vehiculoId: 1,
    placa: "SKN250",
    flota: "TERCERO",
    configuracion: "3S3",
    producto: null,
    fleteManual: false,
    tarifasPosibles: [],
    dueno: null,
    conductor: null,
    ruta: null,
    rutaManual: null,
    concepto: null,
    reconocidoDe: null,
    empresa: "CARTONES AMERICA",
    viajeId: 1,
    viajeRemesaId: 1,
    manifiesto: "00006775",
    remesa: "00006775",
    remision: null,
    remisionUrl: null,
    facturaUrl: null,
    pesoKg: 34_000,
    tipoFlete: "KILO",
    tarifaKilo: null,
    valorFijo: null,
    fleteAdicional: null,
    anticipoEmpresa: null,
    anticipoEmpresaFechaPago: null,
    anticipoEmpresaNoAplica: false,
    valorFlete: null,
    fechaDescargue: "2026-10-06",
    estadoPapeles: "EN_RUTA",
    flujoCorame: true,
    esComplete: false,
    valorAcordado: null,
    valorAcordadoManual: null,
    cruceExcedente: false,
    fechaRadicado: null,
    facturado: false,
    facturaNumero: null,
    facturaFecha: null,
    facturaVence: null,
    facturaFechaPago: null,
    fechaPagoSaldo: null,
    venceSaldo: null,
    valorTerceroTon: null,
    valorTerceroFijo: null,
    anticipoTransferencia: null,
    anticipoTransferenciaFecha: null,
    anticipoTransferenciaLink: null,
    fechaEntregaDocsTercero: null,
    cuentaCobroTercero: null,
    aplicaDescuentosTercero: false,
    icaTerceroPorMil: null,
    fechaPagoTerceroProgramada: null,
    revisadoContabilidadPor: null,
    revisadoContabilidadEn: null,
    revisadoGerenciaPor: null,
    revisadoGerenciaEn: null,
    anulado: false,
    totalAnticipos: 0,
    anticiposSinPagar: 0,
    notas: 0,
    ultimaNota: null,
    papelesTiene: null,
    papelesCompletos: null,
    papelesFaltan: null,
    papelesRevisadoEn: null,
    papelesRevisadoPor: null,
    pesoFacturadoKg: null,
    tarifaFleteId: null,
    tarifaFlete: null,
    notaFactura: null,
    enviadoFacturarEn: null,
    ...cambios,
  };
}

describe("estado del viaje en el cuadro (los colores del Excel)", () => {
  test("recien cargado: en proceso (blanco)", () => {
    expect(estadoDe(viaje()).estado).toBe("EN_RUTA");
  });

  test("descargo y los papeles no estan radicados: sin radicar (morado)", () => {
    for (const papeles of ["DESCARGADO", "CONDUCTOR", "PARQUEADERO", "OFICINA"] as const) {
      expect(estadoDe(viaje({ estadoPapeles: papeles })).estado).toBe("SIN_RADICAR");
    }
  });

  test("papeles radicados en el cliente (verde)", () => {
    expect(estadoDe(viaje({ estadoPapeles: "RADICADO" })).estado).toBe("RADICADO");
  });

  test("CORAME: radicados es el ultimo paso de los papeles", () => {
    expect(estadoDe(viaje({ estadoPapeles: "RADICADOS" })).estado).toBe("RADICADOS");
  });

  test("facturar no borra el estado de los papeles: son dos estados aparte", () => {
    const facturado = estadoDe(viaje({ estadoPapeles: "RADICADOS", facturaNumero: "TL 1", facturaFecha: "2026-10-14" }));
    expect(facturado).toEqual({ estado: "RADICADOS", estadoFactura: "FACTURADO", todoPagado: false });
    expect(estadoDe(viaje({ estadoPapeles: "CONDUCTOR", facturado: true }))).toMatchObject({
      estado: "SIN_RADICAR",
      estadoFactura: "FACTURADO_SIN_DATOS",
    });
    expect(estadoDe(viaje({ estadoPapeles: "RADICADO" })).estadoFactura).toBe("SIN_FACTURAR");
  });

  test("facturado sin numero ni fecha (azul)", () => {
    expect(estadoDe(viaje({ estadoPapeles: "RADICADO", facturado: true })).estadoFactura).toBe("FACTURADO_SIN_DATOS");
  });

  test("facturado solo con numero Y fecha de factura, aunque no se haya marcado", () => {
    expect(estadoDe(viaje({ facturaNumero: "7400", facturaFecha: "2026-10-12" })).estadoFactura).toBe("FACTURADO");
    expect(estadoDe(viaje({ facturado: true, facturaNumero: "7400" })).estadoFactura).toBe("FACTURADO_SIN_DATOS");
    expect(estadoDe(viaje({ facturaFecha: "2026-10-12" })).estadoFactura).toBe("FACTURADO_SIN_DATOS");
  });

  test("el cliente pago la factura: todo pagado reemplaza a los demas", () => {
    expect(estadoDe(viaje({ estadoPapeles: "RADICADO", facturaNumero: "7400", facturaFechaPago: "2026-11-05" })).estado).toBe("PAGADO");
  });

  test("anulado gana sobre todo lo demas", () => {
    expect(estadoDe(viaje({ anulado: true, facturaFechaPago: "2026-11-05" }))).toMatchObject({ estado: "ANULADO", todoPagado: false });
  });
});

describe("todo pagado (amarillo)", () => {
  test("solo cuando el cliente le pago la factura a la empresa", () => {
    expect(estadoDe(viaje({ facturaNumero: "7400", facturaFecha: "2026-10-12" })).todoPagado).toBe(false);
    expect(estadoDe(viaje({ facturaNumero: "7400", facturaFecha: "2026-10-12", facturaFechaPago: "2026-11-05" })).todoPagado).toBe(true);
  });

  test("no depende del saldo del tercero ni de los anticipos de bomba", () => {
    const pagada = { facturaFechaPago: "2026-11-05", flota: "TERCERO" as const, fechaPagoSaldo: null };
    expect(estadoDe(viaje(pagada)).todoPagado).toBe(true);
    expect(estadoDe(viaje({ ...pagada, totalAnticipos: 2_200_000, anticiposSinPagar: 1 })).todoPagado).toBe(true);
  });
});

describe("pago a terceros y flujo de papeles", () => {
  test("el saldo del tercero vence 15 dias despues del descargue", () => {
    expect(sumarDias("2026-10-06", 15)).toBe("2026-10-21");
    expect(sumarDias("2026-10-20", 15)).toBe("2026-11-04"); // cambio de mes
  });

  test("solo CORAME / Cartones America pasan por parqueadero y oficina", () => {
    expect(CLIENTE_FLUJO_LARGO.test("CARTONES AMERICA")).toBe(true);
    expect(CLIENTE_FLUJO_LARGO.test("CORAME URBANO")).toBe(true);
    expect(CLIENTE_FLUJO_LARGO.test("corame")).toBe(true);
    expect(CLIENTE_FLUJO_LARGO.test("TP FORMULADOS")).toBe(false);
  });
});

describe("manifiesto anulado y vuelto a expedir: que hereda la fila nueva", () => {
  const nueva = { estadoPapeles: "EN_RUTA", tipoFlete: "KILO", tarifaKilo: null, valorFijo: null, remision: null, facturado: 0 };

  test("pasa lo diligenciado en la anulada a los campos vacios de la nueva", () => {
    const anulada = {
      remision: "1300",
      tipoFlete: "FIJO",
      valorFijo: 945_900,
      tarifaKilo: null,
      estadoPapeles: "OFICINA",
      facturado: 1,
      facturaNumero: "7400",
      facturaFecha: "2026-10-07",
    };
    expect(datosAHeredar(anulada, nueva)).toEqual({
      remision: "1300",
      valorFijo: 945_900,
      tipoFlete: "FIJO",
      estadoPapeles: "OFICINA",
      facturado: 1,
      facturaNumero: "7400",
      facturaFecha: "2026-10-07",
    });
  });

  test("nunca pisa lo que la nueva ya tiene", () => {
    const yaDiligenciada = { ...nueva, remision: "2000", tarifaKilo: 122.25, estadoPapeles: "RADICADO" };
    const anulada = { remision: "1300", tipoFlete: "FIJO", valorFijo: 945_900, estadoPapeles: "OFICINA" };
    expect(datosAHeredar(anulada, yaDiligenciada)).toEqual({});
  });

  test("una anulada sin nada diligenciado no cambia nada", () => {
    expect(datosAHeredar({ ...nueva }, nueva)).toEqual({});
  });

  test("el adicional por clientes (POR / POR3) pasa junto con la tarifa", () => {
    const anulada = { tipoFlete: "KILO", tarifaKilo: 195, valorFijo: null, fleteAdicional: 300_000 };
    expect(datosAHeredar(anulada, nueva)).toEqual({ tipoFlete: "KILO", tarifaKilo: 195, fleteAdicional: 300_000 });
  });
});

describe("reconocidos de Cartones America", () => {
  test("4 o mas clientes: 2 toneladas; menos de 32.000 kg: lo que falta", () => {
    expect(reconocidosCorame({ clientes: 4, pesoKg: 32_000 })).toEqual([{ tipo: "MAS4", pesoKg: 2_000 }]);
    expect(reconocidosCorame({ clientes: 1, pesoKg: 31_000 })).toEqual([{ tipo: "COMPLETA32", pesoKg: 1_000 }]);
    // Los dos a la vez (manifiesto 00006852 tenia 3 clientes y 30.362 kg).
    expect(reconocidosCorame({ clientes: 5, pesoKg: 30_362 })).toEqual([
      { tipo: "MAS4", pesoKg: 2_000 },
      { tipo: "COMPLETA32", pesoKg: 1_638 },
    ]);
  });

  test("los 32.000 kg son solo de tractomula: un camion de 16 toneladas no se completa", () => {
    expect(reconocidosCorame({ clientes: 1, pesoKg: 15_989, configuracion: "3" })).toEqual([]);
    expect(reconocidosCorame({ clientes: 1, pesoKg: 30_000, configuracion: "3S3" })).toEqual([{ tipo: "COMPLETA32", pesoKg: 2_000 }]);
    expect(reconocidosCorame({ clientes: 4, pesoKg: 15_000, configuracion: "3" })).toEqual([{ tipo: "MAS4", pesoKg: 2_000 }]);
  });

  test("3 clientes y 32.000 kg o mas: nada", () => {
    expect(reconocidosCorame({ clientes: 3, pesoKg: 32_000 })).toEqual([]);
    expect(reconocidosCorame({ clientes: 1, pesoKg: 34_999 })).toEqual([]);
  });
});

describe("años posibles en las fechas", () => {
  test("se rechazan años como 1909 o 2290", () => {
    expect(anioPosible("2026-10-30")).toBe(true);
    expect(anioPosible("1909-10-30")).toBe(false);
    expect(anioPosible("2290-01-01")).toBe(false);
  });
});
