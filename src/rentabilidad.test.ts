import { describe, expect, test } from "vitest";
import { buscarComision, buscarEnMatriz, calcular, filaPrincipalPorManifiesto, grupoDe, leerRetenciones, ordenAlfabetico } from "./rentabilidad";
import type { EntradaRentabilidad } from "./rentabilidad";

/** Entrada de prueba: un viaje de socio de Cartones America, primera fila de todo. */
const entrada = (c: Partial<EntradaRentabilidad>): EntradaRentabilidad => ({
  grupo: "CELSO",
  valorEmpresa: 5_694_192,
  empresa: "CARTONES AMERICA",
  urbano: false,
  reconocido: false,
  primeraDeRemision: true,
  primeraDeManifiesto: true,
  efectivo: 0,
  combustible: 1_800_000,
  transferencia: 0,
  valorTercero: null,
  icaTerceroPorMil: 0,
  comisionMatriz: { cliente: "CORAME", comision: 130_000, tLopez: 50_000 },
  icaMatriz: 3.3,
  rentComision: null,
  rentTLopez: null,
  rentDescargue: null,
  rentPoliza: null,
  rentIcaPorMil: null,
  fechaPagoRentabilidad: null,
  rentRetenciones: {},
  rentOtrosDescuentos: null,
  rentOtrosConcepto: null,
  pctEmpresa: 0,
  pesoKg: null,
  despachosPorTon: 3000,
  ...c,
});

describe("filaPrincipalPorManifiesto", () => {
  test("los descuentos del manifiesto van a la fila de flete mas alto; si empatan, a la primera", () => {
    const p = filaPrincipalPorManifiesto([
      { id: 1, manifiesto: "00006850", valorFlete: 1_000_000 },
      { id: 2, manifiesto: "00006850", valorFlete: 3_000_000 },
      { id: 3, manifiesto: "00006850", valorFlete: 2_000_000 },
      { id: 4, manifiesto: "00006851", valorFlete: null },
      { id: 5, manifiesto: "00006851", valorFlete: null },
      { id: 6, manifiesto: null, valorFlete: 500_000 },
    ]);
    expect([...p]).toEqual([
      ["00006850", 2],
      ["00006851", 4],
    ]);
  });
});

describe("descuentos desmarcables", () => {
  const quitar = (...claves: string[]) => Object.fromEntries(claves.map((c) => [c, { valor: null, aplica: false }]));

  test("socios: anticipo de renta, comision, T. Lopez, descargue y poliza se pueden quitar", () => {
    const normal = calcular(entrada({}));
    expect([normal.anticipoRenta, normal.comision, normal.tLopez, normal.descargue, normal.poliza]).toEqual([199_297, 130_000, 50_000, 198_000, 3_000]);
    const sin = calcular(entrada({ rentRetenciones: quitar("anticipoRenta", "comision", "tLopez", "descargue", "poliza") }));
    expect([sin.anticipoRenta, sin.comision, sin.tLopez, sin.descargue, sin.poliza]).toEqual([0, 0, 0, 0, 0]);
    expect(sin.saldoBeneficiario).toBe(normal.saldoBeneficiario + 199_297 + 130_000 + 50_000 + 198_000 + 3_000);
    // Lo que daria se sigue mostrando (en gris).
    expect(sin.retencionesCalculadas.comision).toBe(130_000);
  });

  test("en terceros sale de la rentabilidad y tambien se puede quitar", () => {
    const base = { grupo: "TERCEROS", valorEmpresa: 5_000_000, valorTercero: 4_000_000 };
    const c = calcular(entrada(base));
    expect(c.anticipoRenta).toBe(Math.round(c.rentabilidad * 0.035));
    const sin = calcular(entrada({ ...base, rentRetenciones: { anticipoRenta: { valor: null, aplica: false } } }));
    expect([sin.anticipoRenta, sin.ganancia]).toEqual([0, sin.rentabilidad]);
  });
});

