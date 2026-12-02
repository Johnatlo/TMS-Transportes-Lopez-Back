import { describe, expect, test, vi } from "vitest";

// El modulo importa la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { esReconocidoPorNombre, SQL_NO_RECONOCIDO } from "./cuadro";

describe("reconocidos escritos a mano", () => {
  test("el cliente que dice RECONOCIDO es reconocido (de la empresa), los demas no", () => {
    expect(["CORAME RECONOCIDO", "CARTONES AMERICA RECONOCIDO", "cartones america reconocida"].map(esReconocidoPorNombre)).toEqual([true, true, true]);
    expect(["CARTONES AMERICA", "CORAME", null].map(esReconocidoPorNombre)).toEqual([false, false, false]);
  });

  test("las cuentas de los conductores y la nomina dejan por fuera los dos tipos de reconocido", () => {
    expect(SQL_NO_RECONOCIDO).toContain("c.reconocidoDeViajeId IS NULL");
    expect(SQL_NO_RECONOCIDO).toContain("NOT LIKE '%RECONOCID%'");
  });
});
