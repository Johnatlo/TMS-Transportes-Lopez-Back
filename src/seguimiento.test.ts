import { describe, expect, test, vi } from "vitest";

// Estas pruebas no tocan la base de datos.
vi.mock("./db", () => ({ pool: {} }));

import { CLIENTES_ZORRO, esUrbano, estadoAnticipoEmpresa, estadoDe } from "./cuadro";
import type { FilaCuadro } from "./cuadro";
import {
  agruparCartera,
  alertaAnticipoEmpresa,
  alertaFacturaBomba,
  alertasCarteraPorEmpresa,
  alertaFactura,
  alertaFacturacion,
  alertasAnticiposPorEmpresa,
  alertaPapeles,
  alertasDe,
  diasEntre,
  anticipoUsual,
  repartirAnticipoCartera,
  resumirAnticiposEmpresa,
  resumirPorCliente,
  viajesCubiertos,
} from "./seguimiento";

const HOY = "2026-10-10";

/** Viaje de CORAME descargado ayer, papeles con el conductor; cada prueba cambia lo que necesita. */
function fila(cambios: Partial<FilaCuadro> = {}): FilaCuadro {
  const base = {
    id: 1,
    fecha: "2026-10-08",
    vehiculoId: 1,
    placa: "SKN250",
    flota: "TERCERO" as const,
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
    tipoFlete: "KILO" as const,
    tarifaKilo: 100,
    valorFijo: null,
    fleteAdicional: null,
    anticipoEmpresa: null,
    anticipoEmpresaFechaPago: null,
    anticipoEmpresaNoAplica: false,
    valorFlete: 3_400_000,
    fechaDescargue: "2026-10-09",
    estadoPapeles: "CONDUCTOR" as const,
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
  return {
    ...base,
    ...estadoDe(base),
    estadoAnticipoEmpresa: estadoAnticipoEmpresa(base),
    anticipoEmpresaABomba: CLIENTES_ZORRO.test(base.empresa),
    urbano: esUrbano(base),
  };
}

describe("diasEntre", () => {
  test("cuenta dias de calendario y es negativo hacia atras", () => {
    expect(diasEntre("2026-10-01", "2026-10-31")).toBe(30);
    expect(diasEntre("2026-10-10", "2026-10-09")).toBe(-1);
  });
});

describe("alerta de papeles", () => {
  test("CORAME descargado y nadie ha preguntado: comunicarse con el conductor", () => {
    const a = alertaPapeles(fila(), HOY)!;
    expect(a.comunicarse).toBe(true);
    expect(a.nivel).toBe("atencion");
  });

  test("ya se pregunto hoy (hora Colombia): no hay alerta", () => {
    // 2026-10-10 14:00 en Colombia = 19:00 UTC.
    expect(alertaPapeles(fila({ papelesRevisadoEn: "2026-10-10T19:00:00.000Z" }), HOY)).toBeNull();
  });

  test("se pregunto ayer en la noche de Colombia (ya hoy en UTC): hay que volver a preguntar", () => {
    // 2026-10-09 22:00 en Colombia = 2026-10-10 03:00 UTC.
    expect(alertaPapeles(fila({ papelesRevisadoEn: "2026-10-10T03:00:00.000Z" }), HOY)?.comunicarse).toBe(true);
  });

  test("faltan papeles: urgente; se calla el dia en que se pregunto y vuelve al dia siguiente", () => {
    const faltan = { papelesCompletos: false, papelesFaltan: "cumplido firmado" };
    expect(alertaPapeles(fila({ ...faltan, papelesRevisadoEn: "2026-10-10T19:00:00.000Z" }), HOY)).toBeNull();
    const a = alertaPapeles(fila({ ...faltan, papelesRevisadoEn: "2026-10-09T19:00:00.000Z" }), HOY)!;
    expect(a.nivel).toBe("urgente");
    expect(a.comunicarse).toBe(true);
    expect(a.motivos.join(" ")).toContain("cumplido firmado");
  });

  test("descargo hace 5 dias o mas: urgente", () => {
    expect(alertaPapeles(fila({ fechaDescargue: "2026-10-05" }), HOY)?.nivel).toBe("urgente");
  });

  test("otros clientes: tambien desde el dia del descargue, todos los dias", () => {
    const otro = { flujoCorame: false, empresa: "SMURFIT" };
    expect(alertaPapeles(fila({ ...otro, fechaDescargue: HOY }), HOY)?.comunicarse).toBe(true);
    expect(alertaPapeles(fila({ ...otro, papelesRevisadoEn: "2026-10-09T19:00:00.000Z" }), HOY)?.comunicarse).toBe(true);
  });

  test("en ruta sin descargar, listo para facturar, facturado o anulado: sin alerta de papeles", () => {
    expect(alertaPapeles(fila({ estadoPapeles: "EN_RUTA", fechaDescargue: "2026-10-12" }), HOY)).toBeNull();
    expect(alertaPapeles(fila({ estadoPapeles: "RADICADO" }), HOY)).toBeNull();
    expect(alertaPapeles(fila({ facturado: true }), HOY)).toBeNull();
    expect(alertaPapeles(fila({ anulado: true }), HOY)).toBeNull();
  });

  test("viaje cargado antes de la fecha de inicio del seguimiento: sin alertas", () => {
    expect(alertaPapeles(fila({ fecha: "2026-09-20", fechaDescargue: "2026-09-22" }), HOY, "2026-10-01")).toBeNull();
    expect(alertaFacturacion(fila({ fecha: "2026-09-20", facturado: true }), HOY, "2026-10-01")).toBeNull();
    expect(alertaPapeles(fila(), HOY, "2026-10-01")).not.toBeNull();
  });

  test("en ruta pero la fecha de descargue ya paso: cuenta como descargado", () => {
    expect(alertaPapeles(fila({ estadoPapeles: "EN_RUTA" }), HOY)?.comunicarse).toBe(true);
  });
});

describe("alerta de facturacion", () => {
  test("radicados (CORAME): sin alerta de papeles y entra en por facturar", () => {
    expect(alertaPapeles(fila({ estadoPapeles: "RADICADOS" }), HOY)).toBeNull();
    expect(alertaFacturacion(fila({ estadoPapeles: "RADICADOS", fechaRadicado: HOY }), HOY)).not.toBeNull();
  });

  test("listo para facturar sin factura: avisa desde el mismo dia, urgente desde el quinto", () => {
    expect(alertaFacturacion(fila({ estadoPapeles: "RADICADO", fechaRadicado: HOY }), HOY)?.nivel).toBe("atencion");
    expect(alertaFacturacion(fila({ estadoPapeles: "RADICADO", fechaRadicado: "2026-10-05" }), HOY)?.nivel).toBe("urgente");
  });

  test("facturado sin numero o sin fecha no puede entrar a cartera", () => {
    expect(alertaFacturacion(fila({ facturado: true }), HOY)?.motivos[0]).toContain("numero");
    expect(alertaFacturacion(fila({ facturado: true, facturaNumero: "FE-10" }), HOY)?.motivos[0]).toContain("fecha");
    expect(alertaFacturacion(fila({ facturado: true, facturaNumero: "FE-10", facturaFecha: "2026-10-01" }), HOY)).toBeNull();
  });
});

describe("alerta de una factura", () => {
  test("vencida: urgente", () => {
    expect(alertaFactura("2026-10-01", null, HOY)?.nivel).toBe("urgente");
  });
  test("antes de que pase la fecha pago cliente (y el dia mismo) no avisa", () => {
    expect(alertaFactura("2026-10-15", null, HOY)).toBeNull();
    expect(alertaFactura(HOY, null, HOY)).toBeNull();
  });
  test("pasada la fecha pago cliente: llamar y cobrar", () => {
    expect(alertaFactura("2026-10-09", null, HOY)?.motivos[0]).toContain("llamar al cliente y cobrar");
  });
  test("con gestion de cobro hoy: se calla hasta manana, aunque este vencida", () => {
    expect(alertaFactura("2026-10-01", null, HOY, true)).toBeNull();
  });
  test("compromiso de pago que ya paso sin pago: urgente aunque no haya vencido", () => {
    expect(alertaFactura("2026-11-30", "2026-10-09", HOY)?.nivel).toBe("urgente");
    expect(alertaFactura("2026-11-30", HOY, HOY)).toBeNull();
  });
});

describe("cartera", () => {
  const facturada = (id: number, cambios: Partial<FilaCuadro> = {}) =>
    fila({ id, estadoPapeles: "RADICADO", facturado: true, facturaNumero: "FE-1", facturaFecha: "2026-09-01", ...cambios });

  test("agrupa por factura y empresa, suma los fletes y vence a los dias de credito del cliente", () => {
    const facturas = agruparCartera(
      [facturada(1), facturada(2, { valorFlete: 1_000_000 }), facturada(3, { facturaNumero: "FE-2" })],
      new Map([["CARTONES AMERICA", 45]]),
      new Map(),
      HOY,
    );
    expect(facturas).toHaveLength(2);
    const fe1 = facturas.find((f) => f.facturaNumero === "FE-1")!;
    expect(fe1.valor).toBe(4_400_000);
    expect(fe1.viajes).toHaveLength(2);
    expect(fe1.vence).toBe("2026-10-16");
    expect(fe1.diasVencida).toBe(-6);
  });

  test("la fecha pago cliente escrita en el cuadro manda sobre los dias de credito", () => {
    const [f] = agruparCartera([facturada(1, { facturaVence: "2026-10-20" })], new Map([["CARTONES AMERICA", 45]]), new Map(), HOY);
    expect(f.vence).toBe("2026-10-20");
    expect(f.venceManual).toBe(true);
    expect(f.alerta).toBeNull();
  });

  test("sin plazo configurado: 30 dias", () => {
    const [f] = agruparCartera([facturada(1)], new Map(), new Map(), HOY);
    expect(f.vence).toBe("2026-10-01");
    expect(f.diasVencida).toBe(9);
    expect(f.alerta?.nivel).toBe("urgente");
  });

  test("no entran los pagados, anulados ni los que no tienen numero o fecha", () => {
    const filas = [facturada(1, { facturaFechaPago: "2026-10-02" }), facturada(2, { anulado: true }), facturada(3, { facturaFecha: null }), fila({ id: 4 })];
    expect(agruparCartera(filas, new Map(), new Map(), HOY)).toHaveLength(0);
  });

  test("una gestion de cobro de hoy (hora Colombia) calla la factura; una de ayer no", () => {
    const gestion = (creadaEn: string) =>
      new Map([
        ["FE-1|CARTONES AMERICA", { id: 1, facturaNumero: "FE-1", empresa: "CARTONES AMERICA", texto: "llame", compromisoPago: null, autor: null, creadaEn }],
      ]);
    expect(agruparCartera([facturada(1)], new Map(), gestion("2026-10-10T15:00:00.000Z"), HOY)[0].alerta).toBeNull();
    // 2026-10-09 22:00 en Colombia: fue ayer.
    expect(agruparCartera([facturada(1)], new Map(), gestion("2026-10-10T03:00:00.000Z"), HOY)[0].alerta).not.toBeNull();
  });

  test("cuenta los viajes sin valor de flete", () => {
    const [f] = agruparCartera([facturada(1, { valorFlete: null })], new Map(), new Map(), HOY);
    expect(f.valor).toBe(0);
    expect(f.viajesSinValor).toBe(1);
  });

  test("totales por cliente por edades de vencimiento", () => {
    const facturas = agruparCartera(
      [
        facturada(1, { facturaNumero: "A", facturaFecha: "2026-10-01" }), // vence 31/10: por vencer
        facturada(2, { facturaNumero: "B", facturaFecha: "2026-08-20" }), // vencida 21 dias
        facturada(3, { facturaNumero: "C", facturaFecha: "2026-06-01" }), // vencida 101 dias
      ],
      new Map(),
      new Map(),
      HOY,
    );
    const [r] = resumirPorCliente(facturas);
    expect(r.facturas).toBe(3);
    expect(r.total).toBe(10_200_000);
    expect(r.porVencer).toBe(3_400_000);
    expect(r.vencido1a30).toBe(3_400_000);
    expect(r.vencidoMas90).toBe(3_400_000);
  });

  test("las variantes de Cartones America se cobran juntas, cada factura con su concepto", () => {
    const facturas = agruparCartera(
      [
        facturada(1, { facturaNumero: "A", empresa: "CARTONES AMERICA" }),
        facturada(2, { facturaNumero: "B", empresa: "CARTONES AMERICA URBANO" }),
        facturada(3, { facturaNumero: "C", empresa: "RECONOCIDO CARTONES AMERICA" }),
        facturada(4, { facturaNumero: "D", empresa: "CARTONES AMERICA", concepto: "4 CLIENTES CARTONES AMERICA" }),
      ],
      new Map([["CARTONES AMERICA", 45]]),
      new Map(),
      HOY,
    );
    expect(facturas.map((f) => [f.facturaNumero, f.cliente, f.concepto, f.diasCredito]).sort()).toEqual([
      ["A", "CARTONES AMERICA", null, 45],
      ["B", "CARTONES AMERICA", "URBANO", 45],
      ["C", "CARTONES AMERICA", "RECONOCIDO", 45],
      ["D", "CARTONES AMERICA", "4 CLIENTES CARTONES AMERICA", 45],
    ]);
    const resumen = resumirPorCliente(facturas);
    expect(resumen).toHaveLength(1);
    expect(resumen[0]).toMatchObject({ empresa: "CARTONES AMERICA", facturas: 4, total: 13_600_000 });
    expect(resumen[0].conceptos.sort()).toEqual(["4 CLIENTES CARTONES AMERICA", "RECONOCIDO", "URBANO"]);
  });
});

describe("lista de alertas", () => {
  test("las urgentes van primero", () => {
    const filas = [fila({ id: 1 }), fila({ id: 2, fechaDescargue: "2026-10-01" })];
    const alertas = alertasDe(filas, [], HOY);
    expect(alertas.map((a) => a.cuadroId)).toEqual([2, 1]);
    expect(alertas[0].nivel).toBe("urgente");
  });
});

describe("anticipo que da la empresa (Zorro, Aburra Limpio, sin manifiesto)", () => {
  test("lo llevan los clientes del Zorro y Aburra Limpio, y los viajes sin manifiesto salvo los urbanos", () => {
    expect(fila({ empresa: "BODEGAS DE RECICLAJES SAS" }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "ECOAMBIENTAL RECICLAJE S.A.S." }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "RECICLAJES BOGOTA N.S. S.A.S." }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "CORPORACION ABURRA LIMPIO" }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "GESTION AMBIENTAL VILLAPAPEL" }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "GESTIÓN AMBIENTAL VILLA PAPEL" }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "CARTONES AMERICA" }).estadoAnticipoEmpresa).toBe("NO_APLICA");
    expect(fila({ empresa: "CARTONES AMERICA", viajeId: null }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
    expect(fila({ empresa: "CORAME URBANO", viajeId: null }).estadoAnticipoEmpresa).toBe("NO_APLICA");
    expect(fila({ empresa: "PAPELES", viajeId: null, rutaManual: "URBANO BOGOTA" }).estadoAnticipoEmpresa).toBe("NO_APLICA");
  });

  test("por cobrar hasta que tiene fecha de pago; 'no aplica' quita la alerta", () => {
    const base = { empresa: "CORPORACION ABURRA LIMPIO" };
    expect(fila({ ...base, anticipoEmpresa: 1_500_000 }).estadoAnticipoEmpresa).toBe("POR_COBRAR");
    expect(fila({ ...base, anticipoEmpresa: 1_500_000, anticipoEmpresaFechaPago: "2026-10-18" }).estadoAnticipoEmpresa).toBe("PAGADO");
    expect(fila({ ...base, anticipoEmpresaNoAplica: true }).estadoAnticipoEmpresa).toBe("NO_APLICA");
    expect(alertaAnticipoEmpresa(fila(base))?.motivos[0]).toMatch(/Falta registrar/);
    expect(alertaAnticipoEmpresa(fila({ ...base, anticipoEmpresa: 1_500_000 }))?.motivos[0]).toMatch(/debe el anticipo/);
    expect(alertaAnticipoEmpresa(fila({ ...base, anticipoEmpresa: 1_500_000, anticipoEmpresaFechaPago: "2026-10-18" }))).toBeNull();
    // Antes de la fecha de inicio del seguimiento no avisa.
    expect(alertaAnticipoEmpresa(fila({ ...base, fecha: "2026-09-10" }), "2026-10-01")).toBeNull();
    // La factura ya se pago completa: no queda anticipo que cobrar (el del Zorro si: va a la bomba).
    expect(alertaAnticipoEmpresa(fila({ ...base, facturaFechaPago: "2026-11-01" }))).toBeNull();
    expect(alertaAnticipoEmpresa(fila({ empresa: "ECOAMBIENTAL RECICLAJE S.A.S.", facturaFechaPago: "2026-11-01" }))?.motivos[0]).toMatch(/Zorro/);
  });

  test("resumen por empresa para cobrar", () => {
    const resumen = resumirAnticiposEmpresa([
      fila({ id: 1, empresa: "CORPORACION ABURRA LIMPIO", anticipoEmpresa: 1_000_000 }),
      fila({ id: 2, empresa: "CORPORACION ABURRA LIMPIO", anticipoEmpresa: 500_000, anticipoEmpresaFechaPago: "2026-10-18" }),
      fila({ id: 3, empresa: "CORPORACION ABURRA LIMPIO" }),
      fila({ id: 4, empresa: "CARTONES AMERICA" }),
    ]);
    expect(resumen).toEqual([
      { empresa: "CORPORACION ABURRA LIMPIO", faltaRegistrar: 1, viajesPorCobrar: 1, porCobrar: 1_000_000, pagado: 500_000, aBomba: false },
    ]);
  });

  test("los urbanos de la matriz no llevan anticipo, aunque el cliente si lo de", () => {
    expect(fila({ empresa: "CORPORACION ABURRA LIMPIO", tarifaFlete: "ABURRA LIMPIO URBANO" }).estadoAnticipoEmpresa).toBe("NO_APLICA");
    expect(fila({ empresa: "RECICLAJES BOGOTA N.S. S.A.S.", tarifaFlete: "RECICLAJES URBANO TOCANCIPA" }).estadoAnticipoEmpresa).toBe("NO_APLICA");
    expect(fila({ empresa: "RECICLAJES BOGOTA N.S. S.A.S.", tarifaFlete: "RECICLAJES BOGOTA - CALI" }).estadoAnticipoEmpresa).toBe("FALTA_REGISTRAR");
  });

  test("solo el Zorro abona a la bomba; los demas nos pagan a nosotros", () => {
    expect(fila({ empresa: "ECOAMBIENTAL RECICLAJE S.A.S." }).anticipoEmpresaABomba).toBe(true);
    expect(fila({ empresa: "BODEGAS DE RECICLAJES SAS" }).anticipoEmpresaABomba).toBe(true);
    expect(fila({ empresa: "CORPORACION ABURRA LIMPIO" }).anticipoEmpresaABomba).toBe(false);
    expect(alertaAnticipoEmpresa(fila({ empresa: "RECICLAJES BOGOTA N.S. S.A.S.", anticipoEmpresa: 2_000_000 }))?.motivos[0]).toMatch(/abonar a la bomba/);
    expect(alertaAnticipoEmpresa(fila({ empresa: "CORPORACION ABURRA LIMPIO", anticipoEmpresa: 2_000_000 }))?.motivos[0]).toMatch(/nos debe/);
    expect(resumirAnticiposEmpresa([fila({ empresa: "ECOAMBIENTAL RECICLAJE S.A.S." })])[0].aBomba).toBe(true);
  });
});

