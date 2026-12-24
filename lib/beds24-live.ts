// Módulo server-only: lee BEDS24_LONG_LIFE_TOKEN de env y solo se importa desde
// componentes de servidor. No importar desde componentes cliente.
//
// Disponibilidad EN VIVO de Beds24 para el listado, la ficha y su calendario.
//
// Por qué no usamos el caché de fetch de Next (`next: { revalidate }`): es
// "stale-while-revalidate" — después de la ventana, el PRIMER visitante recibe la
// respuesta guardada (que puede tener horas) mientras se pide otra por detrás.
// Eso hizo que Lam7+8 se viera disponible horas después de reservarse (23-dic-2026).
// Aquí guardamos en memoria con caducidad DURA: nunca se entrega un dato de más
// de TTL_MS. Si Beds24 falla (p.ej. sin créditos mientras corre la tarea de la
// caché), se usa el último dato bueno si tiene menos de STALE_MAX_MS; si no, null
// y el llamador cae a la caché empaquetada.
import { evaluate, type AvailResult, type SearchInput } from "./availability";
import type { CalendarDay, Property } from "./types";
import cacheJson from "@/data/beds24-cache.json";
import depsJson from "@/data/beds24-deps.json";

const BASE = "https://api.beds24.com/v2";
const TTL_MS = 90_000;
const STALE_MAX_MS = 10 * 60_000;
const DEFAULT_HORIZON_DAYS = 180;

// Todas las unidades conocidas: una sola llamada (1 crédito) las trae todas.
const ALL_ROOM_IDS: string[] = Object.keys((cacheJson as any).rooms || {});

// Grafo de dependencias de Beds24 (lo escribe scripts/sync-cache.mjs):
//  inc[r]  = "Include Bookings from" → reservas de esas unidades bloquean r
//  reqs[r] = "Requires Availability in" → r (combo) necesita esas unidades libres
const DEPS: { inc: Record<string, string[]>; reqs: Record<string, string[]> } = {
  inc: (depsJson as any).inc || {},
  reqs: (depsJson as any).reqs || {},
};