describe("calcular: socios", () => {
  test("igual que la hoja CELSO, fila 396 (TEK-298, Cartones America)", () => {
    const c = calcular(entrada({}));
    expect([c.retencion, c.reteIca, c.anticipoRenta, c.bancaria, c.supertransporte]).toEqual([62_636, 18_791, 199_297, 27_777, 6_839]);
    expect([c.comision, c.tLopez, c.descargue, c.poliza, c.anticipo]).toEqual([130_000, 50_000, 198_000, 3_000, 1_800_000]);
    // En el Excel: 3.197.852,84 (sin redondear cada descuento).
    expect(c.saldoBeneficiario).toBe(3_197_852);
    // La comision y T. Lopez son gastos del dueno, no ganancia de la empresa.
    expect([c.rentabilidad, c.ganancia]).toEqual([0, 0]);
  });

  test("urbano, reconocido y dobletroque: sin descargue ni poliza; comision una vez por remision", () => {
    expect(calcular(entrada({ urbano: true, comisionMatriz: null })).descargue + calcular(entrada({ urbano: true })).poliza).toBe(0);
    expect(calcular(entrada({ reconocido: true })).descargue).toBe(0);
    // Sin flete aun: sin descargue ni poliza (no suman hasta que se facture).
    const sinFlete = calcular(entrada({ valorEmpresa: 0 }));
    expect([sinFlete.descargue, sinFlete.poliza, sinFlete.comision, sinFlete.tLopez]).toEqual([0, 0, 0, 0]);
    const xgj = calcular(entrada({ grupo: "XGJ-197" }));
    expect([xgj.descargue, xgj.poliza]).toEqual([0, 0]);
    const segunda = calcular(entrada({ primeraDeRemision: false, primeraDeManifiesto: false }));
    expect([segunda.comision, segunda.tLopez, segunda.descargue, segunda.poliza]).toEqual([0, 0, 0, 0]);
  });

  test("lo escrito a mano manda", () => {
    const c = calcular(entrada({ rentComision: 100_000, rentTLopez: 0, rentDescargue: 135_000, rentPoliza: 0, rentIcaPorMil: 8 }));
    expect([c.comision, c.tLopez, c.descargue, c.poliza, c.icaPorMil]).toEqual([100_000, 0, 135_000, 0, 8]);
  });
});

describe("calcular: terceros", () => {
  test("como la hoja TERCEROS, fila 490 (SWN-623): la comision de la matriz se le descuenta a la empresa", () => {
    const c = calcular(
      entrada({
        grupo: "TERCEROS",
        valorEmpresa: 5_504_688,
        rentIcaPorMil: 4,
        valorTercero: 4_521_708,
        icaTerceroPorMil: 4,
        efectivo: 1_300_000,
        combustible: 1_300_000,
      }),
    );
    // Lado empresa: 1 % + 0,1 %, ICA 4 por mil, 4 x 1000 + 5.000 y Supertransporte.
    expect([c.retencion, c.reteIca, c.supertransporte]).toEqual([60_552, 22_019, 6_611]);
    expect(c.comision).toBe(130_000);
    // La comision bancaria no se le descuenta a la empresa.
    expect(c.saldoEmpresa).toBe(5_504_688 - 60_552 - 22_019 - 6_611 - 130_000);
    // Lado tercero: 1 % + 0,1 %, ICA, Supertransporte y poliza 3.000 (sin comision). Como en el Excel: 4.445.451,81.
    // Gestion financiera: 4 x 1000 + 5.000 + Supertransporte, sobre el flete del tercero.
    expect([c.retencionTercero, c.reteIcaTercero, c.bancaria, c.supertransporteTercero, c.poliza]).toEqual([49_739, 18_087, 23_087, 5_431, 3_000]);
    expect(c.saldoBeneficiario).toBe(4_521_708 - 49_739 - 18_087 - 23_087 - 5_431 - 3_000);
    expect(c.rentabilidad).toBe(c.saldoEmpresa - c.saldoBeneficiario);
    expect(c.anticipoRenta).toBe(Math.round(c.rentabilidad * 0.035));
    expect(c.ganancia).toBe(c.rentabilidad - c.anticipoRenta);
    // El anticipo no se resta: ya va descontado en el pago al tercero.
    expect(c.anticipo).toBe(2_600_000);
  });

  test("los otros descuentos bajan el saldo del tercero pero no suben la rentabilidad", () => {
    const base = { grupo: "TERCEROS", valorEmpresa: 5_000_000, valorTercero: 4_000_000 };
    const sin = calcular(entrada(base));
    const con = calcular(entrada({ ...base, rentOtrosDescuentos: 200_000 }));
    expect(con.saldoBeneficiario).toBe(sin.saldoBeneficiario - 200_000);
    expect([con.saldoEmpresa, con.rentabilidad, con.anticipoRenta, con.ganancia]).toEqual([
      sin.saldoEmpresa,
      sin.rentabilidad,
      sin.anticipoRenta,
      sin.ganancia,
    ]);
  });

  test("un urbano no lleva poliza RCE", () => {
    const base = { grupo: "TERCEROS", valorEmpresa: 1_000_000, valorTercero: 900_000 };
    expect(calcular(entrada(base)).poliza).toBe(3_000);
    expect(calcular(entrada({ ...base, urbano: true })).poliza).toBe(0);
  });

  test("sin flete no hay comision", () => {
    expect(calcular(entrada({ grupo: "TERCEROS", valorEmpresa: 0, valorTercero: 1_000_000 })).comision).toBe(0);
  });

  test("un reconocido no tiene pago al tercero: todo queda para la empresa", () => {
    const c = calcular(entrada({ grupo: "TERCEROS", valorEmpresa: 1_000_000, reconocido: true, valorTercero: null }));
    expect([c.poliza, c.saldoBeneficiario]).toEqual([0, 0]);
    expect(c.rentabilidad).toBe(c.saldoEmpresa);
  });
});

