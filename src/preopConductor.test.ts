import { describe, expect, it } from "vitest";
import { aplicaPreop, leerEleccion, mensajeConductor, respuestasDelConductor, resumenProblemas, TARJETAS } from "./preopConductor";

const SUGERIDAS = {
  placa: "JTY219",
  conductor: "JUAN PEREZ",
  responsable: "OTRO",
  ciudadOrigenCodigo: "76001000",
  ciudadOrigenViaje: "CALI VALLE",
  eps: "SURA",
  frenos: "No cumple",
  frenosNovedad: "de la vez pasada",
  tipoVehiculo: "TRACTOMULA TRES TROQUES",
};
const TODO_BIEN = { salud: "si", descanso: "MAS DE 7 HORAS", problemas: [], notas: {} };

describe("preoperacional del conductor", () => {
  it("todo bien: lo sugerido, todo en la respuesta buena, sin novedades de antes y aprobado", () => {
    const r = respuestasDelConductor(SUGERIDAS, TODO_BIEN, { kilometraje: 510696.4, ahora: "2026-12-24" });
    expect(r).toMatchObject({
      placa: "JTY219",
      conductor: "JUAN PEREZ",
      responsable: "JUAN PEREZ",
      ciudadOrigen: "CALI",
      eps: "SURA",
      tipoVehiculo: "TRACTOMULA TRES TROQUES",
      frenos: "Cumple",
      cinturon: "Sí",
      saludOptima: "Sí",
      descanso: "MAS DE 7 HORAS",
      kilometraje: "510696",
      fechaInspeccion: "2026-12-24",
      aprobo: "Sí",
    });
    expect(r.frenosNovedad).toBeUndefined();
    expect(r.ciudadOrigenCodigo).toBeUndefined();
    expect(resumenProblemas(r)).toEqual([]);
  });

  it("con un problema: la pregunta queda mala con su novedad y no aprueba", () => {
    const r = respuestasDelConductor(
      SUGERIDAS,
      { ...TODO_BIEN, problemas: ["luces", "cinturon"], notas: { luces: "Stop derecho fundido" } },
      { ahora: "2026-12-24" },
    );
    expect([r.luces, r.lucesNovedad, r.direccionales]).toEqual(["No cumple", "Stop derecho fundido", "Sí"]);
    expect([r.cinturon, r.cinturonNovedad]).toEqual(["No", "Reportado por el conductor"]);
    expect(r.aprobo).toBe("No");
    expect(resumenProblemas(r)).toEqual(["Luces (Stop derecho fundido)", "Cinturón de seguridad"]);
  });

  it("salud y descanso", () => {
    const r = respuestasDelConductor(
      SUGERIDAS,
      { salud: "no", descanso: "NO DESCANSO", problemas: [], notas: { salud: "dolor de cabeza" } },
      { ahora: "2026-12-24" },
    );
    expect([r.saludOptima, r.descanso, r.aprobo, r.otrasNovedades]).toEqual(["No", "NO DESCANSO", "No", "dolor de cabeza"]);
    expect(resumenProblemas(r)).toEqual(["No se siente bien para manejar", "Descanso: No descansé"]);
  });

  it("lee el formulario e ignora lo que no conoce", () => {
    expect(leerEleccion({ salud: "si", descanso: "DE 3 A 6 HORAS", problemas: "frenos,radiador,frenos", nota_frenos: " suenan ", nota_x: "?" })).toEqual({
      salud: "si",
      descanso: "DE 3 A 6 HORAS",
      problemas: ["frenos"],
      notas: { frenos: "suenan" },
    });
    expect(leerEleccion({ salud: "", descanso: "MAS DE 7 HORAS" })).toBeNull();
    expect(leerEleccion({ salud: "si", descanso: "otra" })).toBeNull();
  });

  it("las tarjetas cubren todas las preguntas de la inspeccion sin repetir", () => {
    const claves = TARJETAS.flatMap((t) => t.items.map((i) => i.clave));
    expect(new Set(claves).size).toBe(claves.length);
    for (const c of [
      "cabina",
      "direccionales",
      "luces",
      "cinturon",
      "limpiabrisas",
      "frenos",
      "espejos",
      "equipoCarretera",
      "llantas",
      "presionLlantas",
      "bastidores",
      "tanque",
      "paredesPisos",
      "puertas",
      "parachoques",
      "epp",
      "botiquin",
      "extintor",
      "saludOptima",
    ])
      expect(claves).toContain(c);
  });

  it("solo aplica a viajes de SOFI, no anulados, desde la fecha de arranque", () => {
    const desde = "2026-12-24T05:00:00Z";
    const v = { id: 1, origen: "TMS", estado: "CONFIRMADO", fechaCreacion: new Date("2026-12-24T10:00:00Z") };
    expect(aplicaPreop(v, desde)).toBe(true);
    expect(aplicaPreop({ ...v, fechaCreacion: new Date("2026-12-23T10:00:00Z") }, desde)).toBe(false);
    expect(aplicaPreop({ ...v, origen: "PORTAL" }, desde)).toBe(false);
    expect(aplicaPreop({ ...v, estado: "ANULADO" }, desde)).toBe(false);
  });

  it("el mensaje no menciona a la oficina", () => {
    const m = mensajeConductor({ conductor: "JUAN PEREZ", placa: "JTY219", empresa: "TRANSPORTES", enlace: "https://x/f/p/abc" });
    expect(m).toContain("https://x/f/p/abc");
    expect(m.toLowerCase()).not.toContain("oficina");
  });
});
