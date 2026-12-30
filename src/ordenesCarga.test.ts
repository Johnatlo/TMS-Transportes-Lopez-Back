import { describe, expect, it } from "vitest";
import { citaEnTexto, citaValida, codigoOrden, documentoOrdenHtml, mensajeOrdenConductor, validarOrden } from "./ordenesCarga";
import type { OrdenCarga } from "./ordenesCarga";

const orden: OrdenCarga = {
  id: 7,
  numero: 7,
  codigo: "OC-0007",
  estado: "PENDIENTE",
  vencida: false,
  vehiculoId: 1,
  placa: "ABC123",
  configuracion: "3S3",
  remolqueId: null,
  remolque: "R12345",
  conductorId: 2,
  conductor: "JUAN PEREZ GOMEZ",
  cedula: "1234567",
  celularConductor: null,
  remitenteId: 9,
  plantillaId: 3,
  plantilla: "Cliente Bogota-Cali",
  cliente: "CLIENTE <SA>",
  cargue: { nombre: "BODEGA UNO", nit: "900111222", sede: "Planta", direccion: "Calle 1 # 2-3", ciudad: "BOGOTA" },
  origenCodigo: "11001000",
  origen: "BOGOTA",
  destinatario: "BODEGA DOS",
  destino: "CALI",
  producto: "Papel",
  citaCargue: "2026-12-31 14:30",
  observaciones: null,
  viajeId: null,
  manifiesto: null,
  creadoEn: "2026-12-30T15:00:00.000Z",
  creadoPor: "Ana",
  preop: null,
};
const empresa = { nombre: "EMPRESA", nit: "900", direccion: "Dir", telefono: "300", municipio: "Bogota" };

describe("ordenes de carga", () => {
  it("numera OC-0007 y lee la cita", () => {
    expect(codigoOrden(7)).toBe("OC-0007");
    expect(citaValida("2026-12-31T14:30")).toBe("2026-12-31 14:30:00");
    expect(citaValida("2026-12-31 07:05")).toBe("2026-12-31 07:05:00");
    expect(() => citaValida("31/12/2026")).toThrow(/cita/);
    expect(() => citaValida("2026-12-31T25:00")).toThrow(/cita/);
    expect(citaEnTexto("2026-12-31 14:30")).toBe("31/12/2026 a las 2:30 p. m.");
    expect(citaEnTexto("2026-12-31 00:05")).toBe("31/12/2026 a las 12:05 a. m.");
  });

  it("valida lo que pide una orden", () => {
    expect(validarOrden({ vehiculoId: "1", conductorId: 2, plantillaId: 3, citaCargue: "2026-12-31T14:30", observaciones: "  " })).toEqual({
      vehiculoId: 1,
      conductorId: 2,
      plantillaId: 3,
      remitenteId: null,
      remolqueId: null,
      citaCargue: "2026-12-31 14:30:00",
      observaciones: null,
    });
    expect(() => validarOrden({ conductorId: 2, plantillaId: 3, citaCargue: "2026-12-31T14:30" })).toThrow(/vehiculo/);
    // Solo el lugar de cargue (el cliente y el destino se saben al salir).
    expect(validarOrden({ vehiculoId: 1, conductorId: 2, remitenteId: 9, citaCargue: "2026-12-31T14:30" })).toMatchObject({
      plantillaId: null,
      remitenteId: 9,
    });
    expect(() => validarOrden({ vehiculoId: 1, conductorId: 2, citaCargue: "2026-12-31T14:30" })).toThrow(/lugar de cargue/);
  });

  it("el documento dice que el vehiculo lo envia la empresa y a donde va a cargar (escapado)", () => {
    const h = documentoOrdenHtml(orden, empresa, null);
    expect(h).toContain("Orden de carga No. OC-0007");
    expect(h).toContain("son enviados por nuestra empresa para cargar en");
    expect(h).toContain("BODEGA UNO");
    expect(h).toContain("31/12/2026 a las 2:30 p. m.");
    expect(h).toContain("CLIENTE &lt;SA&gt;");
    expect(documentoOrdenHtml({ ...orden, estado: "ANULADA" }, empresa, null)).toContain("ANULADA");
    const sinCarga = documentoOrdenHtml(
      { ...orden, plantillaId: null, plantilla: null, cliente: null, destinatario: null, destino: null, producto: null },
      empresa,
      null,
    );
    expect(sinCarga).toContain("BODEGA UNO");
    expect(sinCarga).toContain("se confirman al expedir");
    expect(sinCarga).not.toContain("CLIENTE &lt;SA&gt;");
  });

  it("el mensaje al conductor lleva la orden y, si falta, el preoperacional", () => {
    const m = mensajeOrdenConductor({ o: orden, empresa: "EMPRESA", enlaceOrden: "https://x/f/o/a", enlacePreop: "https://x/f/p/b" });
    expect(m).toContain("OC-0007");
    expect(m).toContain("https://x/f/o/a");
    expect(m).toContain("https://x/f/p/b");
    expect(m.toLowerCase()).not.toContain("oficina");
    expect(mensajeOrdenConductor({ o: orden, empresa: "EMPRESA", enlaceOrden: "https://x/f/o/a", enlacePreop: null })).not.toContain("/f/p/");
  });
});
