import type { Metadata } from "next";
import { notFound } from "next/navigation";
import Link from "next/link";
import Placeholder from "@/components/Placeholder";
import Gallery from "@/components/Gallery";
import PropertyCard from "@/components/PropertyCard";
import ReserveButton from "@/components/ReserveButton";
import RichDescription from "@/components/RichDescription";
import StayDateForm from "@/components/StayDateForm";
import LocationMap from "@/components/LocationMap";
import AvailabilityCalendar from "@/components/AvailabilityCalendar";
import { ZONAS } from "@/lib/market";
import { getBySlug, getProperties } from "@/lib/data";
import { evaluate, statusLabel, type SearchInput } from "@/lib/availability";
import { withLiveCalendar } from "@/lib/beds24-live";
import { liveQuote } from "@/lib/quote";
import PriceBreakdown from "@/components/PriceBreakdown";
import { formatMoney, img, bedBreakdown, imageAlt, plainDescription, ratingJsonLd, tipoLabel } from "@/lib/format";

type SP = Record<string, string | string[] | undefined>;
const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export async function generateStaticParams() {
  return (await getProperties()).map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const p = await getBySlug(slug);
  if (!p) return {};
  const title = `${p.nombre} — ${p.tipo || "Departamento"} en ${p.zonaNombre}`;
  const ogImage = img(p.images[0], 1200);
  return {
    title,
    description: p.metaDescription.es || p.headline.es || p.descripcion.es?.slice(0, 150),
    alternates: { canonical: `/depto/${p.slug}`, languages: { es: `/depto/${p.slug}`, en: `/en/stay/${p.slug}` } },
    openGraph: { title, description: p.metaDescription.es || p.headline.es, images: ogImage ? [ogImage] : [] },
  };
}