describe("factura de la bomba por pagar", () => {
  const factura = { numero: "AE5044797", total: 5_394_499, fechaVencimiento: "2026-10-23", fechaPago: null };
  test("avisa 5 dias antes y es urgente cuando ya vencio", () => {
    expect(alertaFacturaBomba(factura, "2026-10-17")).toBeNull();
    expect(alertaFacturaBomba(factura, "2026-10-18")?.nivel).toBe("atencion");
    expect(alertaFacturaBomba(factura, "2026-10-23")?.motivos[0]).toMatch(/Vence el 23\/10\/2026/);
    expect(alertaFacturaBomba(factura, "2026-10-24")?.nivel).toBe("urgente");
  });
  test("pagada o sin vencimiento no avisa", () => {
    expect(alertaFacturaBomba({ ...factura, fechaPago: "2026-10-20" }, "2026-10-24")).toBeNull();
    expect(alertaFacturaBomba({ ...factura, fechaVencimiento: null }, "2026-10-24")).toBeNull();
  });
});

describe("alertas de cartera por empresa", () => {
  const factura = (empresa: string, numero: string, valor: number, diasVencida: number, vence: string) =>
    ({
      empresa,
      facturaNumero: numero,
      facturaFecha: "2026-09-01",
      vence,
      diasVencida,
      valor,
      compromisoPago: null,
      alerta: { nivel: "urgente", motivos: ["Vencida"], comunicarse: false },
    }) as unknown as Parameters<typeof alertasCarteraPorEmpresa>[0][number];

  test("una alerta por empresa con sus facturas, fechas y el total", () => {
    const alertas = alertasCarteraPorEmpresa([
      factura("RECOLAM", "7300", 8_840_000, 12, "2026-10-10"),
      factura("CORAME", "7100", 1_000_000, 3, "2026-10-19"),
      factura("RECOLAM", "7250", 2_000_000, 20, "2026-10-02"),
      { ...factura("RECOLAM", "7400", 5_000_000, -3, "2026-10-25"), alerta: null },
    ]);
    expect(alertas.map((a) => a.titulo)).toEqual(["RECOLAM · 2 facturas · $10.840.000", "CORAME · 1 factura · $1.000.000"]);
    expect(alertas[0].motivos).toEqual([
      "Factura 7250 del 01/09/2026, vencida hace 20 dias (vencio el 02/10/2026): $2.000.000",
      "Factura 7300 del 01/09/2026, vencida hace 12 dias (vencio el 10/10/2026): $8.840.000",
      "Total por cobrar: $10.840.000. Llamar al cliente y cobrar.",
    ]);
    // Varias facturas: la alerta abre la empresa; una sola: abre esa factura.
    expect([alertas[0].facturaNumero, alertas[1].facturaNumero]).toEqual([undefined, "7100"]);
  });
});