describe("retenciones editables y otros descuentos", () => {
  test("desmarcada no se descuenta; el valor escrito manda; lo calculado sigue disponible", () => {
    const c = calcular(entrada({ rentRetenciones: { reteIca: { valor: null, aplica: false }, retencion: { valor: 50_000, aplica: true } } }));
    expect([c.reteIca, c.retencion]).toEqual([0, 50_000]);
    expect(c.retencionesCalculadas.reteIca).toBe(18_791);
    expect(c.saldoBeneficiario).toBe(calcular(entrada({})).saldoBeneficiario + 18_791 + 12_636);
  });

  test("otros descuentos: se le restan al dueno y al tercero", () => {
    expect(calcular(entrada({ rentOtrosDescuentos: 100_000 })).saldoBeneficiario).toBe(calcular(entrada({})).saldoBeneficiario - 100_000);
    const t = (otros: number | null) => calcular(entrada({ grupo: "TERCEROS", valorTercero: 4_000_000, rentOtrosDescuentos: otros }));
    expect(t(100_000).saldoBeneficiario).toBe(t(null).saldoBeneficiario - 100_000);
  });

  test("leerRetenciones ignora lo que no sirve", () => {
    expect(leerRetenciones("no es json")).toEqual({});
    expect(leerRetenciones('{"reteIca":{"valor":"10","aplica":false},"otra":{}}')).toEqual({ reteIca: { valor: 10, aplica: false } });
  });
});

describe("grupoDe", () => {
  test("por placa, terceros, socio o propios", () => {
    expect(grupoDe("TEK-298", "TERCERO", "CELSO")).toBe("CELSO");
    expect(grupoDe("XJB207", "LOPEZ", "MAURICIO")).toBe("SOCIEDAD");
    // Con dos o mas socios en Participaciones pasa a SOCIEDAD; los de hoja propia conservan la suya.
    expect([grupoDe("SZX880", "LOPEZ", "MAURICIO", true), grupoDe("SWK973", "LOPEZ", null, true), grupoDe("SZX880", "LOPEZ", "MAURICIO")]).toEqual([
      "SOCIEDAD",
      "SWK-973",
      "MAURICIO",
    ]);
    expect(grupoDe("SPS199", "TERCERO", null)).toBe("TERCEROS");
    expect(grupoDe("ZAP745", "TERCERO", "CELSO")).toBe("CELSO");
    expect(grupoDe("ABC123", "LOPEZ", null)).toBe("PROPIOS");
  });
});

describe("buscarEnMatriz", () => {
  const matriz = [
    { cliente: "CORAME URBANO", comision: 0, tLopez: 0 },
    { cliente: "CORAME", comision: 130_000, tLopez: 50_000 },
    { cliente: "ECOAMBIENTAL", comision: 30_000, tLopez: 0 },
    { cliente: "RECICLAJES", comision: 30_000, tLopez: 0 },
  ];
  test("el nombre de la matriz dentro de la empresa, con sinonimos y urbanos", () => {
    expect(buscarEnMatriz(matriz, "ECOAMBIENTAL RECICLAJE S.A.S.")?.comision).toBe(30_000);
    expect(buscarEnMatriz(matriz, "CARTONES AMERICA")?.cliente).toBe("CORAME");
    expect(buscarEnMatriz(matriz, "CARTONES AMÉRICA", true)?.cliente).toBe("CORAME URBANO");
    expect(buscarEnMatriz(matriz, "RECOLAM S.EN C.")).toBeNull();
  });
});

