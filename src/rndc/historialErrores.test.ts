import { describe, expect, it } from "vitest";
import { filaError } from "./historialErrores";

const base = {
  viajeId: 616,
  documento: "MANIFIESTO" as const,
  numero: "00007143",
  placa: "XJA905",
  conductorId: 128,
  conductor: "JUAN JOSE LANCHEROS SALAZAR",
};

describe("filaError", () => {
  it("saca el codigo del mensaje del RNDC si no vino", () => {
    const f = filaError({ ...base, mensaje: "  Error MAN246: La categoria de la licencia del conductor está incorrecta\n Usuario: 30607 " });
    expect(f.codigo).toBe("MAN246");
    expect(f.mensaje).toBe("Error MAN246: La categoria de la licencia del conductor está incorrecta\n Usuario: 30607");
  });

  it("respeta el codigo que ya trae el cliente del RNDC", () => {
    expect(filaError({ ...base, mensaje: "Error MAN246: ...", codigo: "MAN999" }).codigo).toBe("MAN999");
  });

  it("sin codigo reconocible (falla de conexion) queda null", () => {
    const f = filaError({ ...base, documento: "REMESA", mensaje: "No se pudo conectar con el RNDC (tiempo agotado)." });
    expect(f.codigo).toBeNull();
    expect(f.documento).toBe("REMESA");
  });

  it("recorta mensajes muy largos y acepta mensaje vacio", () => {
    expect(filaError({ ...base, mensaje: "x".repeat(5000) }).mensaje).toHaveLength(4000);
    expect(filaError({ ...base, mensaje: null })).toMatchObject({ mensaje: null, codigo: null });
  });
});
