import { describe, expect, test, vi } from "vitest";

// El modulo importa la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { buscarComision } from "./rentabilidad";
import type { ComisionCliente } from "./rentabilidad";

const matriz: ComisionCliente[] = [
  { cliente: "PORCELATINO", comision: 100_000, tLopez: 0 },
  { cliente: "PORCELATINO", comision: 150_000, tLopez: 0, origen: "BUENAVENTURA", destino: "YUMBO" },
  { cliente: "PORCELATINO", comision: 300_000, tLopez: 0, origen: "BUENAVENTURA", destino: "MEDELLIN" },
  { cliente: "PORCELATINO", comision: 250_000, tLopez: 0, origen: "YUMBO", destino: "MEDELLIN" },
  { cliente: "CORAME", comision: 130_000, tLopez: 50_000 },
];

describe("comision de Porcelatino por origen y destino", () => {
  test("cada combinacion de origen y destino tiene su comision", () => {
    expect(buscarComision(matriz, "PORCELATINO S.A.S", false, "BUENAVENTURA VALLE DEL CAUCA → YUMBO VALLE DEL CAUCA")?.comision).toBe(150_000);
    expect(buscarComision(matriz, "PORCELATINO S.A.S", false, "BUENAVENTURA VALLE DEL CAUCA → MEDELLIN ANTIOQUIA")?.comision).toBe(300_000);
    // El mismo destino con otro origen es otra comision.
    expect(buscarComision(matriz, "PORCELATINO S.A.S", false, "YUMBO VALLE DEL CAUCA → MEDELLIN ANTIOQUIA")?.comision).toBe(250_000);
  });

  test("una ruta sin fila propia usa la general del cliente; los demas clientes, igual que siempre", () => {
    expect(buscarComision(matriz, "PORCELATINO S.A.S", false, "BUENAVENTURA VALLE DEL CAUCA → BOGOTA D.C.")?.comision).toBe(100_000);
    expect(buscarComision(matriz, "CARTONES AMERICA", false, "SOACHA → CALI")?.comision).toBe(130_000);
  });

  test("sin ruta del manifiesto, se busca el origen y el destino en lo escrito del viaje", () => {
    expect(buscarComision(matriz, "PORCELATINO B/VENTURA - BUENAVENTURA-YUMBO", false, null)?.comision).toBe(150_000);
    expect(buscarComision(matriz, "PORCELATINO-YUMBO", false, null)?.comision).toBe(100_000);
  });
});
