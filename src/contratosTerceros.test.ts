import { describe, expect, test } from "vitest";
import {
  cambiosDesdeFirma,
  celularWhatsapp,
  condicionesDe,
  diasEntre,
  documentoContratoHtml,
  esc,
  fechaEnLetras,
  firmaValida,
  hashToken,
  huellaContrato,
  llenarContrato,
  nuevoToken,
  textoContratoHtml,
  tipoDocumento,
} from "./contratosTerceros";
import type { OrdenViaje } from "./contratosTerceros";

const orden = (): OrdenViaje => ({
  manifiesto: "00007100",
  radicado: "123",
  fechaExpedicion: "21/12/2026",
  placa: "XYZ-123",
  remolque: null,
  conductor: { nombre: "Conductor Prueba", cedula: "1000000001" },
  titular: { nombre: "Propietario Prueba", id: "C 1234567890" },
  origen: "Bogota",
  destino: "Cali",
  remesas: [],
  valores: {
    flete: 3_000_000,
    retencionFuente: 30_000,
    retencionIca: 12_000,
    otrasRetenciones: 0,
    anticipo: 1_000_000,
    saldo: 1_958_000,
    fechaPagoSaldo: null,
    lugarPago: null,
  },
  observaciones: null,
});

describe("contrato con los terceros", () => {
  test("llena los marcadores y avisa los que faltan", () => {
    const r = llenarContrato("Placa: {placa}, Modelo: {modelo}. {propietario} ({placa}).", { placa: "XYZ123", propietario: "Ana", modelo: " " });
    expect(r.texto).toBe("Placa: XYZ123, Modelo: ________. Ana (XYZ123).");
    expect(r.faltan).toEqual(["modelo"]);
  });

  test("la firma es un PNG en data URL de tamano razonable", () => {
    const png = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(800, 1)]).toString("base64");
    expect(firmaValida(`data:image/png;base64,${png}`)).toBe(true);
    expect(firmaValida("data:image/png;base64,AAAA")).toBe(false);
    expect(firmaValida(`data:image/jpeg;base64,${png}`)).toBe(false);
    expect(firmaValida(`data:image/png;base64,${Buffer.alloc(900, 1).toString("base64")}`)).toBe(false);
    expect(firmaValida(`data:image/png;base64,${png}"><script>`)).toBe(false);
    expect(firmaValida(`data:image/png;base64,${"A".repeat(400_000)}`)).toBe(false);
    expect(firmaValida(undefined)).toBe(false);
  });

  test("dias para pagar el saldo: de la fecha de cargue a la de pago", () => {
    expect(diasEntre("01/12/2026", "31/12/2026")).toBe(30);
    expect(diasEntre("2026-12-01", "2027-01-15")).toBe(45);
    expect(diasEntre("01/12/2026", null)).toBe(null);
  });

  test("si cambia el flete o el anticipo despues de firmar, la firma ya no vale", () => {
    const firmada = condicionesDe(orden());
    expect(cambiosDesdeFirma(firmada, condicionesDe(orden()))).toEqual([]);
    const otra = orden();
    otra.valores.flete = 3_200_000;
    otra.valores.anticipo = 1_200_000;
    expect(cambiosDesdeFirma(firmada, condicionesDe(otra))).toEqual(["el flete", "el anticipo"]);
    // La placa se compara sin guion ni mayusculas.
    const misma = orden();
    misma.placa = "xyz123";
    expect(cambiosDesdeFirma(firmada, condicionesDe(misma))).toEqual([]);
  });

  test("celular de WhatsApp: 10 digitos que empiezan por 3", () => {
    expect(celularWhatsapp("300 123 4567")).toBe("573001234567");
    expect(celularWhatsapp("+57 300-123-4567")).toBe("573001234567");
    expect(celularWhatsapp("6011234567")).toBeNull();
    expect(celularWhatsapp("")).toBeNull();
  });

  test("el enlace guarda solo el hash de un codigo al azar", () => {
    const a = nuevoToken();
    const b = nuevoToken();
    expect(a.token).not.toBe(b.token);
    expect(a.token.length).toBeGreaterThanOrEqual(30);
    expect(a.hash).toBe(hashToken(a.token));
    expect(a.hash).toMatch(/^[0-9a-f]{64}$/);
  });

  test("la huella cambia si cambia el texto, la orden o la firma", () => {
    const h = huellaContrato("texto", orden(), "firma");
    expect(huellaContrato("texto", orden(), "firma")).toBe(h);
    expect(huellaContrato("texto.", orden(), "firma")).not.toBe(h);
    expect(huellaContrato("texto", orden(), "otra")).not.toBe(h);
    const o = orden();
    o.valores.anticipo = 1;
    expect(huellaContrato("texto", o, "firma")).not.toBe(h);
  });

  test("el documento escapa los datos y muestra la firma o el espacio pendiente", () => {
    const empresa = { nombre: "Empresa <S.A.S>", nit: "900", direccion: "", telefono: "", municipio: "Soacha" };
    const valores = { propietario: "Ana <b>", documento: "123", tipo_documento: "NIT", fecha_cargue: "01/12/2026" };
    const sin = documentoContratoHtml({ texto: "CLÁUSULA PRIMERA.\nTexto.", valores, orden: orden(), empresa, logo: null, firma: null });
    expect(sin).toContain("Pendiente de firma");
    expect(sin).toContain("Ana &lt;b&gt;");
    expect(sin).toContain("Empresa &lt;S.A.S&gt;");
    expect(sin).not.toContain("Ana <b>");
    const con = documentoContratoHtml({
      texto: "x",
      valores,
      orden: orden(),
      empresa,
      logo: null,
      firma: { imagen: "data:image/png;base64,AAA", firmadoEn: new Date("2026-12-01T15:00:00Z"), ip: "1.2.3.4", agente: "Movil", huella: "abc" },
    });
    expect(con).toContain('<img src="data:image/png;base64,AAA"');
    expect(con).toContain("Huella del documento (SHA-256): abc");
    expect(con).not.toContain("Pendiente de firma");
  });

  test("fecha en letras, tipo de documento y texto seguro en HTML", () => {
    expect(fechaEnLetras("2026-12-05")).toEqual({ dia: "5", mes: "diciembre", anio: "2026" });
    expect(tipoDocumento("N")).toBe("NIT");
    expect(tipoDocumento("C")).toBe("cédula de ciudadanía");
    expect(esc('<b>"x"</b>')).toBe("&lt;b&gt;&quot;x&quot;&lt;/b&gt;");
    expect(textoContratoHtml("CLÁUSULA PRIMERA. - OBJETO:\nEl <transportador>.")).toBe(
      '<p class="clausula">CLÁUSULA PRIMERA. - OBJETO:</p><p>El &lt;transportador&gt;.</p>',
    );
  });
});
