import { describe, expect, it } from "vitest";
import { avisoCopias } from "./respaldos";

const ahora = new Date("2026-12-23T18:00:00Z");
const hace = (h: number) => new Date(ahora.getTime() - h * 3_600_000);

describe("avisoCopias", () => {
  it("no avisa si las copias no estan instaladas", () => {
    expect(avisoCopias({ instaladas: false, ultimaBuena: null, ultimaEnviada: null, ultimoMensaje: "" }, ahora)).toBeNull();
  });
  it("no avisa con una copia de anoche que llego al PC", () => {
    expect(avisoCopias({ instaladas: true, ultimaBuena: hace(11), ultimaEnviada: hace(11), ultimoMensaje: "" }, ahora)).toBeNull();
  });
  it("urgente si la ultima copia buena es de hace mas de 30 horas, con el mensaje del fallo", () => {
    const a = avisoCopias({ instaladas: true, ultimaBuena: hace(35), ultimaEnviada: hace(35), ultimoMensaje: "Fallo mysqldump: x" }, ahora);
    expect(a?.nivel).toBe("urgente");
    expect(a?.detalle).toBe("Fallo mysqldump: x");
    expect(avisoCopias({ instaladas: true, ultimaBuena: null, ultimaEnviada: null, ultimoMensaje: "" }, ahora)?.nivel).toBe("urgente");
  });
  it("atencion si las copias se hacen pero no llegan al PC hace mas de 3 dias", () => {
    expect(avisoCopias({ instaladas: true, ultimaBuena: hace(10), ultimaEnviada: hace(80), ultimoMensaje: "" }, ahora)?.nivel).toBe("atencion");
    expect(avisoCopias({ instaladas: true, ultimaBuena: hace(10), ultimaEnviada: hace(60), ultimoMensaje: "" }, ahora)).toBeNull();
  });
});