describe("reconocidos: son de la empresa", () => {
  test("en un carro de socio no se le pagan al dueno: la empresa recibe el flete menos retencion, ReteICA y Supertransporte", () => {
    const c = calcular(entrada({ valorEmpresa: 1_000_000, reconocido: true, combustible: 0 }));
    expect(c.saldoBeneficiario).toBe(0);
    expect([c.comision, c.tLopez, c.descargue, c.poliza, c.bancaria]).toEqual([0, 0, 0, 0, 0]);
    expect(c.rentabilidad).toBe(1_000_000 - c.retencion - c.reteIca - c.supertransporte);
    // El anticipo de renta lo asume la empresa (impuesto adelantado): la ganancia es la plata que queda.
    expect(c.ganancia).toBe(c.rentabilidad - c.anticipoRenta);
  });
});

describe("% empresa (carros de Transportes Lopez)", () => {
  test("se descuenta el 5 % del flete del saldo al dueno", () => {
    const sin = calcular(entrada({}));
    const con = calcular(entrada({ pctEmpresa: 5 }));
    expect(con.pctEmpresa).toBe(Math.round(5_694_192 * 0.05));
    expect(con.saldoBeneficiario).toBe(sin.saldoBeneficiario - con.pctEmpresa);
    expect(con.retencionesCalculadas.pctEmpresa).toBe(284_710);
  });

  test("se corrige o se quita en el viaje", () => {
    expect(calcular(entrada({ pctEmpresa: 5, rentRetenciones: { pctEmpresa: { valor: 100_000, aplica: true } } })).pctEmpresa).toBe(100_000);
    expect(calcular(entrada({ pctEmpresa: 5, rentRetenciones: { pctEmpresa: { valor: null, aplica: false } } })).pctEmpresa).toBe(0);
  });

  test("no va en terceros ni en reconocidos", () => {
    expect(calcular(entrada({ pctEmpresa: 5, grupo: "TERCEROS", valorTercero: 4_000_000 })).pctEmpresa).toBe(0);
    expect(calcular(entrada({ pctEmpresa: 5, reconocido: true })).pctEmpresa).toBe(0);
  });
});

describe("despachos de Cartones America", () => {
  test("3.000 por tonelada del viaje, descontados del saldo al dueno (el flete sigue a 168.000 la tonelada)", () => {
    const sin = calcular(entrada({}));
    const con = calcular(entrada({ pesoKg: 32_000 }));
    expect(con.despachos).toBe(96_000);
    expect(con.saldoBeneficiario).toBe(sin.saldoBeneficiario - 96_000);
  });

  test("con otra tarifa, corregido o quitado en el viaje", () => {
    expect(calcular(entrada({ pesoKg: 30_000, despachosPorTon: 2_500 })).despachos).toBe(75_000);
    expect(calcular(entrada({ pesoKg: 30_000, rentRetenciones: { despachos: { valor: 50_000, aplica: true } } })).despachos).toBe(50_000);
    expect(calcular(entrada({ pesoKg: 30_000, rentRetenciones: { despachos: { valor: null, aplica: false } } })).despachos).toBe(0);
  });

  test("solo Cartones America y no en reconocidos ni urbanos; en terceros lo asume la empresa", () => {
    expect(calcular(entrada({ pesoKg: 30_000, empresa: "ECOAMBIENTAL" })).despachos).toBe(0);
    expect(calcular(entrada({ pesoKg: 30_000, reconocido: true })).despachos).toBe(0);
    expect(calcular(entrada({ pesoKg: 30_000, urbano: true })).despachos).toBe(0);
    expect(calcular(entrada({ pesoKg: 30_000, empresa: "CARTONES AMERICA URBANO", urbano: true })).despachos).toBe(0);
    const t = calcular(entrada({ pesoKg: 30_000, grupo: "TERCEROS", valorTercero: 4_000_000 }));
    const t0 = calcular(entrada({ grupo: "TERCEROS", valorTercero: 4_000_000 }));
    expect(t.despachos).toBe(90_000);
    expect(t.saldoEmpresa).toBe(t0.saldoEmpresa - 90_000);
    expect(t.saldoBeneficiario).toBe(t0.saldoBeneficiario);
  });
});