describe("urbanos por facturar", () => {
  test("se facturan a orden del generador: nunca urgentes", () => {
    const listo = { estadoPapeles: "RADICADO" as const, fechaRadicado: "2026-10-05" };
    expect(alertaFacturacion(fila(listo), HOY)?.nivel).toBe("urgente");
    const urbano = alertaFacturacion(fila({ ...listo, tarifaFlete: "ABURRA LIMPIO URBANO" }), HOY);
    expect(urbano?.nivel).toBe("atencion");
    expect(urbano?.motivos[0]).toMatch(/generador de carga/);
    expect(alertaFacturacion(fila({ ...listo, empresa: "CORAME URBANO" }), HOY)?.nivel).toBe("atencion");
  });

  test("urbano por la tarifa, el texto o el mismo municipio de origen y destino", () => {
    const base = { tarifaFlete: null, empresa: "RECOLAM", rutaManual: null };
    expect(esUrbano({ ...base, rutaOrigen: "CALI VALLE DEL CAUCA", rutaDestino: "CALI VALLE DEL CAUCA" })).toBe(true);
    expect(esUrbano({ ...base, rutaOrigen: "SOACHA CUNDINAMARCA", rutaDestino: "CALI VALLE DEL CAUCA" })).toBe(false);
    expect(esUrbano({ ...base, rutaManual: "URBANO BOGOTA" })).toBe(true);
  });
});

