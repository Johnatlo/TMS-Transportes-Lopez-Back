import { describe, expect, test } from "vitest";
import {
  cambiosDesdeFirma,
  celularWhatsapp,
  condicionesDe,
  documentoCorrecto,
  esc,
  fechaEnLetras,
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

  test("la firma pide los ultimos 4 digitos del documento", () => {
    expect(documentoCorrecto("1234567890", "7890")).toBe(true);
    expect(documentoCorrecto("C 1.234.567.890", "7890")).toBe(true);
    expect(documentoCorrecto("1234567890", "7891")).toBe(false);
    expect(documentoCorrecto("1234567890", "890")).toBe(false);
    expect(documentoCorrecto("123", "0123")).toBe(false);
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

  test("la huella cambia si cambia el texto o la orden", () => {
    const h = huellaContrato("texto", orden());
    expect(huellaContrato("texto", orden())).toBe(h);
    expect(huellaContrato("texto.", orden())).not.toBe(h);
    const o = orden();
    o.valores.anticipo = 1;
    expect(huellaContrato("texto", o)).not.toBe(h);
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