function addDaysISO(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/** "Hoy" en Ciudad de México (UTC-6, sin horario de verano desde 2022). */
export function todayMx(): string {
  return new Date(Date.now() - 6 * 3600_000).toISOString().slice(0, 10);
}

// --- memo en memoria con caducidad dura ---------------------------------------
type Slot<T> = { at: number; value: T | null; inflight?: Promise<T | null> };
const memo = new Map<string, Slot<any>>();

async function remember<T>(key: string, fetcher: () => Promise<T | null>): Promise<T | null> {
  const now = Date.now();
  const slot = memo.get(key) as Slot<T> | undefined;
  if (slot?.value != null && now - slot.at < TTL_MS) return slot.value;
  if (slot?.inflight) return slot.inflight;

  const inflight = fetcher()
    .catch(() => null)
    .then((value) => {
      if (value != null) {
        memo.set(key, { at: Date.now(), value });
        return value;
      }
      // Falló: último dato bueno si no es demasiado viejo.
      const prev = memo.get(key) as Slot<T> | undefined;
      if (prev?.value != null && Date.now() - prev.at < STALE_MAX_MS) {
        memo.set(key, { at: prev.at, value: prev.value });
        return prev.value;
      }
      memo.delete(key);
      return null;
    });
  memo.set(key, { at: slot?.at ?? 0, value: slot?.value ?? null, inflight });
  return inflight;
}

async function beds24Get(path: string): Promise<any | null> {
  const token = process.env.BEDS24_LONG_LIFE_TOKEN;
  if (!token) return null;
  try {
    const res = await fetch(`${BASE}${path}`, {
      headers: { accept: "application/json", token },
      cache: "no-store",
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    return data?.success === false ? null : data;
  } catch {
    return null;
  }
}

// --- calendario de todas las unidades ------------------------------------------
type LiveMaps = Record<string, Record<string, CalendarDay>>;

async function fetchAllCalendars(startDate: string, endDate: string): Promise<LiveMaps | null> {
  if (ALL_ROOM_IDS.length === 0) return null;
  const q = new URLSearchParams({
    startDate,
    endDate,
    includeNumAvail: "true",
    includeMinStay: "true",
    includePrices: "true",
  });
  for (const id of ALL_ROOM_IDS) q.append("roomId", id);
  const data = await beds24Get(`/inventory/rooms/calendar?${q.toString()}`);
  const arr = data?.data;
  if (!Array.isArray(arr) || arr.length === 0) return null;

  const out: LiveMaps = {};
  for (const room of arr) {
    const rid = room?.roomId != null ? String(room.roomId) : "";
    if (!rid) continue;
    const map: Record<string, CalendarDay> = {};
    for (const rg of room.calendar || []) {
      if (!rg?.from || !rg?.to) continue;
      let d = rg.from as string;
      for (let i = 0; i < 800 && d <= rg.to; i++) {
        const numAvail = Number(rg.numAvail);
        map[d] = {
          available: numAvail > 0,
          numAvail,
          minStay: Number(rg.minStay) || 1,
          price: rg.price1 != null ? Number(rg.price1) : null,
        };
        d = addDaysISO(d, 1);
      }
    }
    out[rid] = map;
  }
  return out;
}

// --- "hoy" después de las 18:00 de México ---------------------------------------
// Beds24 deja de devolver el día de hoy en el calendario cuando en UTC ya es
// mañana. Para esa noche leemos las reservas que la cubren y aplicamos las mismas
// dependencias que Beds24 (misma lógica que scripts/sync-cache.mjs).
async function fetchOccupiedToday(date: string): Promise<Set<string> | null> {
  const direct = new Set<string>();
  for (let page = 1; page <= 10; page++) {
    const q = new URLSearchParams({
      arrivalTo: date,
      departureFrom: addDaysISO(date, 1),
      page: String(page),
    });
    q.append("status", "confirmed"); // estados que SÍ ocupan inventario
    q.append("status", "new");
    const data = await beds24Get(`/bookings?${q.toString()}`);
    const arr = data?.data;
    if (!Array.isArray(arr)) return null;
    for (const b of arr) {
      if (b?.roomId != null && b.arrival <= date && b.departure > date) direct.add(String(b.roomId));
    }
    if (arr.length < 100) break;
  }
  const occDirect = (rid: string) =>
    direct.has(rid) || (DEPS.inc[rid] || []).some((x) => direct.has(x));
  const occupied = new Set<string>();
  for (const rid of ALL_ROOM_IDS) {
    if (occDirect(rid) || (DEPS.reqs[rid] || []).some(occDirect)) occupied.add(rid);
  }
  return occupied;
}

/**
 * Calendario vivo de TODAS las unidades desde hoy (México) hasta `until`
 * (mínimo 180 días). Incluye la noche de hoy aunque Beds24 ya no la devuelva.
 * null si Beds24 no respondió → el llamador usa la caché empaquetada.
 */
export async function liveCalendars(until?: string): Promise<LiveMaps | null> {
  const start = todayMx();
  const minEnd = addDaysISO(start, DEFAULT_HORIZON_DAYS);
  const end = until && until > minEnd ? until : minEnd;
  const maps = await remember(`cal:${start}:${end}`, () => fetchAllCalendars(start, end));
  if (!maps) return null;

  const missingToday = Object.values(maps).some((m) => !m[start]);
  if (!missingToday) return maps;

  const occ = await remember(`occ:${start}`, () => fetchOccupiedToday(start));
  if (!occ) return maps; // sin dato de hoy: evaluate() es fail-closed con ese hueco
  const out: LiveMaps = {};
  for (const [rid, m] of Object.entries(maps)) {
    if (m[start]) {
      out[rid] = m;
      continue;
    }
    const busy = occ.has(rid);
    const next = m[addDaysISO(start, 1)];
    out[rid] = {
      ...m,
      [start]: { available: !busy, numAvail: busy ? 0 : 1, minStay: 1, price: next?.price ?? null },
    };
  }
  return out;
}

/** Sobrepone el calendario vivo de una unidad sobre su caché. */
export function mergeLive(p: Property, maps: LiveMaps | null): Property {
  const m = maps?.[p.beds24RoomId];
  if (!m || Object.keys(m).length === 0) return p;
  const calendar = { ...p.calendar, ...m };
  // Si el calendario vivo trae precio para hoy-reconstruido en null, conserva el de caché.
  for (const [d, e] of Object.entries(m)) {
    if (e.price == null && p.calendar[d]?.price != null) calendar[d] = { ...e, price: p.calendar[d].price };
  }
  return { ...p, calendar };
}

/** La unidad con su calendario vivo (para la ficha). Sin Beds24 → la caché. */
export async function withLiveCalendar(p: Property, until?: string): Promise<Property> {
  return mergeLive(p, await liveCalendars(until));
}

/** Evalúa fechas con el calendario vivo; null si Beds24 no respondió. */
export async function evaluateLive(property: Property, input: SearchInput): Promise<AvailResult | null> {
  if (!input.checkin || !input.checkout) return null;
  const maps = await liveCalendars(input.checkout);
  if (!maps?.[property.beds24RoomId]) return null;
  return evaluate(mergeLive(property, maps), input);
}
