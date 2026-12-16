import { describe, expect, test, vi } from "vitest";

// El modulo importa la conexion a MySQL; estas pruebas no tocan la base.
vi.mock("./db", () => ({ pool: {} }));

import { armarControl } from "./excedentes";
import { valorAcordadoDe } from "./valorAcordado";

describe("valor acordado de un viaje (acuerdos de excedente)", () => {
  const base = { pesoKg: 32_700, acordadoTarifa: null, valorAcordadoManual: null, cruceExcedente: false, valorFlete: 3_984_495 };

  test("sin acuerdo no hay valor acordado: el viaje vale lo de la factura", () => {
    expect(valorAcordadoDe(base)).toBeNull();
  });

  test("por tonelada sobre el peso de la remision, o fijo por viaje (como el Excel de Aburra)", () => {
    // 100.000 por tonelada x 32,7 t = 3.270.000 (SPI-982 del 20/08).
    expect(valorAcordadoDe({ ...base, acordadoTarifa: "TON|100000.00" })).toBe(3_270_000);
    // Bogota: 3.200.000 por viaje sin importar el peso.
    expect(valorAcordadoDe({ ...base, acordadoTarifa: "FIJO|3200000.00" })).toBe(3_200_000);
    // Sin peso no se puede calcular por tonelada.
    expect(valorAcordadoDe({ ...base, pesoKg: null, acordadoTarifa: "TON|100000" })).toBeNull();
  });

  test("el escrito a mano manda; un cruce sin acuerdo vale su flete", () => {
    expect(valorAcordadoDe({ ...base, acordadoTarifa: "TON|100000", valorAcordadoManual: 3_300_000 })).toBe(3_300_000);
    expect(valorAcordadoDe({ ...base, cruceExcedente: true, valorFlete: 3_000_000 })).toBe(3_000_000);
  });
});

describe("control del excedente", () => {
  const acuerdo = { id: 1, cliente: "CORPORACION ABURRA LIMPIO", desde: "2026-08-19", saldoInicial: 0, nota: null };
  const viaje = (id: number, fecha: string, factura: number | null, acordado: number | null, otros: Record<string, unknown> = {}) => ({
    id,
    fecha,
    placa: "SPI982",
    empresa: "CORPORACION ABURRA LIMPIO",
    manifiesto: null,
    remision: null,
    pesoKg: 30_000,
    facturaNumero: "7186",
    facturaFecha: fecha,
    valorFlete: factura,
    valorAcordado: acordado,
    cruceExcedente: false,
    anulado: false,
    ...otros,
  });
  const clienteDe = (f: { empresa: string }) => f.empresa;

  test("cada viaje suma su diferencia y el de cruce resta lo acordado (saldo a favor del cliente)", () => {
    const c = armarControl(
      acuerdo,
      [],
      [
        viaje(2, "2026-08-20", 3_732_265.5, 3_063_000),
        viaje(1, "2026-08-20", 3_984_495, 3_270_000),
        // Cruce: planillado por el cliente, sin factura.
        viaje(3, "2026-09-14", 3_000_000, 3_000_000, { cruceExcedente: true, facturaNumero: "NO SE FACTURA" }),
      ],
      clienteDe,
    );
    expect(c.viajes.map((v) => v.id)).toEqual([1, 2, 3]);
    expect(c.viajes.map((v) => v.diferencia)).toEqual([714_495, 669_265.5, -3_000_000]);
    expect(c.viajes[2]).toMatchObject({ valorFactura: 0, cruce: true, facturaNumero: null });
    expect(c.saldo).toBe(714_495 + 669_265.5 - 3_000_000);
    expect(c.valorViaje).toBe(3_063_000);
  });

  test("parte del saldo inicial y avisa cuando ya alcanza para un viaje de cruce", () => {
    const c = armarControl({ ...acuerdo, saldoInicial: 2_074_649.82 }, [], [viaje(1, "2026-12-02", 4_062_422, 3_600_000)], clienteDe);
    expect(c.saldo).toBe(2_537_071.82);
    expect(c.alcanzaCruce).toBe(false);
    const d = armarControl({ ...acuerdo, saldoInicial: 3_500_000 }, [], [viaje(1, "2026-12-02", 4_062_422, 3_600_000)], clienteDe);
    expect(d.alcanzaCruce).toBe(true);
  });

  test("solo los del cliente, desde que rige, no anulados y con valor acordado", () => {
    const c = armarControl(
      acuerdo,
      [],
      [
        viaje(1, "2026-08-18", 4_000_000, 3_000_000),
        viaje(2, "2026-08-20", 4_000_000, 3_000_000, { anulado: true }),
        viaje(3, "2026-08-20", 4_000_000, null),
        viaje(4, "2026-08-20", 4_000_000, 3_000_000, { empresa: "CORAME" }),
        viaje(5, "2026-08-20", 4_000_000, 3_000_000, { empresa: " corporacion  aburra limpio " }),
      ],
      clienteDe,
    );
    expect(c.viajes.map((v) => v.id)).toEqual([5]);
  });
});
