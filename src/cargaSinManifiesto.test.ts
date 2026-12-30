import { describe, expect, it } from "vitest";
import { codigoMunicipio, conCargaManual, datosCargaSinManifiesto, facturaDeLaEmpresa, puntasDeRuta } from "./cargaSinManifiesto";

const viaje = (d: Partial<Parameters<typeof datosCargaSinManifiesto>[0]>) => ({
  empresa: null,
  rutaManual: null,
  concepto: null,
  facturaNumero: "7500",
  reconocidoDeViajeId: null,
  tarifaNombre: null,
  tarifaRazonSocial: null,
  ...d,
});

describe("datos de carga de los viajes sin manifiesto", () => {
  it("lee la ruta escrita", () => {
    expect(puntasDeRuta("CALI-CALI15")).toEqual(["CALI", "CALI"]);
    expect(puntasDeRuta("yumbo -cali")).toEqual(["YUMBO", "CALI"]);
    expect(puntasDeRuta("URBANO CALI")).toEqual(["CALI", "CALI"]);
    expect(puntasDeRuta("URBANO")).toBeNull();
    expect(puntasDeRuta(null)).toBeNull();
  });

  it("factura de la empresa: solo numeros", () => {
    expect(facturaDeLaEmpresa("7566")).toBe(true);
    expect(["ML-93", "MYC-527", "efectivo", "SIN FACTURA", null].map(facturaDeLaEmpresa)).toEqual([false, false, false, false, false]);
  });

  it("los urbanos de siempre", () => {
    expect(datosCargaSinManifiesto(viaje({ empresa: "CARTONES AMERICA URBANO", rutaManual: "CALI-CALI" }))).toMatchObject({
      codMunicipioCargue: "76001000",
      codMunicipioDescargue: "76001000",
      producto: "PAPEL CORRUGADO",
      remitente: { nit: "8600267594" },
      destinatario: { nit: "8600267594" },
      faltan: [],
    });
    expect(datosCargaSinManifiesto(viaje({ empresa: "COOP DE LA SABANA" }))).toMatchObject({
      codMunicipioCargue: "25473000",
      producto: "ROLLOS",
      remitente: { nit: "8320055691" },
      faltan: [],
    });
    expect(datosCargaSinManifiesto(viaje({ empresa: "TP FORMULADOS URBANOS", rutaManual: "yumbo -cali" }))).toMatchObject({
      codMunicipioCargue: "76892000",
      codMunicipioDescargue: "76001000",
      producto: "PEGANTE",
      destinatario: { nit: "9015639411" },
    });
  });

  it("no van: reconocidos, no se factura y otras transportadoras", () => {
    expect(datosCargaSinManifiesto(viaje({ empresa: "CARTONES AMERICA RECONOCIDO" }))).toBeNull();
    expect(datosCargaSinManifiesto(viaje({ empresa: "CORPORACION ABURRA LIMPIO", facturaNumero: "NO SE FACTURA" }))).toBeNull();
    expect(datosCargaSinManifiesto(viaje({ empresa: "CORONA", rutaManual: "SOPO-MEDELLIN", facturaNumero: "ML 92" }))).toBeNull();
    expect(datosCargaSinManifiesto(viaje({ empresa: "VIA CARGO", facturaNumero: null }))).toBeNull();
  });

  it("otro cliente facturado por la empresa: municipios de la ruta y lo demas por completar", () => {
    const d = datosCargaSinManifiesto(viaje({ empresa: "ARGLO", rutaManual: "MEDELLIN-CAJICA", facturaNumero: "7566" }), (n) =>
      n === "MEDELLIN" ? "05001000" : n === "CAJICA" ? "25126000" : null,
    );
    expect(d).toMatchObject({ codMunicipioCargue: "05001000", codMunicipioDescargue: "25126000" });
    expect(d?.faltan).toEqual(["producto", "remitente", "destinatario"]);
  });

  it("lo escrito a mano completa lo que falta y manda sobre la regla", () => {
    const d = datosCargaSinManifiesto(viaje({ empresa: "ARGLO", rutaManual: "MEDELLIN-CAJICA", facturaNumero: "7566" }), (n) =>
      n === "MEDELLIN" ? "05001000" : null,
    )!;
    expect(d.faltan).toEqual(["municipio de descargue", "producto", "remitente", "destinatario"]);
    const c = conCargaManual(d, {
      codMunicipioDescargue: "25126000",
      producto: "MADERA",
      remitenteNit: "900111",
      remitenteNombre: "ARGLO SAS",
      destinatarioTipoId: "C",
      destinatarioNit: "1234",
      destinatarioNombre: "JUAN",
    });
    expect(c).toMatchObject({
      codMunicipioCargue: "05001000",
      codMunicipioDescargue: "25126000",
      producto: "MADERA",
      remitente: { tipoId: "N", nit: "900111" },
      destinatario: { tipoId: "C" },
    });
    expect(c.faltan).toEqual([]);
    expect(conCargaManual(d, null)).toBe(d);
  });

  it("codigo de municipio de 5 u 8 digitos", () => {
    expect(codigoMunicipio("25473")).toBe("25473000");
    expect(codigoMunicipio("05001000")).toBe("05001000");
    expect(codigoMunicipio("")).toBeNull();
    expect(() => codigoMunicipio("Cali")).toThrow(/DIVIPOLA/);
  });
});