export default async function StayDetail({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<SP>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const base = await getBySlug(slug);
  if (!base) notFound();
  // Calendario EN VIVO de Beds24 (máx. 90 s de antigüedad) sobre la caché: lo usan
  // el estado de las fechas elegidas Y el calendario de la ficha.
  const p = await withLiveCalendar(base, str(sp.checkout));

  const cur = p.currency;
  const search: SearchInput = {
    checkin: str(sp.checkin),
    checkout: str(sp.checkout),
    guests: str(sp.guests) ? Number(str(sp.guests)) : undefined,
  };
  const r = evaluate(p, search);
  const available = r.status === "disponible";
  // Cotización real de Beds24 (descuento directo + limpieza + impuestos) para que
  // el total coincida al centavo con el checkout. null → vista sin desglose.
  const quote =
    available && r.total != null && r.nights && search.checkin && search.checkout
      ? await liveQuote({
          roomId: p.beds24RoomId,
          propertyId: p.beds24PropertyId,
          checkin: search.checkin,
          checkout: search.checkout,
          guests: search.guests,
          nights: r.nights,
          listRoom: r.total,
        })
      : null;
  const needsDates = r.status === "sin-fechas";
  const reserveActionable = available || needsDates; // se ve activo (amarillo)
  const reserveLabel = needsDates
    ? "Selecciona fechas"
    : available
    ? "Reservar"
    : r.status === "estancia-minima" && r.minStayRequerido
    ? `Mínimo ${r.minStayRequerido} noches`
    : "No disponible";
  const gallery = p.images.slice(0, 5);
  // Departamentos similares: mismo mercado, prioriza misma zona y nº de recámaras parecido.
  const similar = (await getProperties())
    .filter((x) => x.slug !== p.slug && x.pais === p.pais)
    .map((x) => ({ x, score: (x.zona === p.zona ? 0 : 3) + Math.abs((x.recamaras ?? 0) - (p.recamaras ?? 0)) }))
    .sort((a, b) => a.score - b.score || (b.x.rating ?? 0) - (a.x.rating ?? 0))
    .slice(0, 3)
    .map((s) => s.x);
  const zonaDesc = ZONAS[p.zona]?.descripcion.es;
  const availDays: Record<string, boolean> = {};
  for (const [date, entry] of Object.entries(p.calendar)) availDays[date] = !!(entry as any).available;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Apartment",
    name: p.nombre,
    description: plainDescription(p.headline.es, p.descripcion.es),
    numberOfBedrooms: p.recamaras,
    numberOfBathroomsTotal: p.banos,
    occupancy: { "@type": "QuantitativeValue", maxValue: p.capacidad },
    image: gallery
      .map((u, k) => {
        const url = img(u, 1600);
        return url ? { "@type": "ImageObject", url, caption: imageAlt(p, "es", k) } : null;
      })
      .filter(Boolean),
    address: { "@type": "PostalAddress", addressLocality: p.zonaNombre, addressCountry: p.pais },
    ...ratingJsonLd(p),
  };

  // "Reservar" → página de checkout propia (/reservar/[slug]) que embebe Beds24.
  let checkoutUrl = "";
  if (search.checkin && search.checkout) {
    const q = new URLSearchParams();
    q.set("checkin", search.checkin);
    q.set("checkout", search.checkout);
    q.set("guests", String(search.guests || 2));
    checkoutUrl = `/reservar/${p.slug}?${q.toString()}`;
  }

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 pb-24 md:pb-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <nav className="mb-4 text-sm text-neutral-500">
        <Link href="/departamentos" className="hover:text-neutral-900">Departamentos</Link>
        <span className="mx-2">/</span>
        <Link href={`/${p.zona}`} className="hover:text-neutral-900">{p.zonaNombre}</Link>
        <span className="mx-2">/</span>
        <span className="text-neutral-700">{p.nombre}</span>
      </nav>

      {/* Galería */}
      {p.images.length > 0 ? (
        <Gallery images={p.images} alt={imageAlt(p, "es")} photoWord="foto" />
      ) : (
        <Placeholder seed={p.beds24RoomId} label={p.nombre} className="h-72 w-full rounded-2xl" />
      )}

      <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-[1fr_360px]">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-maia-strong">
            {p.pais !== "MX" && p.zonaNombre === "Houston" ? "Houston, TX" : `${p.zonaNombre} · ${p.pais === "MX" ? "Ciudad de México" : "Houston, TX"}`}
          </p>
          <h1 className="mt-2 font-serif text-4xl text-neutral-900">{p.nombre}</h1>
          <p className="mt-1 text-neutral-500">
            {[tipoLabel(p, "es"), p.banos ? `${p.banos} baño${p.banos !== 1 ? "s" : ""}` : null].filter(Boolean).join(" · ")}
          </p>
          {p.capacidad != null && (
            <p className="mt-3 inline-flex flex-wrap items-center gap-x-2 rounded-lg bg-neutral-50 px-3 py-2 text-sm text-neutral-700">
              <span aria-hidden="true">👥</span>
              <span>Hasta <b className="text-neutral-900">{p.capacidad} huéspedes</b></span>
              {p.capacidadCamas != null && (
                <span className="text-neutral-500">
                  · {p.capacidadCamas} en camas
                  {p.capacidad - p.capacidadCamas > 0 ? ` + ${p.capacidad - p.capacidadCamas} en sofá cama` : ""}
                </span>
              )}
            </p>
          )}
          {bedBreakdown(p, "es") && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-neutral-600">
              <span aria-hidden="true">🛌</span>
              <span><b className="font-medium text-neutral-800">Camas:</b> {bedBreakdown(p, "es")}</span>
            </p>
          )}
          {p.headline.es && !p.descripcion.es.startsWith(p.headline.es.slice(0, 40)) && (
            <p className="mt-5 text-lg text-neutral-700">{p.headline.es}</p>
          )}
          <RichDescription text={p.descripcion.es} />
          {gallery.length > 1 && (
            <p className="mt-6 text-sm text-neutral-400">{p.images.length} fotos en total</p>
          )}

          {p.amenidades.length > 0 && (
            <section className="mt-8">
              <h2 className="font-serif text-2xl text-neutral-900">Amenidades</h2>
              <ul className="mt-4 flex flex-wrap gap-2">
                {p.amenidades.map((a) => (
                  <li key={a} className="rounded-full border border-neutral-200 bg-neutral-50 px-3.5 py-1.5 text-sm text-neutral-700">
                    {a}
                  </li>
                ))}
              </ul>
            </section>
          )}

          {/* Disponibilidad */}
          <section className="mt-10">
            <h2 className="font-serif text-2xl text-neutral-900">Disponibilidad</h2>
            <div className="mt-4">
              <AvailabilityCalendar days={availDays} />
            </div>
          </section>

          {/* Ubicación */}
          {p.lat != null && p.lng != null && (
            <section className="mt-10">
              <h2 className="font-serif text-2xl text-neutral-900">Ubicación</h2>
              <p className="mt-1 text-sm text-neutral-500">
                {p.pais !== "MX" && p.zonaNombre === "Houston"
                  ? "Houston, TX"
                  : `${p.zonaNombre}${p.pais === "MX" ? ", Ciudad de México" : ", Houston, TX"}`}
              </p>
              {zonaDesc && <p className="mt-3 leading-relaxed text-neutral-600">{zonaDesc}</p>}
              <div className="mt-4">
                <LocationMap lat={p.lat} lng={p.lng} label={p.zonaNombre} name={p.nombre} />
              </div>
            </section>
          )}

          {p.rating != null && (
            <section className="mt-10">
              <h2 className="font-serif text-2xl text-neutral-900">
                <span className="text-amber-500">★</span> {p.rating.toFixed(1)}
                <span className="text-neutral-400"> · {p.reviewCount} reseñas</span>
              </h2>
              {p.reviews.length > 0 && (
                <div className="mt-4 grid grid-cols-1 gap-4 sm:grid-cols-2">
                  {p.reviews.slice(0, 6).map((rv, i) => (
                    <div key={i} className="rounded-2xl border border-neutral-200 p-4">
                      <div className="flex items-center gap-2.5">
                        {rv.avatar ? (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={rv.avatar} alt={rv.name} className="h-9 w-9 rounded-full object-cover" />
                        ) : (
                          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-200 text-sm font-semibold text-neutral-600">
                            {rv.name.charAt(0)}
                          </span>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-neutral-800">{rv.name}</p>
                          {rv.date && <p className="text-xs text-neutral-400">{rv.date}</p>}
                        </div>
                        {rv.rating != null && (
                          <span className="ml-auto text-sm text-amber-500">{"★".repeat(Math.round(rv.rating))}</span>
                        )}
                      </div>
                      <p className="mt-2 line-clamp-5 text-sm leading-relaxed text-neutral-600">{rv.text}</p>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
        </div>

        <aside className="h-fit rounded-2xl border border-neutral-200 p-5 shadow-sm lg:sticky lg:top-24">
          {quote ? (
            <>
              <p className="text-2xl font-semibold text-neutral-900">
                {formatMoney(quote.preTax, cur)}
                <span className="text-base font-normal text-neutral-500"> total</span>
              </p>
              <p className="text-xs text-neutral-500">
                {quote.nights} noches · {quote.fees.length ? "incluye limpieza, antes de impuestos" : "antes de impuestos"}
              </p>
            </>
          ) : p.precioDesde != null ? (
            <p className="text-2xl font-semibold text-neutral-900">
              <span className="text-base font-normal text-neutral-500">Desde </span>
              {formatMoney(p.precioDesde, cur)}
              <span className="text-base font-normal text-neutral-500"> / noche</span>
            </p>
          ) : (
            <p className="text-lg text-neutral-500">Consultar tarifa</p>
          )}

          <div id="fechas">
            <StayDateForm
              slug={p.slug}
              checkin={search.checkin}
              checkout={search.checkout}
              guests={search.guests}
              status={r.status}
              minStayRequerido={r.minStayRequerido}
              checkoutUrl={checkoutUrl}
              roomId={p.beds24RoomId}
              nombre={p.nombre}
              capacidad={p.capacidad}
            />
          </div>

          <div className="mt-3 rounded-xl bg-neutral-50 p-3 text-sm">
            <p className="font-medium text-neutral-700">
              {statusLabel(r.status)}
              {r.status === "estancia-minima" && r.minStayRequerido ? ` · mínimo ${r.minStayRequerido} noches` : ""}
            </p>
            {quote ? (
              <PriceBreakdown q={quote} cur={cur} lang="es" />
            ) : (
              r.status === "disponible" && r.total != null && (
                <p className="mt-1 text-neutral-600">{formatMoney(r.total, cur)} por {r.nights} noches · más impuestos y limpieza</p>
              )
            )}
            {r.status === "sin-fechas" && <p className="mt-1 text-neutral-500">Elige fechas para ver el total.</p>}
          </div>
          <p className="mt-2 text-center text-xs text-neutral-400">El cobro se procesa en Beds24 (checkout seguro)</p>
        </aside>
      </div>

      {/* Departamentos similares */}
      {similar.length > 0 && (
        <section className="mt-14 pb-24 md:pb-6">
          <h2 className="font-serif text-2xl text-neutral-900 md:text-3xl">Departamentos similares</h2>
          <p className="mt-1 text-sm text-neutral-500">Otras opciones que también te pueden gustar.</p>
          <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {similar.map((s) => (
              <PropertyCard key={s.beds24RoomId} property={s} search={search} />
            ))}
          </div>
        </section>
      )}

      {/* Barra fija de reserva (móvil) */}
      <div className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-3 border-t border-neutral-200 bg-white/95 py-3 pl-4 pr-24 backdrop-blur md:hidden">
        <div className="text-sm leading-tight">
          {quote ? (
            <>
              <span className="font-semibold text-neutral-900">{formatMoney(quote.preTax, cur)}</span>
              <span className="text-neutral-500"> · {quote.nights} noches</span>
              <span className="block text-xs text-neutral-500">{quote.fees.length ? "Incluye limpieza, antes de impuestos" : "Antes de impuestos"}</span>
            </>
          ) : r.status === "disponible" && r.total != null ? (
            <>
              <span className="font-semibold text-neutral-900">{formatMoney(r.total, cur)}</span>
              <span className="text-neutral-500"> · {r.nights} noches</span>
            </>
          ) : p.precioDesde != null ? (
            <>
              <span className="text-neutral-500">Desde </span>
              <span className="font-semibold text-neutral-900">{formatMoney(p.precioDesde, cur)}</span>
              <span className="text-neutral-500"> / noche</span>
            </>
          ) : (
            <span className="text-neutral-500">Consultar tarifa</span>
          )}
        </div>
        <ReserveButton
          href={checkoutUrl}
          roomId={p.beds24RoomId}
          nombre={p.nombre}
          disabled={!reserveActionable}
          pickDates={needsDates}
          className={`shrink-0 rounded-xl px-6 py-3 text-sm font-semibold ${
            reserveActionable ? "bg-maia-yellow text-black" : "cursor-not-allowed bg-neutral-200 text-neutral-500"
          }`}
        >
          {reserveLabel}
        </ReserveButton>
      </div>
    </div>
  );
}