describe("notas credito en la cartera", () => {
  test("la factura con nota credito sale de la cartera (otra factura la reemplazo)", () => {
    const facturada = (id: number, facturaNumero: string) =>
      fila({ id, estadoPapeles: "RADICADO", facturado: true, facturaNumero, facturaFecha: "2026-09-01" });
    const filas = [facturada(1, "FV100"), facturada(2, "FV101")];
    const sin = agruparCartera(filas, new Map(), new Map(), HOY);
    const con = agruparCartera(filas, new Map(), new Map(), HOY, { anuladas: new Set(["FV100|CARTONES AMERICA"]) });
    expect(sin.map((x) => x.facturaNumero).sort()).toEqual(["FV100", "FV101"]);
    expect(con.map((x) => x.facturaNumero)).toEqual(["FV101"]);
  });
});

describe("alertas: facturar y anticipos (24/11/2026)", () => {
  const lista = { estadoPapeles: "RADICADO" as const, fechaRadicado: "2026-10-01" };

  test("facturar: el quitado del envio no avisa; el enviado a la contadora avisa en amarillo que falta la factura", () => {
    expect(alertaFacturacion(fila(lista), HOY)?.nivel).toBe("urgente");
    expect(alertaFacturacion(fila({ ...lista, sinFacturarEn: "2026-10-05T10:00:00.000Z" }), HOY)).toBeNull();
    const enviado = alertaFacturacion(fila({ ...lista, enviadoFacturarEn: "2026-10-04T10:00:00.000Z" }), HOY);
    expect(enviado?.nivel).toBe("atencion");
    expect(enviado?.motivos[0]).toContain("Enviado a facturar el 04/10/2026");
  });

  test("anticipos: una alerta por cliente con sus viajes; urgente si alguno lleva 15 dias o mas", () => {
    const base = { empresa: "CORPORACION ABURRA LIMPIO" };
    const alertas = alertasAnticiposPorEmpresa(
      [
        fila({ ...base, id: 1, fecha: "2026-10-08" }),
        fila({ ...base, id: 2, fecha: "2026-10-09", anticipoEmpresa: 1_500_000 }),
        fila({ id: 3, empresa: "ECOAMBIENTAL RECICLAJE S.A.S.", fecha: "2026-09-20", anticipoEmpresa: 2_000_000 }),
      ],
      HOY,
    );
    expect(alertas).toHaveLength(2);
    const aburra = alertas.find((a) => a.titulo.startsWith("CORPORACION ABURRA LIMPIO"))!;
    expect(aburra.nivel).toBe("atencion");
    expect(aburra.titulo).toMatch(/2 viajes/);
    expect(aburra.motivos.join(" ")).toContain("1 viaje(s) sin registrar");
    expect(aburra.cuadroId).toBe(1);
    const zorro = alertas.find((a) => a.titulo.startsWith("ECOAMBIENTAL"))!;
    expect(zorro.nivel).toBe("urgente");
    expect(zorro.titulo).toMatch(/se abona a la bomba/);
  });
});