describe("ordenAlfabetico", () => {
  test("por cliente y luego ciudad, sin importar mayusculas, tildes ni espacios", () => {
    const filas = [
      { cliente: "TOLUA", ciudad: "MEDELLIN" },
      { cliente: "aprorec", ciudad: "" },
      { cliente: "GESTIÓN AMBIENTAL", ciudad: "BOGOTA" },
      { cliente: " ALDAPLAST", ciudad: "BOGOTA" },
      { cliente: "TOLUA", ciudad: "BOGOTA" },
      { cliente: "GESTION AMBIENTAL", ciudad: "" },
    ];
    expect(ordenAlfabetico(filas, (f) => [f.cliente, f.ciudad]).map((f) => `${f.cliente.trim()} ${f.ciudad}`.trim())).toEqual([
      "ALDAPLAST BOGOTA",
      "aprorec",
      "GESTION AMBIENTAL",
      "GESTIÓN AMBIENTAL BOGOTA",
      "TOLUA BOGOTA",
      "TOLUA MEDELLIN",
    ]);
  });
});

describe("buscarComision por municipio de cargue y descargue", () => {
  const matriz = [
    { cliente: "TOLUA", comision: 0, tLopez: 0 },
    { cliente: "TOLUA", destino: "GIRARDOTA", comision: 100_000, tLopez: 50_000 },
    { cliente: "TOLUA", destino: "DUITAMA", comision: 50_000, tLopez: 50_000 },
    { cliente: "TOLUA", origen: "YUMBO", destino: "BOGOTA", comision: 60_000, tLopez: 50_000 },
    { cliente: "TOLUA", destino: "BOGOTA", comision: 55_000, tLopez: 50_000 },
    { cliente: "ABURRA", destino: "CALI", comision: 70_000, tLopez: 0 },
    { cliente: "PLASTICOS CALIBRADOS", comision: 130_000, tLopez: 0 },
    { cliente: "PORCELATINO", origen: "BUENAVENTURA", destino: "PEÑOL", comision: 170_000, tLopez: 50_000 },
  ];
  const com = (empresa: string, ruta: string | null) => buscarComision(matriz, empresa, false, ruta)?.comision;
  test("con manifiesto: por el destino de la ruta, el cliente se busca en la empresa", () => {
    expect(com("TOLUA MADERAS Y HERRAJES SAS", "YUMBO VALLE DEL CAUCA → GIRARDOTA ANTIOQUIA")).toBe(100_000);
    expect(com("TOLUA MADERAS Y HERRAJES SAS", "YUMBO VALLE DEL CAUCA → DUITAMA BOYACA")).toBe(50_000);
    expect(com("CORPORACION ABURRA LIMPIO", "ITAGUI ANTIOQUIA → CALI VALLE DEL CAUCA")).toBe(70_000);
  });
  test("la mas especifica gana: con cargue y descargue antes que solo descargue", () => {
    expect(com("TOLUA MADERAS Y HERRAJES SAS", "YUMBO VALLE DEL CAUCA → BOGOTA D.C.")).toBe(60_000);
    expect(com("TOLUA MADERAS Y HERRAJES SAS", "CALI VALLE DEL CAUCA → BOGOTA D.C.")).toBe(55_000);
  });
  test("sin fila del municipio: la general del cliente", () => {
    expect(com("TOLUA MADERAS Y HERRAJES SAS", "YUMBO VALLE DEL CAUCA → PEREIRA RISARALDA")).toBe(0);
  });
  test("sin manifiesto: el municipio escrito en el cliente", () => {
    expect(com("TOLUA-GIRARDOTA", null)).toBe(100_000);
    expect(com("TOLUA BTA-DUITAMA", null)).toBe(50_000);
    expect(com("ABURRA LIMPIO-CALI", null)).toBe(70_000);
  });
  test("municipios por palabras completas y sin tildes", () => {
    expect(com("PLASTICOS CALIBRADOS", "CALI VALLE DEL CAUCA → BOGOTA D.C.")).toBe(130_000);
    expect(com("PORCELATINO S.A.S", "BUENAVENTURA VALLE DEL CAUCA → EL PENOL ANTIOQUIA")).toBe(170_000);
  });
});
