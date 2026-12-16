import { describe, expect, test, vi } from "vitest";

// Los modulos importan la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { fleteDeTarifa, tarifaEn, vigenciaEn } from "./tarifasFlete";
import type { TarifaMatriz, VigenciaTarifa } from "./tarifasFlete";
import { valorDeFlete } from "./tarifasVigencias";

// Cali-Itagui (Aburra): 119.400 por tonelada desde siempre, 122.900 desde el 01/11.
const vigencias: VigenciaTarifa[] = [
  { id: 3, desde: "2026-11-01", valor: 122_900, valorAcordado: 120_000, tipoAcordado: "TON" },
  { id: 2, desde: "2026-10-29", valor: 119_400, valorAcordado: 110_000, tipoAcordado: "TON" },
  { id: 1, desde: "2000-01-01", valor: 119_400, valorAcordado: null, tipoAcordado: null },
];
const tarifa: TarifaMatriz = {
  id: 3,
  nombre: "ABURRA LIMPIO CALI-ITAGUI",
  razonSocial: "CORPORACION ABURRA LIMPIO",
  valor: 122_900,
  tipo: "TON",
  pesoMinimoKg: null,
  pesoFijoKg: null,
  vigencias,
};

describe("matriz de fletes con vigencias", () => {
  test("rige la vigencia mas reciente que empezo en o antes de la fecha del viaje", () => {
    expect(vigenciaEn(vigencias, "2026-09-15")?.id).toBe(1);
    expect(vigenciaEn(vigencias, "2026-10-29")?.id).toBe(2);
    expect(vigenciaEn(vigencias, "2026-10-31")?.id).toBe(2);
    expect(vigenciaEn(vigencias, "2026-12-15")?.id).toBe(3);
    expect(vigenciaEn(vigencias, "1999-12-31")).toBeNull();
  });

  test("un viaje de septiembre registrado hoy se factura con el valor de septiembre", () => {
    expect(tarifaEn(tarifa, "2026-09-15").valor).toBe(119_400);
    expect(fleteDeTarifa(tarifaEn(tarifa, "2026-09-15"), 34_000).tarifaKilo).toBeCloseTo(119.4);
    expect(fleteDeTarifa(tarifaEn(tarifa, "2026-12-15"), 34_000).tarifaKilo).toBeCloseTo(122.9);
    // Sin vigencias: el valor de hoy.
    expect(tarifaEn({ ...tarifa, vigencias: [] }, "2026-09-15").valor).toBe(122_900);
  });

  test("valor del flete como en el cuadro", () => {
    const base = { tipoFlete: "KILO", valorFijo: null, tarifaKilo: 119.4, pesoFacturadoKg: null, pesoKg: 34_000, fleteAdicional: null };
    expect(valorDeFlete(base)).toBe(4_059_600);
    expect(valorDeFlete({ ...base, pesoFacturadoKg: 35_000, fleteAdicional: 300_000 })).toBe(4_479_000);
    expect(valorDeFlete({ ...base, tipoFlete: "FIJO", valorFijo: 3_200_000 })).toBe(3_200_000);
    expect(valorDeFlete({ ...base, pesoKg: null })).toBeNull();
  });
});