describe("anticipos de la empresa cruzados con la cartera", () => {
  test("lo escrito a mano en la cartera cubre los anticipos de los viajes que caben (con margen de redondeo)", () => {
    const viajes = [
      { id: 1, valor: 2_200_000 },
      { id: 2, valor: 2_200_000 },
    ];
    expect(viajesCubiertos(4_400_001, viajes)).toEqual([1, 2]);
    expect(viajesCubiertos(4_399_995, viajes)).toEqual([1, 2]);
    expect(viajesCubiertos(2_200_000, viajes)).toEqual([1]);
    expect(viajesCubiertos(1_000_000, viajes)).toEqual([]);
  });

  test("un anticipo de la cartera paga los anticipos por cobrar que caben completos; lo demas es abono", () => {
    const porCobrar = [
      { id: 1, valor: 2_200_000 },
      { id: 2, valor: 2_200_000 },
    ];
    expect(repartirAnticipoCartera(4_400_000, porCobrar, [])).toEqual({ pagados: [1, 2], registrar: [], sobrante: 0 });
    expect(repartirAnticipoCartera(3_000_000, porCobrar, [])).toEqual({ pagados: [1], registrar: [], sobrante: 800_000 });
    expect(repartirAnticipoCartera(1_000_000, porCobrar, [])).toEqual({ pagados: [], registrar: [], sobrante: 1_000_000 });
  });

  test("si sobra y a un solo viaje le falta escribir el anticipo, el sobrante es el suyo", () => {
    expect(repartirAnticipoCartera(2_200_000, [], [7])).toEqual({ pagados: [], registrar: [{ id: 7, valor: 2_200_000 }], sobrante: 0 });
    // Con varios sin escribir: el valor de siempre del cliente a cada uno mientras alcance; lo demas queda como abono.
    expect(repartirAnticipoCartera(4_000_000, [], [7, 8, 9], 2_000_000)).toEqual({
      pagados: [],
      registrar: [
        { id: 7, valor: 2_000_000 },
        { id: 8, valor: 2_000_000 },
      ],
      sobrante: 0,
    });
    expect(repartirAnticipoCartera(5_000_000, [], [7, 8], 2_000_000)).toEqual({
      pagados: [],
      registrar: [
        { id: 7, valor: 2_000_000 },
        { id: 8, valor: 2_000_000 },
      ],
      sobrante: 1_000_000,
    });
    // Sin valor de siempre: en partes iguales.
    expect(repartirAnticipoCartera(3_000_001, [], [7, 8])).toEqual({
      pagados: [],
      registrar: [
        { id: 7, valor: 1_500_001 },
        { id: 8, valor: 1_500_000 },
      ],
      sobrante: 0,
    });
  });

  test("el anticipo de siempre de un cliente es el valor que mas se repite", () => {
    const v = (empresa: string, anticipoEmpresa: number | null) => ({ empresa, anticipoEmpresa });
    expect(anticipoUsual([v("ABURRA", 2_000_000), v("ABURRA", 2_000_000), v("ABURRA", 1_500_000), v("OTRA", 9), v("ABURRA", null)], "ABURRA")).toBe(2_000_000);
    expect(anticipoUsual([], "ABURRA")).toBeNull();
  });
});
