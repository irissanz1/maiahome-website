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
import { amenityLabel } from "@/lib/listing";

type SP = Record<string, string | string[] | undefined>;
const str = (v: string | string[] | undefined) => (typeof v === "string" ? v : undefined);

export async function generateStaticParams() {
  return (await getProperties()).map((p) => ({ slug: p.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const p = await getBySlug(slug);
  if (!p) return {};
  const title = `${p.nombre} — ${tipoLabel(p, "en") || "Apartment"} in ${p.zonaNombre}`;
  const ogImage = img(p.images[0], 1200);
  return {
    title,
    description: p.metaDescription.en || p.headline.en || p.descripcion.en?.slice(0, 150),
    alternates: { canonical: `/en/stay/${p.slug}`, languages: { es: `/depto/${p.slug}`, en: `/en/stay/${p.slug}` } },
    openGraph: { title, description: p.metaDescription.en || p.headline.en, images: ogImage ? [ogImage] : [] },
  };
}

export default async function StayDetailEn({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SP> }) {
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
  // Real Beds24 quote (book-direct discount + cleaning + taxes) so the total
  // matches the checkout to the cent. null → plain view without breakdown.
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
  const reserveActionable = available || needsDates;
  const reserveLabel = needsDates
    ? "Select dates"
    : available
    ? "Book"
    : r.status === "estancia-minima" && r.minStayRequerido
    ? `${r.minStayRequerido}-night minimum`
    : "Not available";
  const gallery = p.images.slice(0, 5);
  // Similar apartments: same market, prioritizes same zone and similar bedroom count.
  const similar = (await getProperties())
    .filter((x) => x.slug !== p.slug && x.pais === p.pais)
    .map((x) => ({ x, score: (x.zona === p.zona ? 0 : 3) + Math.abs((x.recamaras ?? 0) - (p.recamaras ?? 0)) }))
    .sort((a, b) => a.score - b.score || (b.x.rating ?? 0) - (a.x.rating ?? 0))
    .slice(0, 3)
    .map((s) => s.x);
  const zonaDesc = ZONAS[p.zona]?.descripcion.en;
  const availDays: Record<string, boolean> = {};
  for (const [date, entry] of Object.entries(p.calendar)) availDays[date] = !!(entry as any).available;

  const jsonLd = {
    "@context": "https://schema.org",
    "@type": "Apartment",
    name: p.nombre,
    description: plainDescription(p.headline.en, p.descripcion.en),
    numberOfBedrooms: p.recamaras,
    numberOfBathroomsTotal: p.banos,
    occupancy: { "@type": "QuantitativeValue", maxValue: p.capacidad },
    image: gallery
      .map((u, k) => {
        const url = img(u, 1600);
        return url ? { "@type": "ImageObject", url, caption: imageAlt(p, "en", k) } : null;
      })
      .filter(Boolean),
    address: { "@type": "PostalAddress", addressLocality: p.zonaNombre, addressCountry: p.pais },
    ...ratingJsonLd(p),
  };

  let checkoutUrl = "";
  if (search.checkin && search.checkout) {
    const q = new URLSearchParams();
    q.set("checkin", search.checkin);
    q.set("checkout", search.checkout);
    q.set("guests", String(search.guests || 2));
    checkoutUrl = `/en/book/${p.slug}?${q.toString()}`;
  }

  return (
    <div className="mx-auto max-w-6xl px-5 py-8 pb-24 md:pb-8">
      <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd) }} />

      <nav className="mb-4 text-sm text-neutral-500">
        <Link href="/en/apartments" className="hover:text-neutral-900">Apartments</Link>
        <span className="mx-2">/</span>
        <Link href={`/en/${p.zona}`} className="hover:text-neutral-900">{p.zonaNombre}</Link>
        <span className="mx-2">/</span>
        <span className="text-neutral-700">{p.nombre}</span>
      </nav>

      {p.images.length > 0 ? (
        <Gallery images={p.images} alt={imageAlt(p, "en")} photoWord="photo" />
      ) : (
        <Placeholder seed={p.beds24RoomId} label={p.nombre} className="h-72 w-full rounded-2xl" />
      )}

      <div className="mt-8 grid grid-cols-1 gap-10 lg:grid-cols-[1fr_360px]">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-maia-strong">
            {p.pais !== "MX" && p.zonaNombre === "Houston" ? "Houston, TX" : `${p.zonaNombre} · ${p.pais === "MX" ? "Mexico City" : "Houston, TX"}`}
          </p>
          <h1 className="mt-2 font-serif text-4xl text-neutral-900">{p.nombre}</h1>
          <p className="mt-1 text-neutral-500">
            {[tipoLabel(p, "en"), p.banos ? `${p.banos} bath${p.banos !== 1 ? "s" : ""}` : null].filter(Boolean).join(" · ")}
          </p>
          {p.capacidad != null && (
            <p className="mt-3 inline-flex flex-wrap items-center gap-x-2 rounded-lg bg-neutral-50 px-3 py-2 text-sm text-neutral-700">
              <span aria-hidden="true">👥</span>
              <span>Up to <b className="text-neutral-900">{p.capacidad} guests</b></span>
              {p.capacidadCamas != null && (
                <span className="text-neutral-500">
                  · {p.capacidadCamas} in beds
                  {p.capacidad - p.capacidadCamas > 0 ? ` + ${p.capacidad - p.capacidadCamas} on sofa bed` : ""}
                </span>
              )}
            </p>
          )}
          {bedBreakdown(p, "en") && (
            <p className="mt-2 flex flex-wrap items-center gap-x-2 text-sm text-neutral-600">
              <span aria-hidden="true">🛌</span>
              <span><b className="font-medium text-neutral-800">Beds:</b> {bedBreakdown(p, "en")}</span>
            </p>
          )}
          {p.headline.en && !p.descripcion.en.startsWith(p.headline.en.slice(0, 40)) && (
            <p className="mt-5 text-lg text-neutral-700">{p.headline.en}</p>
          )}
          <RichDescription text={p.descripcion.en} />
          {gallery.length > 1 && <p className="mt-6 text-sm text-neutral-400">{p.images.length} photos total</p>}

          {p.amenidades.length > 0 && (
            <section className="mt-8">
              <h2 className="font-serif text-2xl text-neutral-900">Amenities</h2>
              <ul className="mt-4 flex flex-wrap gap-2">
                {p.amenidades.map((a) => (
                  <li key={a} className="rounded-full border border-neutral-200 bg-neutral-50 px-3.5 py-1.5 text-sm text-neutral-700">{amenityLabel(a, "en")}</li>
                ))}
              </ul>
            </section>
          )}

          <section className="mt-10">
            <h2 className="font-serif text-2xl text-neutral-900">Availability</h2>
            <div className="mt-4"><AvailabilityCalendar days={availDays} /></div>
          </section>

          {p.lat != null && p.lng != null && (
            <section className="mt-10">
              <h2 className="font-serif text-2xl text-neutral-900">Location</h2>
              <p className="mt-1 text-sm text-neutral-500">
                {p.pais !== "MX" && p.zonaNombre === "Houston" ? "Houston, TX" : `${p.zonaNombre}${p.pais === "MX" ? ", Mexico City" : ", Houston, TX"}`}
              </p>
              {zonaDesc && <p className="mt-3 leading-relaxed text-neutral-600">{zonaDesc}</p>}
              <div className="mt-4"><LocationMap lat={p.lat} lng={p.lng} label={p.zonaNombre} name={p.nombre} /></div>
            </section>
          )}

          {p.rating != null && (
            <section className="mt-10">
              <h2 className="font-serif text-2xl text-neutral-900">
                <span className="text-amber-500">★</span> {p.rating.toFixed(1)}
                <span className="text-neutral-400"> · {p.reviewCount} reviews</span>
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
                          <span className="flex h-9 w-9 items-center justify-center rounded-full bg-neutral-200 text-sm font-semibold text-neutral-600">{rv.name.charAt(0)}</span>
                        )}
                        <div className="min-w-0">
                          <p className="text-sm font-semibold text-neutral-800">{rv.name}</p>
                          {rv.date && <p className="text-xs text-neutral-400">{rv.date}</p>}
                        </div>
                        {rv.rating != null && <span className="ml-auto text-sm text-amber-500">{"★".repeat(Math.round(rv.rating))}</span>}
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
                {quote.nights} nights · {quote.fees.length ? "cleaning included, before taxes" : "before taxes"}
              </p>
            </>
          ) : p.precioDesde != null ? (
            <p className="text-2xl font-semibold text-neutral-900">
              <span className="text-base font-normal text-neutral-500">From </span>
              {formatMoney(p.precioDesde, cur)}
              <span className="text-base font-normal text-neutral-500"> / night</span>
            </p>
          ) : (
            <p className="text-lg text-neutral-500">Rates on request</p>
          )}

          <div id="fechas">
            <StayDateForm slug={p.slug} checkin={search.checkin} checkout={search.checkout} guests={search.guests} status={r.status} minStayRequerido={r.minStayRequerido} checkoutUrl={checkoutUrl} roomId={p.beds24RoomId} nombre={p.nombre} capacidad={p.capacidad} />
          </div>

          <div className="mt-3 rounded-xl bg-neutral-50 p-3 text-sm">
            <p className="font-medium text-neutral-700">
              {statusLabel(r.status, "en")}
              {r.status === "estancia-minima" && r.minStayRequerido ? ` · minimum ${r.minStayRequerido} nights` : ""}
            </p>
            {quote ? (
              <PriceBreakdown q={quote} cur={cur} lang="en" />
            ) : (
              r.status === "disponible" && r.total != null && (
                <p className="mt-1 text-neutral-600">{formatMoney(r.total, cur)} for {r.nights} nights · plus taxes and cleaning</p>
              )
            )}
            {r.status === "sin-fechas" && <p className="mt-1 text-neutral-500">Choose dates to see the total.</p>}
          </div>
          <p className="mt-2 text-center text-xs text-neutral-400">Payment is processed securely at checkout</p>
        </aside>
      </div>

      {/* Similar apartments */}
      {similar.length > 0 && (
        <section className="mt-14 pb-24 md:pb-6">
          <h2 className="font-serif text-2xl text-neutral-900 md:text-3xl">Similar apartments</h2>
          <p className="mt-1 text-sm text-neutral-500">Other options you might also like.</p>
          <div className="mt-6 grid grid-cols-1 gap-6 sm:grid-cols-2 lg:grid-cols-3">
            {similar.map((s) => (
              <PropertyCard key={s.beds24RoomId} property={s} search={search} lang="en" />
            ))}
          </div>
        </section>
      )}

      <div className="fixed inset-x-0 bottom-0 z-40 flex items-center justify-between gap-3 border-t border-neutral-200 bg-white/95 py-3 pl-4 pr-24 backdrop-blur md:hidden">
        <div className="text-sm leading-tight">
          {quote ? (
            <>
              <span className="font-semibold text-neutral-900">{formatMoney(quote.preTax, cur)}</span>
              <span className="text-neutral-500"> · {quote.nights} nights</span>
              <span className="block text-xs text-neutral-500">{quote.fees.length ? "Cleaning included, before taxes" : "Before taxes"}</span>
            </>
          ) : r.status === "disponible" && r.total != null ? (
            <>
              <span className="font-semibold text-neutral-900">{formatMoney(r.total, cur)}</span>
              <span className="text-neutral-500"> · {r.nights} nights</span>
            </>
          ) : p.precioDesde != null ? (
            <>
              <span className="text-neutral-500">From </span>
              <span className="font-semibold text-neutral-900">{formatMoney(p.precioDesde, cur)}</span>
              <span className="text-neutral-500"> / night</span>
            </>
          ) : (
            <span className="text-neutral-500">Rates on request</span>
          )}
        </div>
        <ReserveButton
          href={checkoutUrl}
          roomId={p.beds24RoomId}
          nombre={p.nombre}
          disabled={!reserveActionable}
          pickDates={needsDates}
          className={`shrink-0 rounded-xl px-6 py-3 text-sm font-semibold ${reserveActionable ? "bg-maia-yellow text-black" : "cursor-not-allowed bg-neutral-200 text-neutral-500"}`}
        >
          {reserveLabel}
        </ReserveButton>
      </div>
    </div>
  );
}
